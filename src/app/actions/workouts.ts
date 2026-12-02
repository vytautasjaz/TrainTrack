'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { prisma } from '@/lib/prisma'
import { requireSession, resolveAthleteId, requireAthleteSession, athleteOwnedByCoachWhere, isCoach, isCoachView, coachCanAccessAthlete, requireCoachOwnsAthlete, isAthleteRole } from '@/lib/session'
import {
  addDateOnlyDays,
  endOfWeekDateOnly,
  parseDateOnly,
  requireDateOnly,
  startOfWeekDateOnly,
  toDateKey,
  todayDateKey,
} from '@/lib/dates'
import { WorkoutStatus, WorkoutType, RaceType, SessionType, RacePriority, RaceIntent, RaceOutcome, RaceCourseType, TriathlonDistance, HyroxDivision, CoachAthleteLinkStatus, PlannedMetricSource, Prisma } from '@prisma/client'
import { AthleteLogTypeValues, parseAthleteLogType, isAthleteLogSkipped } from '@/lib/athlete-log-type'
import { defaultSportForRaceType } from '@/lib/races'
import {
  raceLegSupportsStrava,
  raceUsesLegs,
  triathlonLegsCreateData,
  TRIATHLON_LEG_ORDER,
} from '@/lib/race-legs'
import { ensureTriathlonLegsForRace } from '@/lib/strava/sync'
import { WORKOUT_TYPE_LABELS } from '@/lib/constants'
import { getNextWorkoutSortOrder } from '@/lib/workout-sort'
import { safeRedirectPath } from '@/lib/safe-redirect'
import { generateAthleteClaimToken } from '@/lib/athlete-claim'
import {
  onRacesCalendarDataChanged,
  onTrainingCalendarDataChanged,
} from '@/lib/calendar-invalidation'
import { sportSlug } from '@/lib/workout-library/config'
import { loadAthletePreferencesForBuilder } from '@/lib/workout-builder/load-athlete-preferences'
import { resolveLibraryTemplateMetricsForAthlete } from '@/lib/workout-library/template-metrics'
import { syncApproxTagsFromSources } from '@/lib/workout-metric-source'
import { putRaceCoverFile } from '@/lib/race-cover-storage'
import {
  parsePreparationBlocks,
  type RacePrepBlock,
} from '@/lib/race-preparation'
import { structureDiagramPrismaValue } from '@/lib/workout-builder/structure-diagram'
import {
  isCloneablePlanWorkout,
  WORKOUT_CLONE_SELECT,
  workoutCloneCreateData,
} from '@/lib/workout-clone'
import { getPlanWorkoutById } from '@/lib/queries'
import {
  toPlanWorkoutDetail,
  applyPlanWorkoutViewerPolicy,
  type PlanWorkoutDetail,
} from '@/lib/plan-workout'
import { fetchAthletePrivacyPrefs } from '@/lib/athlete-privacy-server'
import {
  hasStructureV2Content,
  isWorkoutStructureV2,
  parseStructureV2,
} from '@/lib/workout-builder/structure-compat'
import {
  collectStructureV2ExerciseIds,
  loadExerciseThumbnailMap,
} from '@/lib/exercises/thumbnails'

const RACE_COVER_MAX_BYTES = 3 * 1024 * 1024
const RACE_COVER_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])

/**
 * Full plan workout for Training modals (includes builder structure).
 * Calendar/list paint stays slim; this loads on open.
 */
export async function getPlanWorkoutDetail(
  workoutId: string,
): Promise<PlanWorkoutDetail | null> {
  const session = await requireSession()
  if (!workoutId.trim()) return null

  const row = await getPlanWorkoutById(workoutId)
  if (!row) return null

  let allowed = false
  if (isAthleteRole(session) && session.hasAthlete) {
    const ownId = await resolveAthleteId(session)
    if (ownId && row.athleteId === ownId) allowed = true
  }
  if (!allowed && isCoach(session)) {
    allowed = await coachCanAccessAthlete(session.userId, row.athleteId)
  }
  if (!allowed) return null

  const viewer = isCoachView(session) ? 'coach' : 'athlete'
  const privacy =
    viewer === 'coach' ? await fetchAthletePrivacyPrefs(row.athleteId) : undefined
  const detail = applyPlanWorkoutViewerPolicy(
    toPlanWorkoutDetail(row),
    viewer,
    { privacy },
  )

  // Batch thumbnails with the detail DTO — avoids a second client round-trip
  // when StructureV2AthletePreview mounts.
  const structureRaw = detail.structureRaw ?? detail.structure
  if (isWorkoutStructureV2(structureRaw)) {
    const structureV2 = parseStructureV2(structureRaw)
    if (structureV2 && hasStructureV2Content(structureV2)) {
      const exerciseIds = collectStructureV2ExerciseIds(structureV2)
      if (exerciseIds.length > 0) {
        detail.exerciseThumbnails =
          await loadExerciseThumbnailMap(exerciseIds)
      }
    }
  }

  return detail
}

function parseRacePreparationFields(formData: FormData): {
  preparationWeeks: number | null
  preparationBlocks: RacePrepBlock[] | null
} {
  const prepRaw = formData.get('preparationWeeks')
  let preparationWeeks: number | null = null
  if (typeof prepRaw === 'string' && prepRaw.trim()) {
    const parsed = Number.parseInt(prepRaw.trim(), 10)
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 52) {
      throw new Error('Preparation weeks must be between 1 and 52.')
    }
    preparationWeeks = parsed
  }
  const blocksRaw = formData.get('preparationBlocks')
  const preparationBlocks = parsePreparationBlocks(
    typeof blocksRaw === 'string' ? blocksRaw : null,
    preparationWeeks,
  )
  return { preparationWeeks, preparationBlocks }
}

/** Returns new URL, null to clear, or undefined when unchanged. */
async function resolveRaceCoverUpdate(
  raceId: string,
  formData: FormData,
): Promise<string | null | undefined> {
  if (formData.get('clearCover') === '1') return null
  const file = formData.get('cover')
  if (!(file instanceof File) || file.size === 0) return undefined
  if (!RACE_COVER_TYPES.has(file.type)) {
    throw new Error('Use a JPEG, PNG, or WebP image for the cover.')
  }
  if (file.size > RACE_COVER_MAX_BYTES) {
    throw new Error('Cover image must be 3 MB or smaller.')
  }
  const buffer = Buffer.from(await file.arrayBuffer())
  const filename = `${raceId}.jpg`
  await putRaceCoverFile(filename, buffer, 'image/jpeg')
  return `/uploads/race-covers/${filename}?v=${Date.now()}`
}

function parseOptionalFloat(value: FormDataEntryValue | null) {
  if (!value || value === '') return undefined
  return parseFloat(value as string)
}

function parseOptionalInt(value: FormDataEntryValue | null) {
  if (!value || value === '') return undefined
  return parseInt(value as string, 10)
}

function parseOptionalString(value: FormDataEntryValue | null) {
  const str = (value as string)?.trim()
  return str || undefined
}

function parseCheckboxFlag(formData: FormData, key: string): boolean {
  const value = formData.get(key)
  return value === 'true' || value === 'on' || value === '1'
}

async function resolveCoachScheduleAthleteId(
  session: Awaited<ReturnType<typeof requireSession>>,
  formData: FormData,
): Promise<string> {
  const formAthleteId = (formData.get('athleteId') as string | null)?.trim() || null

  if (isCoach(session) && formAthleteId) {
    await requireCoachOwnsAthlete(session.userId, formAthleteId)
    return formAthleteId
  }

  const athleteId = await resolveAthleteId(session)
  if (!athleteId) throw new Error('No athlete selected')
  if (isCoach(session)) {
    await requireCoachOwnsAthlete(session.userId, athleteId)
  }
  return athleteId
}

async function requireRaceAccess(raceId: string) {
  const session = await requireSession()
  const race = await prisma.race.findUnique({
    where: { id: raceId },
    select: { id: true, athleteId: true },
  })
  if (!race) throw new Error('Race not found')

  if (isCoach(session)) {
    const ok = await coachCanAccessAthlete(session.userId, race.athleteId)
    if (!ok) throw new Error('Race not found')
  } else {
    const ownId = await resolveAthleteId(session)
    if (!ownId || race.athleteId !== ownId) throw new Error('Race not found')
  }

  return { session, race }
}

function parseRaceCourseType(value: FormDataEntryValue | null): RaceCourseType | null {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) return null
  return (Object.values(RaceCourseType) as string[]).includes(raw)
    ? (raw as RaceCourseType)
    : null
}

function parseTriathlonDistance(value: FormDataEntryValue | null): TriathlonDistance | null {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) return null
  return (Object.values(TriathlonDistance) as string[]).includes(raw)
    ? (raw as TriathlonDistance)
    : null
}

