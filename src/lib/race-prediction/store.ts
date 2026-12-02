import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import type { TrainingRacePrediction } from './from-training'
import type { RaceDistanceKey } from './vdot'

export type RacePredictionSnapshotSource = 'dashboard' | 'weekly_backfill'

export type StoredRacePredictionSnapshot = {
  id: string
  athleteId: string
  asOf: Date
  source: RacePredictionSnapshotSource
  vdot: number
  confidence: string
  fiveKMin: number
  tenKMin: number
  halfMin: number
  marathonMin: number
  prediction: TrainingRacePrediction
  createdAt: Date
}

function minutesFor(
  prediction: TrainingRacePrediction,
  key: RaceDistanceKey,
): number | null {
  return prediction.predictions.find((p) => p.key === key)?.predictedMinutes ?? null
}

function rowToStored(row: {
  id: string
  athleteId: string
  asOf: Date
  source: string
  vdot: number
  confidence: string
  fiveKMin: number
  tenKMin: number
  halfMin: number
  marathonMin: number
  predictionJson: unknown
  createdAt: Date
}): StoredRacePredictionSnapshot {
  return {
    id: row.id,
    athleteId: row.athleteId,
    asOf: row.asOf,
    source: row.source as RacePredictionSnapshotSource,
    vdot: row.vdot,
    confidence: row.confidence,
    fiveKMin: row.fiveKMin,
    tenKMin: row.tenKMin,
    halfMin: row.halfMin,
    marathonMin: row.marathonMin,
    prediction: row.predictionJson as TrainingRacePrediction,
    createdAt: row.createdAt,
  }
}

export function predictionToDistanceMinutes(
  prediction: TrainingRacePrediction,
): {
  fiveKMin: number
  tenKMin: number
  halfMin: number
  marathonMin: number
} | null {
  const fiveKMin = minutesFor(prediction, 'fiveK')
  const tenKMin = minutesFor(prediction, 'tenK')
  const halfMin = minutesFor(prediction, 'half')
  const marathonMin = minutesFor(prediction, 'marathon')
  if (
    fiveKMin == null ||
    tenKMin == null ||
    halfMin == null ||
    marathonMin == null
  ) {
    return null
  }
  return { fiveKMin, tenKMin, halfMin, marathonMin }
}

export async function listRacePredictionSnapshots(
  athleteId: string,
  limit = 52,
): Promise<StoredRacePredictionSnapshot[]> {
  if (
    !athleteId ||
    athleteId.startsWith('empty-') ||
    athleteId === 'general' ||
    athleteId.startsWith('ath_test')
  ) {
    return []
  }
  const rows = await prisma.athleteRacePredictionSnapshot.findMany({
    where: { athleteId },
    orderBy: { asOf: 'desc' },
    take: Math.min(104, Math.max(1, limit)),
  })
  return rows.map(rowToStored)
}

export async function hasRacePredictionSnapshotToday(
  athleteId: string,
  day: Date = new Date(),
): Promise<boolean> {
  const start = new Date(
    Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate()),
  )
  const end = new Date(start)
  end.setUTCDate(end.getUTCDate() + 1)
  const count = await prisma.athleteRacePredictionSnapshot.count({
    where: {
      athleteId,
      asOf: { gte: start, lt: end },
    },
  })
  return count > 0
}

export async function saveRacePredictionSnapshot(args: {
  athleteId: string
  source: RacePredictionSnapshotSource
  prediction: TrainingRacePrediction
  asOf?: Date
}): Promise<StoredRacePredictionSnapshot | null> {
  const mins = predictionToDistanceMinutes(args.prediction)
  if (!mins) return null

  const asOf = args.asOf ?? new Date()
  const row = await prisma.athleteRacePredictionSnapshot.create({
    data: {
      athleteId: args.athleteId,
      asOf,
      source: args.source,
      vdot: args.prediction.vdot,
      confidence: args.prediction.confidence,
      fiveKMin: mins.fiveKMin,
      tenKMin: mins.tenKMin,
      halfMin: mins.halfMin,
      marathonMin: mins.marathonMin,
      predictionJson: args.prediction as unknown as Prisma.InputJsonValue,
    },
  })
  return rowToStored(row)
}

/** Persist at most once per UTC day. */
export async function saveRacePredictionSnapshotThrottled(args: {
  athleteId: string
  source: RacePredictionSnapshotSource
  prediction: TrainingRacePrediction
}): Promise<StoredRacePredictionSnapshot | null> {
  if (await hasRacePredictionSnapshotToday(args.athleteId)) {
    return null
  }
  return saveRacePredictionSnapshot(args)
}
