import { WorkoutStatus, WorkoutType } from '@prisma/client'
import { collectAthleteData } from '@/lib/coach-engine/collect'
import type { CollectedSession } from '@/lib/coach-engine/types'
import { prisma } from '@/lib/prisma'
import { toDateKey } from '@/lib/dates'
import { backfillRacePredictionHistory } from './backfill'
import {
  buildTrainingRacePrediction,
  type TrainingRacePrediction,
} from './from-training'
import {
  qualityWorkFromLaps,
  type QualityLapEffort,
} from './quality-from-laps'
import { saveRacePredictionSnapshotThrottled } from './store'
import {
  buildRacePredictionTrendSeries,
  type RacePredictionTrendSeriesVm,
} from './trends'
import {
  raceEquivalentsFromVdot,
  trainingPacesFromVdot,
  type VdotRaceEquivalent,
  type VdotTrainingPaces,
} from './vdot-paces'

/** Completed runs only — collect’s mixed session cap drops older runs. */
async function loadCompletedRunSessions(
  athleteId: string,
  lookbackWeeks: number,
  take = 120,
): Promise<CollectedSession[]> {
  const today = new Date()
  const start = new Date(today)
  start.setDate(start.getDate() - lookbackWeeks * 7)

  const workouts = await prisma.workout.findMany({
    where: {
      athleteId,
      type: WorkoutType.RUN,
      status: WorkoutStatus.COMPLETED,
      date: { gte: start, lte: today },
    },
    orderBy: { date: 'desc' },
    take,
    select: {
      date: true,
      type: true,
      title: true,
      status: true,
      plannedDistance: true,
      plannedDuration: true,
      result: {
        select: {
          actualDistance: true,
          actualDuration: true,
          rpe: true,
        },
      },
    },
  })

  return workouts.map((w) => ({
    date: toDateKey(w.date),
    type: w.type,
    title: w.title,
    status: w.status,
    plannedDistanceKm: w.plannedDistance,
    plannedDurationMin: w.plannedDuration,
    actualDistanceKm: w.result?.actualDistance ?? null,
    actualDurationMin: w.result?.actualDuration ?? null,
    rpe: w.result?.rpe ?? null,
    estimatedTss: null,
    stravaStreamsCache: null,
  }))
}

export type RacePredictionAnalyticsVm = {
  athleteId: string
  athleteName: string
  prediction: TrainingRacePrediction | null
  emptyReason: string | null
  /** Oldest→newest series for Trends charts (empty until ≥2 points). */
  trends: RacePredictionTrendSeriesVm[]
  historyCount: number
  /** Daniels training paces for current VDOT (null if no prediction). */
  trainingPaces: VdotTrainingPaces | null
  /** Pure VDOT race-equivalent table (may differ slightly from ranged predictions). */
  raceEquivalents: VdotRaceEquivalent[] | null
}

/** Scan completed runs for hard-lap blocks — by pace, not workout title. */
async function loadQualityLapEfforts(
  athleteId: string,
  easyPaceMinPerKm: number | null,
  lookbackWeeks: number,
): Promise<QualityLapEffort[]> {
  const today = new Date()
  const start = new Date(today)
  start.setDate(start.getDate() - lookbackWeeks * 7)

  const workouts = await prisma.workout.findMany({
    where: {
      athleteId,
      type: WorkoutType.RUN,
      status: WorkoutStatus.COMPLETED,
      date: { gte: start, lte: today },
    },
    orderBy: { date: 'desc' },
    take: 100,
    select: {
      date: true,
      title: true,
      result: { select: { stravaLapsCache: true } },
    },
  })

  const easy = easyPaceMinPerKm ?? 5.5
  const out: QualityLapEffort[] = []
  for (const w of workouts) {
    const work = qualityWorkFromLaps(w.result?.stravaLapsCache, easy)
    if (!work) continue
    out.push({
      date: toDateKey(w.date),
      title: w.title,
      ...work,
    })
  }
  return out
}

export async function getRacePredictionAnalytics(
  athleteId: string,
): Promise<RacePredictionAnalyticsVm> {
  const [data, runSessions] = await Promise.all([
    collectAthleteData(athleteId, {
      lookbackWeeks: 26,
      maxSessions: 100,
    }),
    loadCompletedRunSessions(athleteId, 26, 120),
  ])

  const qualityEfforts = await loadQualityLapEfforts(
    athleteId,
    data.paces.easy,
    26,
  )

  const profile = {
    thresholdPaceMinPerKm: data.paces.threshold,
    vo2PaceMinPerKm: data.paces.vo2,
    easyPaceMinPerKm: data.paces.easy,
  }

  const prediction = buildTrainingRacePrediction({
    sessions: runSessions,
    weekCompletedKm: data.weekSummaries.map((w) => w.completedDistanceKm),
    profile,
    qualityEfforts,
  })

  if (prediction) {
    await saveRacePredictionSnapshotThrottled({
      athleteId,
      source: 'dashboard',
      prediction,
    })
  }

  const history = await backfillRacePredictionHistory({
    athleteId,
    sessions: runSessions,
    weekCompletedKmByStart: data.weekSummaries.map((w) => ({
      weekStart: w.weekStart,
      km: w.completedDistanceKm,
    })),
    qualityEfforts,
    profile,
  })

  const historyOldestFirst = [...history].reverse()
  const trends = buildRacePredictionTrendSeries(historyOldestFirst, prediction)
  const trainingPaces = prediction
    ? trainingPacesFromVdot(prediction.vdot)
    : null
  const raceEquivalents = prediction
    ? raceEquivalentsFromVdot(prediction.vdot)
    : null

  return {
    athleteId: data.athleteId,
    athleteName: data.name,
    prediction,
    emptyReason: prediction
      ? null
      : 'Need completed runs with distance and time — hard efforts with Strava laps work best.',
    trends,
    historyCount: history.length,
    trainingPaces,
    raceEquivalents,
  }
}