function parseHyroxDivision(value: FormDataEntryValue | null): HyroxDivision | null {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) return null
  return (Object.values(HyroxDivision) as string[]).includes(raw)
    ? (raw as HyroxDivision)
    : null
}

function parseCustomDistanceKm(value: FormDataEntryValue | null): number | null {
  if (!value || value === '') return null
  const n = parseFloat(value as string)
  if (!Number.isFinite(n) || n <= 0) return null
  return Math.round(n * 10) / 10
}

/** Swim: meters field → km; bike/run: km field. */
function parseLegPlannedDistanceKm(
  formData: FormData,
  kind: (typeof TRIATHLON_LEG_ORDER)[number],
): number | null {
  if (kind === 'SWIM') {
    const raw = formData.get('legPlannedDistanceM_SWIM')
    if (!raw || raw === '') return null
    const meters = parseFloat(raw as string)
    if (!Number.isFinite(meters) || meters <= 0) return null
    return Math.round((meters / 1000) * 1000) / 1000
  }
  if (kind === 'BIKE' || kind === 'RUN') {
    return parseCustomDistanceKm(formData.get(`legPlannedDistanceKm_${kind}`))
  }
  return null
}

function sumTriCustomDistanceKm(formData: FormData): number | null {
  let sum = 0
  for (const kind of TRIATHLON_LEG_ORDER) {
    if (!raceLegSupportsStrava(kind)) continue
    const km = parseLegPlannedDistanceKm(formData, kind)
    if (km != null) sum += km
  }
  if (sum <= 0) return null
  return Math.round(sum * 10) / 10
}

function buildWorkoutResultData({
  actualDistance,
  actualDuration,
  rpe,
  athleteNotes,
  athleteNotesPrivate,
  logType,
}: {
  actualDistance?: number
  actualDuration?: number
  rpe?: number
  athleteNotes?: string
  athleteNotesPrivate?: boolean
  logType: ReturnType<typeof parseAthleteLogType>
}) {
  return {
    ...(actualDistance !== undefined ? { actualDistance } : {}),
    ...(actualDuration !== undefined ? { actualDuration } : {}),
    ...(rpe !== undefined ? { rpe } : {}),
    ...(athleteNotes !== undefined ? { athleteNotes } : {}),
    ...(athleteNotesPrivate !== undefined ? { athleteNotesPrivate } : {}),
    logType,
  }
}

async function revalidateWorkoutSurfaces(athleteId: string, workoutId?: string) {
  await onTrainingCalendarDataChanged(athleteId)
  if (workoutId) revalidatePath(`/workouts/${workoutId}`)
}

async function requireAthleteOwnedWorkout(workoutId: string) {
  const session = await requireSession()
  if (!session.hasAthlete) throw new Error('Athlete only')

  const athleteId = await resolveAthleteId(session)
  if (!athleteId) throw new Error('No athlete profile')

  const workout = await prisma.workout.findFirst({
    where: { id: workoutId, athleteId },
    include: { result: true },
  })
  if (!workout) throw new Error('Workout not found')

  return workout
}

function assertNotStravaSynced(workout: { result: { stravaActivityUrl: string | null } | null }) {
  if (workout.result?.stravaActivityUrl) {
    throw new Error('Cannot modify a workout synced from Strava')
  }
}

/**
 * Athletes can add/edit a coach-facing comment after marking done/skipped
 * (or on Strava-synced workouts). Empty clears the comment.
 * Syncs into a FEEDBACK coaching thread when the athlete has a coach.
 */
export async function updateAthleteWorkoutComment(formData: FormData) {
  const { postWorkoutFeedbackMessage } = await import('@/app/actions/coaching-inbox')
  await postWorkoutFeedbackMessage(formData)
}

export async function completeWorkout(formData: FormData) {
  const workoutId = formData.get('workoutId') as string
  if (!workoutId) throw new Error('Workout required')

  const workout = await requireAthleteOwnedWorkout(workoutId)
  assertNotStravaSynced(workout)
  const actualDistance = formData.get('actualDistance')
    ? parseFloat(formData.get('actualDistance') as string)
    : undefined
  const actualDuration = formData.get('actualDuration')
    ? parseInt(formData.get('actualDuration') as string, 10)
    : undefined
  const rpe = formData.get('rpe') ? parseInt(formData.get('rpe') as string, 10) : undefined
  const athleteNotesRaw = (formData.get('athleteNotes') as string)?.trim()
  const athleteNotes = athleteNotesRaw || undefined
  const logType = parseAthleteLogType(formData.get('logType'))
  const status = isAthleteLogSkipped(logType) ? WorkoutStatus.SKIPPED : WorkoutStatus.COMPLETED
  const resultData = buildWorkoutResultData({
    actualDistance,
    actualDuration,
    rpe,
    athleteNotes,
    athleteNotesPrivate: false,
    logType,
  })

  await prisma.workout.update({
    where: { id: workoutId },
    data: { status },
  })

  await prisma.workoutResult.upsert({
    where: { workoutId },
    create: {
      workoutId,
      ...resultData,
    },
    update: resultData,
  })

  try {
    const { applyCalendarReplanAfterLog } = await import(
      '@/lib/coach-engine/adapt-existing-plan'
    )
    await applyCalendarReplanAfterLog({
      athleteId: workout.athleteId,
      workoutId,
      kind: status === WorkoutStatus.SKIPPED ? 'skipped' : 'completed',
    })
  } catch {
    // Replan is best-effort; logging still succeeded.
  }

  await revalidateWorkoutSurfaces(workout.athleteId, workoutId)
}

export async function rescheduleWorkout(formData: FormData) {
  const session = await requireSession()
  if (!session.hasAthlete) throw new Error('Athlete only')

  const athleteId = await resolveAthleteId(session)
  if (!athleteId) throw new Error('No athlete profile')

  const workoutId = formData.get('workoutId') as string
  const rescheduledDate = formData.get('rescheduledDate') as string
  if (!workoutId || !rescheduledDate) throw new Error('Workout and date required')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(rescheduledDate)) {
    throw new Error('Enter a valid date')
  }

  const newDate = parseDateOnly(rescheduledDate)

  const workout = await prisma.workout.findFirst({
    where: { id: workoutId, athleteId },
    include: {
      result: true,
      rescheduledCopy: { select: { id: true } },
      rescheduledFrom: { select: { id: true, isRescheduleGhost: true, date: true } },
    },
  })
  if (!workout) throw new Error('Workout not found')
  if (workout.isRescheduleGhost) {
    throw new Error('This is a placeholder for a moved workout')
  }
  if (workout.status === WorkoutStatus.COMPLETED) {
    throw new Error('Cannot reschedule completed workouts')
  }
  assertNotStravaSynced(workout)

  const { moveAthleteWorkoutToDateWithGhost } = await import('@/lib/workout-reschedule')
  await moveAthleteWorkoutToDateWithGhost(workout.id, newDate)
  await revalidateWorkoutSurfaces(workout.athleteId, workout.id)
}

/**
 * Coach accepts an athlete reschedule: keep the workout on the new day and clear
 * move lineage (and delete any legacy ghost placeholder).
 * Gate with `isCoachView` so it matches the training UI (not only the COACH role bit).
 */
export async function acceptAthleteReschedule(workoutId: string) {
  const session = await requireSession()
  if (!isCoachView(session)) throw new Error('Coach only')

  const pair = await resolvePendingReschedulePairForCoach(session.userId, workoutId)
  await prisma.$transaction(async (tx) => {
    if (pair.ghostId) {
      await tx.workout.delete({ where: { id: pair.ghostId } })
    }
    await tx.workout.update({
      where: { id: pair.activeId },
      data: {
        rescheduledFromId: null,
        rescheduledFromDate: null,
      },
    })
  })

  await onTrainingCalendarDataChanged(pair.athleteId)
}

/**
 * Coach rejects an athlete reschedule: restore the workout to the original day
 * and remove any legacy ghost placeholder.
 */
export async function rejectAthleteReschedule(workoutId: string) {
  const session = await requireSession()
  if (!isCoachView(session)) throw new Error('Coach only')

  const pair = await resolvePendingReschedulePairForCoach(session.userId, workoutId)
  const sortOrder = await getNextWorkoutSortOrder(pair.athleteId, pair.originalDate)

  await prisma.$transaction(async (tx) => {
    await tx.workout.update({
      where: { id: pair.activeId },
      data: {
        date: pair.originalDate,
        sortOrder,
        rescheduledFromId: null,
        rescheduledFromDate: null,
      },
    })
    if (pair.ghostId) {
      await tx.workout.delete({ where: { id: pair.ghostId } })
    }
  })

  await onTrainingCalendarDataChanged(pair.athleteId)
}

