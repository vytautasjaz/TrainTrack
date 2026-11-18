import { WorkoutStatus, WorkoutType } from '@prisma/client'
import { collectAthleteData } from '@/lib/coach-engine/collect'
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
    take: 40,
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
  const data = await collectAthleteData(athleteId, {
    lookbackWeeks: 12,
    maxSessions: 40,
  })

  const qualityEfforts = await loadQualityLapEfforts(
    athleteId,
    data.paces.easy,
    12,
  )

  const profile = {
    thresholdPaceMinPerKm: data.paces.threshold,
    vo2PaceMinPerKm: data.paces.vo2,
    easyPaceMinPerKm: data.paces.easy,
  }

  const prediction = buildTrainingRacePrediction({
    sessions: data.recentSessions,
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
    sessions: data.recentSessions,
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
