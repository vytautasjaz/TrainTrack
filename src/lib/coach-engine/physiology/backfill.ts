import { WorkoutType } from '@prisma/client'
import { toDateKey, parseDateOnly } from '@/lib/dates'
import type { CollectedAthleteData } from '@/lib/coach-engine/types'
import { buildAthleteState, parseAthleteLevel } from '@/lib/coach-engine/state'
import { buildAthletePhysiologyModel } from './build-apm'
import { buildAthleteFingerprint } from './fingerprint'
import {
  aggregateStreamFeatures,
  extractSessionStreamFeatures,
} from './stream-features'
import {
  savePhysiologySnapshot,
  type StoredPhysiologySnapshot,
} from './store'

/** Prefer at least this many distinct UTC weeks before skipping backfill. */
export const PHYSIOLOGY_BACKFILL_MIN_WEEKS = 8
/** Cap inserts per Fitness request so cold loads stay bounded. */
export const PHYSIOLOGY_BACKFILL_MAX_INSERTS = 8
/** How many completed weeks to consider for backfill. */
export const PHYSIOLOGY_BACKFILL_LOOKBACK_WEEKS = 12

/** Monday (UTC) date key for the ISO-style week containing `date`. */
export function utcMondayKey(date: Date): string {
  const d = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  )
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7))
  return toDateKey(d)
}

/** Sunday (UTC) date key for the week that starts on Monday `mondayKey`. */
export function utcSundayKeyFromMonday(mondayKey: string): string {
  const monday = parseDateOnly(mondayKey)
  monday.setUTCDate(monday.getUTCDate() + 6)
  return toDateKey(monday)
}

export function countDistinctUtcWeeks(
  snapshots: { asOf: Date }[],
): number {
  return new Set(snapshots.map((s) => utcMondayKey(s.asOf))).size
}

/**
 * Past completed week-ends (Sunday YYYY-MM-DD), oldest first, skipping weeks
 * that already have a snapshot. Current (incomplete) week is excluded.
 */
export function selectWeekEndsForBackfill(args: {
  now: Date
  existingAsOfs: Date[]
  lookbackWeeks?: number
  maxInserts?: number
}): string[] {
  const lookbackWeeks =
    args.lookbackWeeks ?? PHYSIOLOGY_BACKFILL_LOOKBACK_WEEKS
  const maxInserts = args.maxInserts ?? PHYSIOLOGY_BACKFILL_MAX_INSERTS
  const existingWeeks = new Set(args.existingAsOfs.map((d) => utcMondayKey(d)))

  const currentMonday = utcMondayKey(args.now)
  const currentMondayDate = parseDateOnly(currentMonday)

  const candidates: string[] = []
  for (let i = 1; i <= lookbackWeeks; i++) {
    const monday = new Date(currentMondayDate)
    monday.setUTCDate(monday.getUTCDate() - i * 7)
    const mondayKey = toDateKey(monday)
    if (existingWeeks.has(mondayKey)) continue
    candidates.push(utcSundayKeyFromMonday(mondayKey))
  }

  // Oldest first, then cap.
  candidates.reverse()
  return candidates.slice(0, maxInserts)
}

/** Filter a collected pack to sessions/weeks on or before `asOfDateKey`. */
export function sliceCollectedDataAsOf(
  data: CollectedAthleteData,
  asOfDateKey: string,
): CollectedAthleteData {
  const recentSessions = data.recentSessions.filter(
    (s) => s.date <= asOfDateKey,
  )
  const weekSummaries = data.weekSummaries.filter(
    (w) => w.weekStart <= asOfDateKey,
  )
  const races = data.races.filter((r) => r.date <= asOfDateKey)

  const bandLow =
    data.hr.resting != null && data.hr.max != null
      ? Math.round(data.hr.resting + (data.hr.max - data.hr.resting) * 0.55)
      : 130
  const bandHigh =
    data.hr.resting != null && data.hr.max != null
      ? Math.round(data.hr.resting + (data.hr.max - data.hr.resting) * 0.7)
      : 150

  const sessionStreamFeatures = recentSessions
    .filter((s) => s.type === WorkoutType.RUN && s.status === 'COMPLETED')
    .map((s) =>
      extractSessionStreamFeatures(s.stravaStreamsCache, {
        hrBandLow: bandLow,
        hrBandHigh: bandHigh,
      }),
    )
    .filter((f): f is NonNullable<typeof f> => f != null)

  const streamFeatures = aggregateStreamFeatures(sessionStreamFeatures)

  return {
    ...data,
    races,
    recentSessions,
    weekSummaries,
    streamFeatures:
      streamFeatures.withHrCount > 0 ? streamFeatures : null,
  }
}

/**
 * When stored history spans fewer than MIN weeks, recompute APM as-of past
 * week ends from the already-fetched collect payload and persist snapshots.
 */
export async function ensurePhysiologyHistoryBackfill(args: {
  athleteId: string
  data: CollectedAthleteData
  history: StoredPhysiologySnapshot[]
  level?: string | null
  now?: Date
}): Promise<number> {
  const now = args.now ?? new Date()
  if (
    countDistinctUtcWeeks(args.history) >= PHYSIOLOGY_BACKFILL_MIN_WEEKS
  ) {
    return 0
  }

  const weekEnds = selectWeekEndsForBackfill({
    now,
    existingAsOfs: args.history.map((h) => h.asOf),
  })
  if (weekEnds.length === 0) return 0

  const level = parseAthleteLevel(args.level ?? 'intermediate')
  let saved = 0

  for (const sundayKey of weekEnds) {
    const sliced = sliceCollectedDataAsOf(args.data, sundayKey)
    if (
      sliced.weekSummaries.length === 0 &&
      sliced.recentSessions.length === 0
    ) {
      continue
    }

    const state = buildAthleteState(sliced, level)
    const asOfIso = parseDateOnly(sundayKey).toISOString()
    const model = buildAthletePhysiologyModel({
      state,
      data: sliced,
      asOf: asOfIso,
    })
    const fingerprint = buildAthleteFingerprint(model)

    try {
      await savePhysiologySnapshot({
        athleteId: args.athleteId,
        source: 'recompute',
        model,
        fingerprint,
        prediction: null,
        asOf: parseDateOnly(sundayKey),
      })
      saved += 1
    } catch {
      // Skip failed week; dashboard still renders.
    }
  }

  return saved
}