async function resolvePendingReschedulePairForCoach(coachUserId: string, workoutId: string) {
  const workout = await prisma.workout.findFirst({
    where: {
      id: workoutId,
      athlete: athleteOwnedByCoachWhere(coachUserId),
    },
    include: {
      rescheduledCopy: { select: { id: true, date: true } },
      rescheduledFrom: { select: { id: true, isRescheduleGhost: true, date: true } },
    },
  })
  if (!workout) throw new Error('Workout not found')

  if (workout.isRescheduleGhost) {
    const activeId = workout.rescheduledCopy?.id
    if (!activeId) throw new Error('No moved workout linked to this ghost')
    return {
      ghostId: workout.id as string | null,
      activeId,
      originalDate: workout.date,
      athleteId: workout.athleteId,
    }
  }

  if (workout.rescheduledFromId && workout.rescheduledFrom?.isRescheduleGhost) {
    return {
      ghostId: workout.rescheduledFromId as string | null,
      activeId: workout.id,
      originalDate: workout.rescheduledFrom.date,
      athleteId: workout.athleteId,
    }
  }

  // Date-only lineage (no placeholder card on the original day).
  if (
    workout.rescheduledFromDate &&
    toDateKey(workout.rescheduledFromDate) !== toDateKey(workout.date)
  ) {
    return {
      ghostId: null as string | null,
      activeId: workout.id,
      originalDate: workout.rescheduledFromDate,
      athleteId: workout.athleteId,
    }
  }

  throw new Error('No pending reschedule to review')
}

export async function unlogWorkout(formData: FormData) {
  const session = await requireSession()
  if (!session.hasAthlete) throw new Error('Athlete only')

  const athleteId = await resolveAthleteId(session)
  if (!athleteId) throw new Error('No athlete profile')

  const workoutId = formData.get('workoutId') as string
  if (!workoutId) throw new Error('Workout required')

  const workout = await prisma.workout.findFirst({
    where: { id: workoutId, athleteId },
    include: {
      result: true,
      rescheduledFrom: { select: { id: true, isRescheduleGhost: true, date: true } },
    },
  })
  if (!workout) throw new Error('Workout not found')
  assertNotStravaSynced(workout)

  const ghostId =
    workout.rescheduledFromId && workout.rescheduledFrom?.isRescheduleGhost
      ? workout.rescheduledFromId
      : null
  const restoreDate = workout.rescheduledFromDate ?? workout.rescheduledFrom?.date ?? null
  const sortOrder = restoreDate
    ? await getNextWorkoutSortOrder(athleteId, restoreDate)
    : undefined

  await prisma.$transaction(async (tx) => {
    await tx.workoutResult.deleteMany({ where: { workoutId: workout.id } })
    if (ghostId) {
      await tx.workout.delete({ where: { id: ghostId } })
    }
    await tx.workout.update({
      where: { id: workout.id },
      data: {
        status: WorkoutStatus.PLANNED,
        ...(restoreDate
          ? {
              date: restoreDate,
              rescheduledFromDate: null,
              rescheduledFromId: null,
              sortOrder,
            }
          : {
              rescheduledFromDate: null,
              rescheduledFromId: null,
            }),
      },
    })
  })

  await revalidateWorkoutSurfaces(workout.athleteId, workout.id)
}

export async function markWorkoutDone(formData: FormData) {
  const session = await requireSession()
  if (!session.hasAthlete) throw new Error('Athlete only')

  const athleteId = await resolveAthleteId(session)
  if (!athleteId) throw new Error('No athlete profile')

  const workoutId = formData.get('workoutId') as string
  if (!workoutId) throw new Error('Workout required')

  const workout = await prisma.workout.findFirst({
    where: { id: workoutId, athleteId },
    include: { result: true },
  })
  if (!workout) throw new Error('Workout not found')
  assertNotStravaSynced(workout)
  if (toDateKey(workout.date) > todayDateKey()) {
    throw new Error('Can only log today or past workouts')
  }

  await prisma.workout.update({
    where: { id: workoutId },
    data: { status: WorkoutStatus.COMPLETED },
  })

  await prisma.workoutResult.upsert({
    where: { workoutId },
    create: {
      workoutId,
      actualDistance: workout.plannedDistance,
      actualDuration: workout.plannedDuration,
      logType: AthleteLogTypeValues.COMPLETED,
    },
    update: { logType: AthleteLogTypeValues.COMPLETED },
  })

  try {
    const { applyCalendarReplanAfterLog } = await import(
      '@/lib/coach-engine/adapt-existing-plan'
    )
    await applyCalendarReplanAfterLog({
      athleteId: workout.athleteId,
      workoutId,
      kind: 'completed',
    })
  } catch {
    // best-effort
  }

  await revalidateWorkoutSurfaces(workout.athleteId, workoutId)
}

export async function markWorkoutSkipped(formData: FormData) {
  const session = await requireSession()
  if (!session.hasAthlete) throw new Error('Athlete only')

  const athleteId = await resolveAthleteId(session)
  if (!athleteId) throw new Error('No athlete profile')

  const workoutId = formData.get('workoutId') as string
  if (!workoutId) throw new Error('Workout required')

  const workout = await prisma.workout.findFirst({
    where: { id: workoutId, athleteId },
    include: { result: true },
  })
  if (!workout) throw new Error('Workout not found')
  assertNotStravaSynced(workout)
  if (toDateKey(workout.date) > todayDateKey()) {
    throw new Error('Can only log today or past workouts')
  }

  await prisma.workout.update({
    where: { id: workoutId },
    data: { status: WorkoutStatus.SKIPPED },
  })

  await prisma.workoutResult.upsert({
    where: { workoutId },
    create: {
      workoutId,
      logType: AthleteLogTypeValues.SKIPPED,
    },
    update: { logType: AthleteLogTypeValues.SKIPPED },
  })

  try {
    const { applyCalendarReplanAfterLog } = await import(
      '@/lib/coach-engine/adapt-existing-plan'
    )
    await applyCalendarReplanAfterLog({
      athleteId: workout.athleteId,
      workoutId,
      kind: 'skipped',
    })
  } catch {
    // best-effort — never move skipped session blindly
  }

  await revalidateWorkoutSurfaces(workout.athleteId, workoutId)
}

export async function createWorkoutFromTemplate(formData: FormData) {
  const session = await requireSession()
  if (!isCoach(session)) throw new Error('Coach only')
  const athleteId = await resolveCoachScheduleAthleteId(session, formData)
  if (!athleteId) throw new Error('No athlete selected')

  const templateId = formData.get('templateId') as string
  const date = formData.get('date') as string

  const template = await prisma.workoutTemplate.findUniqueOrThrow({
    where: { id: templateId, coachId: session.userId },
  })

  const workoutDate = parseDateOnly(date)
  const sortOrder = await getNextWorkoutSortOrder(athleteId, workoutDate)
  const preferences = await loadAthletePreferencesForBuilder(athleteId)
  const metrics = resolveLibraryTemplateMetricsForAthlete(template, preferences)
  const tags = syncApproxTagsFromSources(template.tags, {
    distance: metrics.distanceSource,
    duration: metrics.durationSource,
  })

  await prisma.workout.create({
    data: {
      athleteId,
      templateId,
      date: workoutDate,
      sortOrder,
      type: template.type,
      sessionType: template.sessionType,
      title: template.title,
      description: template.description,
      plannedDistance: metrics.distanceKm,
      plannedDuration: metrics.durationMin,
      plannedDistanceSource: metrics.distanceSource,
      plannedDurationSource: metrics.durationSource,
      coachNotes: template.notes,
      structure: template.structure ?? undefined,
      structureDiagram: structureDiagramPrismaValue(template.structure, {
        durationMinutes: metrics.durationMin,
      }),
      swimEnvironment: template.swimEnvironment ?? undefined,
      swimStructure: template.swimStructure ?? undefined,
      plannedDistanceMeters: template.plannedDistanceMeters ?? undefined,
      plannedDistanceMetersSource: template.plannedDistanceMetersSource ?? undefined,
      tags,
    },
  })

  revalidatePath('/training')
  revalidatePath('/dashboard')
}

