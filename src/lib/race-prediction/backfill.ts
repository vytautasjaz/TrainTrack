import { parseDateOnly, toDateKey } from '@/lib/dates'
import {
  countDistinctUtcWeeks,
  utcMondayKey,
  utcSundayKeyFromMonday,
} from '@/lib/coach-engine/physiology/backfill'
import type { CollectedSession } from '@/lib/coach-engine/types'
import {
  buildTrainingRacePrediction,
  type TrainingRacePrediction,
} from './from-training'
import type { QualityLapEffort } from './quality-from-laps'
import {
  listRacePredictionSnapshots,
  saveRacePredictionSnapshot,
  type StoredRacePredictionSnapshot,
} from './store'

export const RACE_PRED_BACKFILL_MIN_WEEKS = 12
export const RACE_PRED_BACKFILL_MAX_INSERTS = 12
export const RACE_PRED_BACKFILL_LOOKBACK_WEEKS = 26

/**
 * Past completed week-ends (Sunday), newest first, skipping weeks that already
 * have a snapshot. Prefer recent weeks — older empty windows often lack hard efforts.
 */
export function selectRecentWeekEndsForBackfill(args: {
  now: Date
  existingAsOfs: Date[]
  lookbackWeeks?: number
}): string[] {
  const lookbackWeeks =
    args.lookbackWeeks ?? RACE_PRED_BACKFILL_LOOKBACK_WEEKS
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
  return candidates
}

export type RacePredictionBackfillInput = {
  athleteId: string
  sessions: CollectedSession[]
  weekCompletedKmByStart: { weekStart: string; km: number }[]
  qualityEfforts: QualityLapEffort[]
  profile?: {
    thresholdPaceMinPerKm?: number | null
    vo2PaceMinPerKm?: number | null
    easyPaceMinPerKm?: number | null
  }
}

function predictAsOf(
  input: RacePredictionBackfillInput,
  asOfDateKey: string,
): TrainingRacePrediction | null {
  const sessions = input.sessions.filter((s) => s.date <= asOfDateKey)
  const qualityEfforts = input.qualityEfforts.filter(
    (q) => q.date <= asOfDateKey,
  )
  const weekCompletedKm = input.weekCompletedKmByStart
    .filter((w) => w.weekStart <= asOfDateKey)
    .map((w) => w.km)

  return buildTrainingRacePrediction({
    sessions,
    weekCompletedKm,
    profile: input.profile,
    qualityEfforts,
  })
}

/**
 * When history is thin, write weekly as-of predictions from already-loaded
 * sessions/laps so Trends has something to chart immediately.
 */
export async function backfillRacePredictionHistory(
  input: RacePredictionBackfillInput,
): Promise<StoredRacePredictionSnapshot[]> {
  const existing = await listRacePredictionSnapshots(input.athleteId, 104)
  if (countDistinctUtcWeeks(existing) >= RACE_PRED_BACKFILL_MIN_WEEKS) {
    return existing
  }

  const weekEnds = selectRecentWeekEndsForBackfill({
    now: new Date(),
    existingAsOfs: existing.map((s) => s.asOf),
    lookbackWeeks: RACE_PRED_BACKFILL_LOOKBACK_WEEKS,
  })

  let inserted = 0
  for (const sundayKey of weekEnds) {
    if (inserted >= RACE_PRED_BACKFILL_MAX_INSERTS) break
    const prediction = predictAsOf(input, sundayKey)
    if (!prediction) continue
    const asOf = parseDateOnly(sundayKey)
    asOf.setUTCHours(12, 0, 0, 0)
    await saveRacePredictionSnapshot({
      athleteId: input.athleteId,
      source: 'weekly_backfill',
      prediction,
      asOf,
    })
    inserted += 1
  }

  return listRacePredictionSnapshots(input.athleteId, 104)
}