/** Copy a planned workout into the coach library as a new template. */
export async function createTemplateFromWorkout(workoutId: string) {
  const session = await requireSession()
  if (!isCoach(session)) throw new Error('Coach only')
  if (!workoutId) throw new Error('Workout required')

  const workout = await prisma.workout.findFirst({
    where: {
      id: workoutId,
      athlete: athleteOwnedByCoachWhere(session.userId),
    },
  })
  if (!workout) throw new Error('Workout not found')

  const template = await prisma.workoutTemplate.create({
    data: {
      coachId: session.userId,
      title: workout.title,
      type: workout.type,
      sessionType: workout.sessionType,
      description: workout.description,
      distanceKm: workout.plannedDistance,
      durationMin: workout.plannedDuration,
      distanceSource: workout.plannedDistanceSource ?? undefined,
      durationSource: workout.plannedDurationSource ?? undefined,
      notes: workout.coachNotes,
      structure: workout.structure ?? undefined,
      swimEnvironment: workout.swimEnvironment ?? undefined,
      swimStructure: workout.swimStructure ?? undefined,
      plannedDistanceMeters: workout.plannedDistanceMeters ?? undefined,
      plannedDistanceMetersSource: workout.plannedDistanceMetersSource ?? undefined,
      tags: workout.tags,
    },
    select: {
      id: true,
      title: true,
      type: true,
      sessionType: true,
      distanceKm: true,
      durationMin: true,
      plannedDistanceMeters: true,
    },
  })

  revalidatePath('/training')
  revalidatePath('/workouts')
  revalidatePath(`/workouts/library/${sportSlug(template.type)}`)

  return template
}

export async function createTemplate(formData: FormData) {
  const session = await requireSession()
  if (!isCoach(session)) throw new Error('Coach only')

  const type = formData.get('type') as WorkoutType

  await prisma.workoutTemplate.create({
    data: {
      coachId: session.userId,
      title: formData.get('title') as string,
      type,
      description: (formData.get('description') as string) || undefined,
      durationMin: formData.get('durationMin')
        ? parseInt(formData.get('durationMin') as string, 10)
        : undefined,
      distanceKm: formData.get('distanceKm')
        ? parseFloat(formData.get('distanceKm') as string)
        : undefined,
      notes: (formData.get('notes') as string) || undefined,
    },
  })

  revalidatePath('/workouts')
  revalidatePath(`/workouts/library/${sportSlug(type)}`)

  const returnSport = formData.get('returnSport') as WorkoutType | null
  if (returnSport) {
    redirect(`/workouts/library/${sportSlug(returnSport)}`)
  }
}

export async function createRace(formData: FormData) {
  const session = await requireSession()

  const formAthleteId = formData.get('athleteId') as string | null
  let athleteId: string | null = formAthleteId?.trim() || null

  if (isCoach(session) && athleteId) {
    const owned = await prisma.athlete.findFirst({
      where: { id: athleteId, ...athleteOwnedByCoachWhere(session.userId) },
      select: { id: true },
    })
    if (!owned) throw new Error('Athlete not found')
  } else if (isCoach(session)) {
    athleteId = await resolveAthleteId(session)
    if (athleteId) {
      const owned = await prisma.athlete.findFirst({
        where: { id: athleteId, ...athleteOwnedByCoachWhere(session.userId) },
        select: { id: true },
      })
      if (!owned) throw new Error('Athlete not found')
    }
  } else {
    athleteId = await resolveAthleteId(session)
  }

  if (!athleteId) throw new Error('No athlete selected')

  const raceType = formData.get('type') as RaceType
  const sportRaw = formData.get('sport') as WorkoutType | null
  const priorityRaw = (formData.get('priority') as RacePriority | null) || RacePriority.C
  const intentRaw = (formData.get('intent') as RaceIntent | null) || RaceIntent.PLANNED
  const courseType = parseRaceCourseType(formData.get('courseType'))
  const triathlonDistance =
    raceType === RaceType.TRIATHLON ? parseTriathlonDistance(formData.get('triathlonDistance')) : null
  const hyroxDivision =
    raceType === RaceType.HYROX ? parseHyroxDivision(formData.get('hyroxDivision')) : null
  if (raceType === RaceType.HYROX && !hyroxDivision) {
    throw new Error('Pick a HYROX division.')
  }
  const isTriCustom = triathlonDistance === TriathlonDistance.CUSTOM
  const customDistanceKm = isTriCustom
    ? sumTriCustomDistanceKm(formData)
    : parseCustomDistanceKm(formData.get('customDistanceKm'))
  const { preparationWeeks, preparationBlocks } =
    parseRacePreparationFields(formData)

  const raceDate = requireDateOnly(formData.get('date'))
  const raceName = String(formData.get('name') ?? '').trim()
  if (!raceName) throw new Error('Race name is required.')

  const daySortOrder = await getNextWorkoutSortOrder(athleteId, raceDate)

  const created = await prisma.race.create({
    data: {
      athleteId,
      name: raceName,
      date: raceDate,
      location: (formData.get('location') as string) || undefined,
      type: raceType,
      sport: sportRaw || defaultSportForRaceType(raceType),
      courseType,
      triathlonDistance,
      hyroxDivision,
      customDistanceKm,
      priority: priorityRaw,
      intent: intentRaw,
      goal: (formData.get('goal') as string) || undefined,
      url: parseOptionalString(formData.get('url')),
      preparationWeeks,
      preparationBlocks: preparationBlocks
        ? (preparationBlocks as Prisma.InputJsonValue)
        : undefined,
      daySortOrder,
      ...(raceUsesLegs(raceType)
        ? { legs: { create: triathlonLegsCreateData() } }
        : {}),
    },
    select: { id: true },
  })

  const coverUrl = await resolveRaceCoverUpdate(created.id, formData)
  if (coverUrl) {
    await prisma.race.update({
      where: { id: created.id },
      data: { coverImageUrl: coverUrl },
    })
  }

  // Optional planned split times from the add form (triathlon).
  if (raceUsesLegs(raceType)) {
    await saveRaceLegPlanFields(created.id, formData, { persistDistances: isTriCustom })
  }

  revalidatePath('/season')
  revalidatePath(`/athletes/${athleteId}`)
  await onRacesCalendarDataChanged(athleteId)
}

async function saveRaceLegPlanFields(
  raceId: string,
  formData: FormData,
  options?: { persistDistances: boolean },
) {
  const persistDistances = options?.persistDistances ?? false
  for (const kind of TRIATHLON_LEG_ORDER) {
    const plannedTime = parseOptionalString(formData.get(`legPlannedTime_${kind}`)) ?? null
    const plannedNotes = parseOptionalString(formData.get(`legPlannedNotes_${kind}`)) ?? null
    const data: {
      plannedTime: string | null
      plannedNotes: string | null
      plannedDistanceKm?: number | null
    } = { plannedTime, plannedNotes }

    if (raceLegSupportsStrava(kind)) {
      data.plannedDistanceKm = persistDistances
        ? parseLegPlannedDistanceKm(formData, kind)
        : null
    }

    await prisma.raceLeg.updateMany({
      where: { raceId, kind },
      data,
    })
  }
}

async function saveRaceLegResultFields(raceId: string, formData: FormData) {
  for (const kind of TRIATHLON_LEG_ORDER) {
    const resultTime = parseOptionalString(formData.get(`legResultTime_${kind}`)) ?? null
    // Only overwrite when the field was present in the form.
    if (!formData.has(`legResultTime_${kind}`)) continue
    await prisma.raceLeg.updateMany({
      where: { raceId, kind },
      data: { resultTime },
    })
  }
}

export async function createAthlete(formData: FormData) {
  const session = await requireSession()
  if (!isCoach(session)) throw new Error('Coach only')

  const name = String(formData.get('name') ?? '').trim()
  if (!name) throw new Error('Name is required')

  const coachProfile = await prisma.coachProfile.findUnique({
    where: { userId: session.userId },
  })
  if (!coachProfile) throw new Error('Coach profile required — become a coach first')

  let created = false
  for (let attempt = 0; attempt < 5 && !created; attempt++) {
    try {
      await prisma.$transaction(async (tx) => {
        const athlete = await tx.athlete.create({
          data: {
            coachId: session.userId,
            name,
            claimToken: generateAthleteClaimToken(),
          },
        })
        await tx.coachAthleteLink.create({
          data: {
            coachProfileId: coachProfile.id,
            athleteId: athlete.id,
            status: CoachAthleteLinkStatus.ACCEPTED,
          },
        })
      })
      created = true
    } catch {
      // retry on rare claimToken collision
    }
  }
  if (!created) throw new Error('Could not create athlete')

  revalidatePath('/dashboard')
  revalidatePath('/athletes')
}

export async function moveWorkout(formData: FormData) {
  await requireSession()
  const workoutId = formData.get('workoutId') as string
  const date = formData.get('date') as string

  const workout = await prisma.workout.findUniqueOrThrow({
    where: { id: workoutId },
    select: { athleteId: true, status: true },
  })
  if (workout.status === WorkoutStatus.COMPLETED) {
    throw new Error('Cannot move completed workouts')
  }

  await prisma.workout.update({
    where: { id: workoutId },
    data: { date: parseDateOnly(date) },
  })

  await onTrainingCalendarDataChanged(workout.athleteId)
}

export async function moveWorkoutToDate(workoutId: string, dateKey: string) {
  const session = await requireSession()
  if (!isCoach(session)) throw new Error('Only coaches can move workouts')

  const workout = await prisma.workout.findUniqueOrThrow({
    where: { id: workoutId },
    select: { athleteId: true, status: true },
  })
  if (workout.status === WorkoutStatus.COMPLETED) {
    throw new Error('Cannot move completed workouts')
  }
  const date = parseDateOnly(dateKey)
  const sortOrder = await getNextWorkoutSortOrder(workout.athleteId, date)

  await prisma.workout.update({
    where: { id: workoutId },
    data: { date, sortOrder },
  })

  await onTrainingCalendarDataChanged(workout.athleteId)
}

export async function reorderDayWorkouts(dateKey: string, workoutIds: string[]) {
  const session = await requireSession()
  if (!isCoach(session)) throw new Error('Only coaches can reorder workouts')

  const athleteId = await resolveAthleteId(session)
  if (!athleteId) throw new Error('No athlete selected')

  const date = parseDateOnly(dateKey)
  const workouts = await prisma.workout.findMany({
    where: { id: { in: workoutIds }, athleteId, date },
    select: { id: true },
  })

  if (workouts.length !== workoutIds.length) {
    throw new Error('Invalid workouts for this day')
  }

  await prisma.$transaction(
    workoutIds.map((id, index) =>
      prisma.workout.update({
        where: { id },
        data: { sortOrder: index },
      }),
    ),
  )

  await onTrainingCalendarDataChanged(athleteId)
}

/**
 * Place a workout or race before/after another same-day item, then reindex
 * the full day (workouts + races) so warm-up / race / cool-down can interleave.
 */
export type DayPlanItemRef = {
  kind: 'workout' | 'race'
  id: string
}

function dayItemKey(item: DayPlanItemRef) {
  return `${item.kind}:${item.id}`
}

function parsePlanItemId(rawId: string): DayPlanItemRef {
  if (rawId.startsWith('race-')) {
    // race-${id} or race-${id}-swim|bike|run
    const rest = rawId.slice('race-'.length)
    const sportSuffix = rest.match(/-(swim|bike|run)$/i)
    const raceId = sportSuffix ? rest.slice(0, -sportSuffix[0].length) : rest
    return { kind: 'race', id: raceId }
  }
  return { kind: 'workout', id: rawId }
}

export async function moveDayPlanItemRelative(args: {
  dateKey: string
  movedId: string
  targetId: string
  placement?: 'before' | 'after'
}) {
  const session = await requireSession()
  // Coach (selected athlete) or athlete (own calendar) may reorder that day.
  const athleteId = await resolveAthleteId(session)
  if (!athleteId) throw new Error('No athlete selected')

  const moved = parsePlanItemId(args.movedId)
  const target = parsePlanItemId(args.targetId)
  if (dayItemKey(moved) === dayItemKey(target)) return

  const date = parseDateOnly(args.dateKey)
  const placement = args.placement ?? 'before'

  const [workouts, races] = await Promise.all([
    prisma.workout.findMany({
      where: { athleteId, date, isRescheduleGhost: false },
      select: { id: true, sortOrder: true, title: true },
    }),
    prisma.race.findMany({
      where: {
        athleteId,
        date,
        resultsLogOnly: false,
        intent: RaceIntent.PLANNED,
      },
      select: { id: true, daySortOrder: true, name: true },
    }),
  ])

  type DayRow = DayPlanItemRef & { order: number; title: string }
  const rows: DayRow[] = [
    ...workouts.map((w) => ({
      kind: 'workout' as const,
      id: w.id,
      order: w.sortOrder,
      title: w.title,
    })),
    ...races.map((r) => ({
      kind: 'race' as const,
      id: r.id,
      order: r.daySortOrder,
      title: r.name,
    })),
  ].sort((a, b) => a.order - b.order || a.title.localeCompare(b.title))

  const from = rows.findIndex(
    (r) => r.kind === moved.kind && r.id === moved.id,
  )
  const targetIndex = rows.findIndex(
    (r) => r.kind === target.kind && r.id === target.id,
  )
  if (from < 0 || targetIndex < 0) {
    throw new Error('Item not found on this day')
  }

  const next = [...rows]
  const [item] = next.splice(from, 1)
  if (!item) return
  let insertAt = placement === 'after' ? targetIndex + 1 : targetIndex
  if (from < insertAt) insertAt -= 1
  next.splice(insertAt, 0, item)

  await prisma.$transaction(
    next.map((row, index) =>
      row.kind === 'workout'
        ? prisma.workout.update({
            where: { id: row.id },
            data: { sortOrder: index },
          })
        : prisma.race.update({
            where: { id: row.id },
            data: { daySortOrder: index },
          }),
    ),
  )

  revalidatePath('/season')
  await onTrainingCalendarDataChanged(athleteId)
  await onRacesCalendarDataChanged(athleteId)
}

/** @deprecated Prefer moveDayPlanItemRelative. */
export async function moveWorkoutRelativeInDay(
  workoutId: string,
  targetWorkoutId: string,
  placement: 'before' | 'after' = 'before',
) {
  const session = await requireSession()
  const athleteId = await resolveAthleteId(session)
  if (!athleteId) throw new Error('No athlete selected')
  const workout = await prisma.workout.findFirst({
    where: { id: workoutId, athleteId },
    select: { date: true },
  })
  if (!workout) throw new Error('Workout not found')
  return moveDayPlanItemRelative({
    dateKey: toDateKey(workout.date),
    movedId: workoutId,
    targetId: targetWorkoutId,
    placement,
  })
}

/** @deprecated Prefer moveDayPlanItemRelative. */
export async function moveWorkoutBeforeInDay(
  workoutId: string,
  targetWorkoutId: string,
) {
  return moveWorkoutRelativeInDay(workoutId, targetWorkoutId, 'before')
}

export async function duplicateWorkout(formData: FormData) {
  const date = formData.get('date') as string
  await copyWorkoutToDates({
    workoutId: formData.get('workoutId') as string,
    dates: date ? [date] : [],
  })
}

const MAX_COPY_WORKOUTS = 50
const MAX_COPY_ATHLETES = 40

async function loadCloneableWorkoutForCoach(coachUserId: string, workoutId: string) {
  const source = await prisma.workout.findFirst({
    where: { id: workoutId },
    select: WORKOUT_CLONE_SELECT,
  })
  if (!source) throw new Error('Workout not found')
  await requireCoachOwnsAthlete(coachUserId, source.athleteId)
  if (!isCloneablePlanWorkout(source)) {
    throw new Error('This workout cannot be copied')
  }
  return source
}

async function resolveCopyTargetAthleteIds(
  coachUserId: string,
  athleteIds: string[] | undefined,
  fallbackAthleteId: string,
) {
  const raw = athleteIds?.map((id) => id.trim()).filter(Boolean) ?? []
  const targets = [...new Set(raw.length > 0 ? raw : [fallbackAthleteId])]
  if (targets.length === 0) throw new Error('Select at least one athlete')
  if (targets.length > MAX_COPY_ATHLETES) {
    throw new Error(`Select at most ${MAX_COPY_ATHLETES} athletes`)
  }
  for (const id of targets) {
    await requireCoachOwnsAthlete(coachUserId, id)
  }
  return targets
}

/** Copy a planned workout onto one or more calendar dates (and optional athletes). */
export async function copyWorkoutToDates(payload: {
  workoutId: string
  dates: string[]
  athleteIds?: string[]
}) {
  const session = await requireSession()
  if (!isCoach(session)) throw new Error('Coach only')

  const dates = [...new Set(payload.dates.map((d) => d.trim()).filter(Boolean))]
  if (!payload.workoutId || dates.length === 0) {
    throw new Error('Select at least one date')
  }

  const source = await loadCloneableWorkoutForCoach(session.userId, payload.workoutId)
  const targets = await resolveCopyTargetAthleteIds(
    session.userId,
    payload.athleteIds,
    source.athleteId,
  )

  for (const targetAthleteId of targets) {
    for (const date of dates) {
      const workoutDate = parseDateOnly(date)
      const sortOrder = await getNextWorkoutSortOrder(targetAthleteId, workoutDate)
      await prisma.workout.create({
        data: workoutCloneCreateData(source, {
          athleteId: targetAthleteId,
          date: workoutDate,
          sortOrder,
        }),
      })
    }
    await onTrainingCalendarDataChanged(targetAthleteId)
  }

  revalidatePath('/training')
  revalidatePath('/dashboard')
}

/** Copy several workouts onto other athletes on each workout's own date. */
export async function copyWorkoutsToAthletes(payload: {
  workoutIds: string[]
  athleteIds: string[]
}) {
  const session = await requireSession()
  if (!isCoach(session)) throw new Error('Coach only')

  const workoutIds = [...new Set(payload.workoutIds.map((id) => id.trim()).filter(Boolean))]
  const athleteIds = [...new Set(payload.athleteIds.map((id) => id.trim()).filter(Boolean))]
  if (workoutIds.length === 0) throw new Error('Select at least one workout')
  if (athleteIds.length === 0) throw new Error('Select at least one athlete')
  if (workoutIds.length > MAX_COPY_WORKOUTS) {
    throw new Error(`Select at most ${MAX_COPY_WORKOUTS} workouts`)
  }
  if (athleteIds.length > MAX_COPY_ATHLETES) {
    throw new Error(`Select at most ${MAX_COPY_ATHLETES} athletes`)
  }

  for (const id of athleteIds) {
    await requireCoachOwnsAthlete(session.userId, id)
  }

  const sources = await prisma.workout.findMany({
    where: { id: { in: workoutIds } },
    select: WORKOUT_CLONE_SELECT,
  })
  if (sources.length === 0) throw new Error('Workouts not found')

  const affected = new Set<string>()
  for (const source of sources) {
    await requireCoachOwnsAthlete(session.userId, source.athleteId)
    if (!isCloneablePlanWorkout(source)) continue
    for (const targetAthleteId of athleteIds) {
      if (targetAthleteId === source.athleteId) continue
      const sortOrder = await getNextWorkoutSortOrder(targetAthleteId, source.date)
      await prisma.workout.create({
        data: workoutCloneCreateData(source, {
          athleteId: targetAthleteId,
          date: source.date,
          sortOrder,
        }),
      })
      affected.add(targetAthleteId)
    }
  }

  for (const athleteId of affected) {
    await onTrainingCalendarDataChanged(athleteId)
  }
  revalidatePath('/training')
  revalidatePath('/dashboard')
}

/** Copy an athlete's week onto another athlete's week (weekday-aligned). */
export async function copyWeekBetweenAthletes(payload: {
  sourceAthleteId: string
  sourceWeekStartKey: string
  targetAthleteId: string
  targetWeekStartKey: string
}) {
  const session = await requireSession()
  if (!isCoach(session)) throw new Error('Coach only')

  await requireCoachOwnsAthlete(session.userId, payload.sourceAthleteId)
  await requireCoachOwnsAthlete(session.userId, payload.targetAthleteId)
  if (payload.sourceAthleteId === payload.targetAthleteId) {
    throw new Error('Pick a different athlete')
  }

  const sourceWeekStart = startOfWeekDateOnly(parseDateOnly(payload.sourceWeekStartKey))
  const sourceWeekEnd = endOfWeekDateOnly(sourceWeekStart)
  const targetWeekStart = startOfWeekDateOnly(parseDateOnly(payload.targetWeekStartKey))

  const sources = await prisma.workout.findMany({
    where: {
      athleteId: payload.sourceAthleteId,
      date: { gte: sourceWeekStart, lte: sourceWeekEnd },
      isRescheduleGhost: false,
      type: { notIn: [WorkoutType.REST, WorkoutType.RECOVERY] },
    },
    select: WORKOUT_CLONE_SELECT,
    orderBy: [{ date: 'asc' }, { sortOrder: 'asc' }],
  })
  if (sources.length > MAX_COPY_WORKOUTS) {
    throw new Error(`Week has too many workouts to copy (max ${MAX_COPY_WORKOUTS})`)
  }

  for (const source of sources) {
    const dayOffset = Math.round(
      (source.date.getTime() - sourceWeekStart.getTime()) / (24 * 60 * 60 * 1000),
    )
    const targetDate = addDateOnlyDays(targetWeekStart, Math.max(0, Math.min(6, dayOffset)))
    const sortOrder = await getNextWorkoutSortOrder(payload.targetAthleteId, targetDate)
    await prisma.workout.create({
      data: workoutCloneCreateData(source, {
        athleteId: payload.targetAthleteId,
        date: targetDate,
        sortOrder,
      }),
    })
  }

  await onTrainingCalendarDataChanged(payload.targetAthleteId)
  revalidatePath('/training')
  revalidatePath('/dashboard')
}

/** Copy one workout onto another athlete on a chosen date (Compare DnD). */
export async function copyWorkoutToAthleteDate(payload: {
  workoutId: string
  targetAthleteId: string
  dateKey: string
}) {
  await copyWorkoutToDates({
    workoutId: payload.workoutId,
    dates: [payload.dateKey],
    athleteIds: [payload.targetAthleteId],
  })
}

/** Unique sport types already planned per day in a month (for copy calendar). */
export async function getAthleteDaySportsForMonth(year: number, month: number) {
  const session = await requireSession()
  if (!isCoach(session)) throw new Error('Coach only')

  const athleteId = await resolveAthleteId(session)
  if (!athleteId) return {} as Record<string, WorkoutType[]>

  const start = new Date(Date.UTC(year, month - 1, 1))
  const end = new Date(Date.UTC(year, month, 0))

  const workouts = await prisma.workout.findMany({
    where: {
      athleteId,
      date: { gte: start, lte: end },
    },
    select: {
      date: true,
      type: true,
    },
    orderBy: [{ date: 'asc' }, { sortOrder: 'asc' }],
  })

  const byDay: Record<string, WorkoutType[]> = {}
  for (const workout of workouts) {
    const key = toDateKey(workout.date)
    const list = byDay[key] ?? (byDay[key] = [])
    if (!list.includes(workout.type)) list.push(workout.type)
  }
  return byDay
}

export async function createWorkout(formData: FormData) {
  const session = await requireSession()
  if (!isCoach(session)) throw new Error('Coach only')

  const athleteId = await resolveAthleteId(session)
  if (!athleteId) throw new Error('No athlete selected')

  const workoutDate = parseDateOnly(formData.get('date') as string)
  const sortOrder = await getNextWorkoutSortOrder(athleteId, workoutDate)

  await prisma.workout.create({
    data: {
      athleteId,
      date: workoutDate,
      sortOrder,
      type: formData.get('type') as WorkoutType,
      title: formData.get('title') as string,
      description: parseOptionalString(formData.get('description')),
      plannedDistance: parseOptionalFloat(formData.get('plannedDistance')),
      plannedDuration: parseOptionalInt(formData.get('plannedDuration')),
      coachNotes: parseOptionalString(formData.get('coachNotes')),
      coachNotesPrivate: parseCheckboxFlag(formData, 'coachNotesPrivate'),
    },
  })

  revalidatePath('/training')
  revalidatePath('/dashboard')
}

export async function updateWorkout(formData: FormData) {
  const session = await requireSession()
  if (!isCoach(session)) throw new Error('Coach only')

  const workoutId = formData.get('workoutId') as string

  await prisma.workout.update({
    where: { id: workoutId },
    data: {
      date: parseDateOnly(formData.get('date') as string),
      type: formData.get('type') as WorkoutType,
      title: formData.get('title') as string,
      description: parseOptionalString(formData.get('description')),
      plannedDistance: parseOptionalFloat(formData.get('plannedDistance')),
      plannedDuration: parseOptionalInt(formData.get('plannedDuration')),
      coachNotes: parseOptionalString(formData.get('coachNotes')),
      coachNotesPrivate: parseCheckboxFlag(formData, 'coachNotesPrivate'),
    },
  })

  revalidatePath('/training')
  revalidatePath('/dashboard')
  revalidatePath(`/workouts/${workoutId}`)
  const updated = await prisma.workout.findUnique({
    where: { id: workoutId },
    select: { athleteId: true },
  })
  if (updated) await onTrainingCalendarDataChanged(updated.athleteId)
}

/** Quick coach edit from plan cards (title / planned distance / duration). */
export async function patchPlanWorkoutCard(input: {
  workoutId: string
  title?: string
  plannedDistance?: number | null
  plannedDuration?: number | null
  plannedDistanceMeters?: number | null
}) {
  const session = await requireSession()
  if (!isCoach(session)) throw new Error('Coach only')

  const workoutId = input.workoutId?.trim()
  if (!workoutId) throw new Error('Workout required')

  const existing = await prisma.workout.findFirst({
    where: {
      id: workoutId,
      athlete: athleteOwnedByCoachWhere(session.userId),
    },
    select: {
      id: true,
      type: true,
      tags: true,
      plannedDistanceSource: true,
      plannedDurationSource: true,
      plannedDistanceMetersSource: true,
    },
  })
  if (!existing) throw new Error('Workout not found')

  const data: {
    title?: string
    plannedDistance?: number | null
    plannedDuration?: number | null
    plannedDistanceMeters?: number | null
    plannedDistanceSource?: PlannedMetricSource | null
    plannedDurationSource?: PlannedMetricSource | null
    plannedDistanceMetersSource?: PlannedMetricSource | null
    tags?: string[]
  } = {}

  if (input.title !== undefined) {
    const title = input.title.trim()
    if (!title) throw new Error('Title required')
    data.title = title
  }
  if (input.plannedDistance !== undefined) {
    data.plannedDistance = input.plannedDistance
    data.plannedDistanceSource =
      input.plannedDistance != null && input.plannedDistance > 0
        ? PlannedMetricSource.MANUAL
        : null
  }
  if (input.plannedDuration !== undefined) {
    data.plannedDuration = input.plannedDuration
    data.plannedDurationSource =
      input.plannedDuration != null && input.plannedDuration > 0
        ? PlannedMetricSource.MANUAL
        : null
  }
  if (input.plannedDistanceMeters !== undefined) {
    data.plannedDistanceMeters = input.plannedDistanceMeters
    data.plannedDistanceMetersSource =
      input.plannedDistanceMeters != null && input.plannedDistanceMeters > 0
        ? PlannedMetricSource.MANUAL
        : null
  }

  if (Object.keys(data).length === 0) return

  const nextDistanceSource =
    data.plannedDistanceSource !== undefined
      ? data.plannedDistanceSource
      : existing.plannedDistanceSource
  const nextDurationSource =
    data.plannedDurationSource !== undefined
      ? data.plannedDurationSource
      : existing.plannedDurationSource
  data.tags = syncApproxTagsFromSources(existing.tags, {
    distance: nextDistanceSource,
    duration: nextDurationSource,
  })

  await prisma.workout.update({
    where: { id: workoutId },
    data,
  })

  revalidatePath('/training')
  revalidatePath('/dashboard')
  revalidatePath(`/workouts/${workoutId}`)
  const updated = await prisma.workout.findUnique({
    where: { id: workoutId },
    select: { athleteId: true },
  })
  if (updated) await onTrainingCalendarDataChanged(updated.athleteId)
}

export async function deleteWorkout(formData: FormData) {
  const session = await requireSession()
  const workoutId = String(formData.get('workoutId') ?? '').trim()
  if (!workoutId) throw new Error('Workout not found')

  const workout = await prisma.workout.findUnique({
    where: { id: workoutId },
    select: {
      athleteId: true,
      selfLogged: true,
      isRescheduleGhost: true,
      rescheduledFromId: true,
      rescheduledCopy: { select: { id: true } },
    },
  })
  if (!workout) throw new Error('Workout not found')

  if (isCoach(session)) {
    const allowed = await coachCanAccessAthlete(session.userId, workout.athleteId)
    if (!allowed) throw new Error('Workout not found')
  } else if (isAthleteRole(session)) {
    const athleteId = await resolveAthleteId(session)
    if (!athleteId || workout.athleteId !== athleteId) {
      throw new Error('Workout not found')
    }
    if (!workout.selfLogged) {
      throw new Error('Only workouts you added can be deleted')
    }
  } else {
    throw new Error('Not allowed')
  }

  if (workout?.isRescheduleGhost) {
    // Removing the placeholder — keep the moved workout, clear its link.
    await prisma.workout.updateMany({
      where: { rescheduledFromId: workoutId },
      data: { rescheduledFromId: null, rescheduledFromDate: null },
    })
    await prisma.workout.delete({ where: { id: workoutId } })
  } else if (workout?.rescheduledFromId) {
    // Removing the moved workout — remove the original-day ghost too.
    await prisma.workout.deleteMany({
      where: { id: { in: [workoutId, workout.rescheduledFromId] } },
    })
  } else {
    await prisma.workout.delete({ where: { id: workoutId } })
  }

  revalidatePath(`/workouts/${workoutId}`)
  if (workout?.athleteId) await onTrainingCalendarDataChanged(workout.athleteId)

  const redirectTo = formData.get('redirectTo') as string | null
  if (redirectTo) {
    redirect(safeRedirectPath(redirectTo, '/training'))
  }
}

export async function updateTemplate(formData: FormData) {
  const session = await requireSession()
  if (!isCoach(session)) throw new Error('Coach only')

  const templateId = formData.get('templateId') as string

  const template = await prisma.workoutTemplate.findFirst({
    where: { id: templateId, coachId: session.userId },
  })
  if (!template) throw new Error('Template not found')

  await prisma.workoutTemplate.update({
    where: { id: templateId, coachId: session.userId },
    data: {
      title: formData.get('title') as string,
      type: formData.get('type') as WorkoutType,
      description: parseOptionalString(formData.get('description')),
      durationMin: parseOptionalInt(formData.get('durationMin')),
      distanceKm: parseOptionalFloat(formData.get('distanceKm')),
      notes: parseOptionalString(formData.get('notes')),
    },
  })

  revalidatePath('/workouts')
  revalidatePath(`/workouts/library/${sportSlug(template.type)}`)
  redirect(`/workouts/library/${sportSlug(template.type)}`)
}

export async function deleteTemplate(formData: FormData) {
  const session = await requireSession()
  if (!isCoach(session)) throw new Error('Coach only')

  const templateId = formData.get('templateId') as string
  const template = await prisma.workoutTemplate.findFirst({
    where: { id: templateId, coachId: session.userId },
  })
  if (!template) throw new Error('Template not found')

  await prisma.workoutTemplate.delete({
    where: { id: templateId, coachId: session.userId },
  })

  revalidatePath('/workouts')
  revalidatePath(`/workouts/library/${sportSlug(template.type)}`)
}

export async function duplicateTemplate(formData: FormData) {
  const session = await requireSession()
  if (!isCoach(session)) throw new Error('Coach only')

  const templateId = formData.get('templateId') as string
  if (!templateId) throw new Error('Template required')

  const source = await prisma.workoutTemplate.findFirst({
    where: { id: templateId, coachId: session.userId },
  })
  if (!source) throw new Error('Template not found')

  await prisma.workoutTemplate.create({
    data: {
      coachId: session.userId,
      type: source.type,
      sessionType: source.sessionType,
      title: `${source.title} (copy)`,
      description: source.description,
      distanceKm: source.distanceKm,
      durationMin: source.durationMin,
      notes: source.notes,
      structure: source.structure ?? undefined,
      swimEnvironment: source.swimEnvironment ?? undefined,
      swimStructure: source.swimStructure ?? undefined,
      plannedDistanceMeters: source.plannedDistanceMeters ?? undefined,
      tags: source.tags,
    },
  })

  revalidatePath('/workouts')
  revalidatePath(`/workouts/library/${sportSlug(source.type)}`)
}

export async function updateRace(formData: FormData) {
  const raceId = formData.get('raceId') as string
  await requireRaceAccess(raceId)
  const raceType = formData.get('type') as RaceType
  const sportRaw = formData.get('sport') as WorkoutType | null
  const priorityRaw = (formData.get('priority') as RacePriority | null) || RacePriority.C
  const intentRaw = (formData.get('intent') as RaceIntent | null) || RaceIntent.PLANNED
  const courseType = parseRaceCourseType(formData.get('courseType'))
  const triathlonDistance =
    raceType === RaceType.TRIATHLON ? parseTriathlonDistance(formData.get('triathlonDistance')) : null
  const hyroxDivision =
    raceType === RaceType.HYROX ? parseHyroxDivision(formData.get('hyroxDivision')) : null
  if (raceType === RaceType.HYROX && !hyroxDivision) {
    throw new Error('Pick a HYROX division.')
  }
  const isTriCustom = triathlonDistance === TriathlonDistance.CUSTOM
  const customDistanceKm = isTriCustom
    ? sumTriCustomDistanceKm(formData)
    : parseCustomDistanceKm(formData.get('customDistanceKm'))
  const returnTo = (formData.get('returnTo') as string) || '/season'
  const { preparationWeeks, preparationBlocks } =
    parseRacePreparationFields(formData)

  const raceDate = requireDateOnly(formData.get('date'))
  const raceName = String(formData.get('name') ?? '').trim()
  if (!raceName) throw new Error('Race name is required.')

  const coverUrl = await resolveRaceCoverUpdate(raceId, formData)

  const race = await prisma.race.update({
    where: { id: raceId },
    data: {
      name: raceName,
      date: raceDate,
      location: parseOptionalString(formData.get('location')),
      type: raceType,
      sport: sportRaw || defaultSportForRaceType(raceType),
      courseType,
      triathlonDistance,
      hyroxDivision,
      customDistanceKm,
      priority: priorityRaw,
      intent: intentRaw,
      goal: parseOptionalString(formData.get('goal')),
      url: parseOptionalString(formData.get('url')),
      preparationWeeks,
      preparationBlocks:
        preparationBlocks === null
          ? Prisma.DbNull
          : (preparationBlocks as Prisma.InputJsonValue),
      ...(coverUrl !== undefined ? { coverImageUrl: coverUrl } : {}),
    },
    select: { id: true, athleteId: true },
  })

  await ensureTriathlonLegsForRace(race.id, raceType)
  if (raceUsesLegs(raceType)) {
    await saveRaceLegPlanFields(race.id, formData, { persistDistances: isTriCustom })
  } else {
    // Clear overall Strava when converting away is handled by ensure (deletes legs).
  }

  revalidatePath('/season')
  revalidatePath(`/athletes/${race.athleteId}`)
  revalidatePath(`/season/${race.id}/edit`)
  await onRacesCalendarDataChanged(race.athleteId)
  const skipRedirect = formData.get('skipRedirect') === '1'
  if (!skipRedirect) {
    redirect(returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/season')
  }
}

export async function setRaceIntent(formData: FormData) {
  const raceId = formData.get('raceId') as string
  await requireRaceAccess(raceId)
  const intentRaw = formData.get('intent') as RaceIntent
  if (intentRaw !== RaceIntent.PLANNED && intentRaw !== RaceIntent.WATCHING) {
    throw new Error('Invalid race intent')
  }

  const race = await prisma.race.update({
    where: { id: raceId },
    data: { intent: intentRaw },
    select: { athleteId: true },
  })

  revalidatePath('/season')
  revalidatePath(`/athletes/${race.athleteId}`)
  await onRacesCalendarDataChanged(race.athleteId)
}

export async function logRaceOutcome(formData: FormData) {
  const session = await requireSession()
  const raceId = formData.get('raceId') as string
  const outcomeRaw = formData.get('outcome') as RaceOutcome
  const allowed: RaceOutcome[] = [
    RaceOutcome.FINISHED,
    RaceOutcome.DID_NOT_START,
    RaceOutcome.DNF,
    RaceOutcome.DISMISSED,
  ]
  if (!allowed.includes(outcomeRaw)) {
    throw new Error('Invalid race outcome')
  }

  const existing =
    isCoach(session)
      ? await prisma.race.findFirst({
        where: { id: raceId, athlete: athleteOwnedByCoachWhere(session.userId) },
        select: { id: true, athleteId: true, type: true },
      })
      : await prisma.race.findFirst({
        where: {
          id: raceId,
          athleteId: (await resolveAthleteId(session)) ?? '',
        },
        select: { id: true, athleteId: true, type: true },
      })

  if (!existing) throw new Error('Race not found')

  const resultTime =
    outcomeRaw === RaceOutcome.FINISHED || outcomeRaw === RaceOutcome.DNF
      ? parseOptionalString(formData.get('resultTime'))
      : null
  const resultPlace =
    outcomeRaw === RaceOutcome.FINISHED
      ? parseOptionalString(formData.get('resultPlace'))
      : null
  const resultPlaceGender =
    outcomeRaw === RaceOutcome.FINISHED
      ? parseOptionalString(formData.get('resultPlaceGender'))
      : null
  const resultPlaceAg =
    outcomeRaw === RaceOutcome.FINISHED
      ? parseOptionalString(formData.get('resultPlaceAg'))
      : null
  const resultNotes =
    outcomeRaw === RaceOutcome.DISMISSED
      ? null
      : parseOptionalString(formData.get('resultNotes'))

  const hasManualMetrics = formData.has('actualDistanceKm')
  const actualDistanceKm = hasManualMetrics
    ? (parseOptionalFloat(formData.get('actualDistanceKm')) ?? null)
    : undefined
  const actualDurationMin = hasManualMetrics
    ? (parseOptionalFloat(formData.get('actualDurationMin')) ?? null)
    : undefined
  const averageHeartrate = hasManualMetrics
    ? (parseOptionalFloat(formData.get('averageHeartrate')) ?? null)
    : undefined
  const elevationGainM = hasManualMetrics
    ? (parseOptionalFloat(formData.get('elevationGainM')) ?? null)
    : undefined

  const isLoggedResult =
    outcomeRaw === RaceOutcome.FINISHED ||
    outcomeRaw === RaceOutcome.DID_NOT_START ||
    outcomeRaw === RaceOutcome.DNF

  await prisma.race.update({
    where: { id: raceId },
    data: {
      outcome: outcomeRaw,
      resultTime,
      resultPlace,
      resultPlaceGender,
      resultPlaceAg,
      resultNotes,
      ...(hasManualMetrics
        ? {
            actualDistanceKm,
            actualDurationMin,
            averageHeartrate,
            elevationGainM,
          }
        : {}),
      resultLoggedAt: new Date(),
      resultDismissedAt:
        isLoggedResult && session.hasAthlete ? null : undefined,
    },
  })

  if (raceUsesLegs(existing.type) && outcomeRaw !== RaceOutcome.DISMISSED) {
    await ensureTriathlonLegsForRace(existing.id, existing.type)
    await saveRaceLegResultFields(existing.id, formData)
  }

  if (isLoggedResult && session.hasAthlete && !isCoach(session)) {
    const { askOrCommentOnRace } = await import('@/app/actions/coaching-inbox')
    const {
      formatRaceFeedbackReportBody,
      RACE_RESULT_LOGGED_MESSAGE,
    } = await import('@/lib/race-feedback-report')
    const updated = await prisma.race.findUnique({
      where: { id: raceId },
      select: {
        outcome: true,
        resultTime: true,
        resultPlace: true,
        resultPlaceGender: true,
        resultPlaceAg: true,
        resultNotes: true,
        type: true,
        legs: {
          select: {
            kind: true,
            sortOrder: true,
            resultTime: true,
            actualDurationMin: true,
          },
          orderBy: { sortOrder: 'asc' },
        },
      },
    })
    const hasReport = updated ? Boolean(formatRaceFeedbackReportBody(updated)) : false
    if (hasReport) {
      // Structured result lives on the race card; keep a short placeholder for the thread.
      const noteForm = new FormData()
      noteForm.set('raceId', raceId)
      noteForm.set('body', RACE_RESULT_LOGGED_MESSAGE)
      try {
        await askOrCommentOnRace(noteForm)
      } catch {
        // No connected coach or other soft failure — race result still saved
      }
      try {
        const { syncRaceFeedbackToThread } = await import('@/app/actions/coaching-inbox')
        await syncRaceFeedbackToThread({
          raceId,
          athleteId: existing.athleteId,
          resultNotes: updated?.resultNotes ?? null,
        })
      } catch {
        // Soft-fail — result still saved
      }
    }
  }

  revalidatePath('/dashboard')
  revalidatePath('/season')
  revalidatePath('/inbox')
  revalidatePath('/inbox', 'layout')
  revalidatePath('/', 'layout')
  revalidatePath(`/athletes/${existing.athleteId}`)
  await onRacesCalendarDataChanged(existing.athleteId)

  if (outcomeRaw !== RaceOutcome.FINISHED) {
    return { pbSuggestion: null }
  }

  const { evaluatePersonalBestSuggestionForRace } = await import('@/app/actions/personal-bests')
  const pbSuggestion = await evaluatePersonalBestSuggestionForRace(raceId)
  return { pbSuggestion }
}

export async function logManualWorkout(formData: FormData) {
  const session = await requireAthleteSession()

  const date = formData.get('date') as string
  const type = formData.get('type') as WorkoutType
  const titleInput = parseOptionalString(formData.get('title'))
  const title = titleInput || WORKOUT_TYPE_LABELS[type] || 'Workout'
  const actualDistance = parseOptionalFloat(formData.get('actualDistance'))
  const actualDuration = parseOptionalInt(formData.get('actualDuration'))
  const rpe = parseOptionalInt(formData.get('rpe'))
  const athleteNotes = parseOptionalString(formData.get('athleteNotes'))
  const completedAt = parseDateOnly(date)
  const sortOrder = await getNextWorkoutSortOrder(session.athleteId, completedAt)

  await prisma.workout.create({
    data: {
      athleteId: session.athleteId,
      date: completedAt,
      sortOrder,
      type,
      sessionType: SessionType.CUSTOM,
      title,
      status: WorkoutStatus.COMPLETED,
      selfLogged: true,
      result: {
        create: {
          actualDistance,
          actualDuration,
          rpe,
          athleteNotes,
          athleteNotesPrivate: false,
          completedAt,
        },
      },
    },
  })

  revalidatePath('/training')
  revalidatePath('/dashboard')
  revalidatePath('/training')
  revalidatePath('/progress')
}

export async function deleteRace(formData: FormData) {
  const raceId = formData.get('raceId') as string
  const { race } = await requireRaceAccess(raceId)
  await prisma.race.delete({ where: { id: raceId } })

  revalidatePath('/season')
  revalidatePath(`/athletes/${race.athleteId}`)
  await onRacesCalendarDataChanged(race.athleteId)
}
