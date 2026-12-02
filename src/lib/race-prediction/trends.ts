import type { TrainingRacePrediction } from './from-training'
import type { StoredRacePredictionSnapshot } from './store'
import type { RaceDistanceKey } from './vdot'

export type RacePredictionTrendPoint = {
  asOf: string
  /** Predicted finish time in minutes. */
  value: number
  kind: 'snapshot' | 'live'
}

export type RacePredictionTrendSeriesVm = {
  id: RaceDistanceKey | 'vdot'
  label: string
  /** minutes for races; empty for VDOT */
  unit: 'min' | ''
  /** Oldest → newest */
  points: RacePredictionTrendPoint[]
  /** Last − first (negative minutes = faster / better for races). */
  delta: number | null
}

const SERIES: {
  id: RaceDistanceKey | 'vdot'
  label: string
  unit: 'min' | ''
  read: (s: StoredRacePredictionSnapshot) => number
  readLive: (p: TrainingRacePrediction) => number | null
}[] = [
  {
    id: 'fiveK',
    label: '5K',
    unit: 'min',
    read: (s) => s.fiveKMin,
    readLive: (p) =>
      p.predictions.find((x) => x.key === 'fiveK')?.predictedMinutes ?? null,
  },
  {
    id: 'tenK',
    label: '10K',
    unit: 'min',
    read: (s) => s.tenKMin,
    readLive: (p) =>
      p.predictions.find((x) => x.key === 'tenK')?.predictedMinutes ?? null,
  },
  {
    id: 'half',
    label: 'Half',
    unit: 'min',
    read: (s) => s.halfMin,
    readLive: (p) =>
      p.predictions.find((x) => x.key === 'half')?.predictedMinutes ?? null,
  },
  {
    id: 'marathon',
    label: 'Marathon',
    unit: 'min',
    read: (s) => s.marathonMin,
    readLive: (p) =>
      p.predictions.find((x) => x.key === 'marathon')?.predictedMinutes ?? null,
  },
]

export type RacePredictionTrendWindow = '4w' | '8w' | '12w' | '26w' | 'all'

export const RACE_PRED_TREND_WINDOWS: {
  id: RacePredictionTrendWindow
  label: string
  /** Lookback in days; null = all history. */
  days: number | null
}[] = [
  { id: '4w', label: '4 weeks', days: 28 },
  { id: '8w', label: '8 weeks', days: 56 },
  { id: '12w', label: '12 weeks', days: 84 },
  { id: '26w', label: '6 months', days: 182 },
  { id: 'all', label: 'All', days: null },
]

/** Keep points within the last `days` (inclusive of live). Recomputes delta. */
export function sliceTrendSeriesByDays(
  series: RacePredictionTrendSeriesVm,
  days: number | null,
  now = new Date(),
): RacePredictionTrendSeriesVm {
  if (days == null) return series
  const cutoff = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  ) - days * 24 * 60 * 60 * 1000

  const points = series.points.filter((p) => {
    const t = new Date(p.asOf).getTime()
    return Number.isFinite(t) && t >= cutoff
  })

  if (points.length < 2) {
    return { ...series, points, delta: null }
  }
  const first = points[0]!.value
  const last = points[points.length - 1]!.value
  return {
    ...series,
    points,
    delta: Math.round((last - first) * 10) / 10,
  }
}

export function sliceAllTrendSeriesByDays(
  trends: RacePredictionTrendSeriesVm[],
  days: number | null,
  now = new Date(),
): RacePredictionTrendSeriesVm[] {
  return trends
    .map((s) => sliceTrendSeriesByDays(s, days, now))
    .filter((s) => s.points.length >= 2)
}

/**
 * Build 5K–marathon trend series from stored snapshots + current live prediction.
 * Needs ≥2 points to chart.
 */
export function buildRacePredictionTrendSeries(
  historyOldestFirst: StoredRacePredictionSnapshot[],
  live: TrainingRacePrediction | null,
): RacePredictionTrendSeriesVm[] {
  if (historyOldestFirst.length < 1 && !live) return []

  return SERIES.map((metric) => {
    const fromHistory: RacePredictionTrendPoint[] = historyOldestFirst.map(
      (snap) => ({
        asOf: snap.asOf.toISOString(),
        value: metric.read(snap),
        kind: 'snapshot' as const,
      }),
    )

    let series = fromHistory
    const liveValue = live ? metric.readLive(live) : null
    if (liveValue != null) {
      const last = fromHistory[fromHistory.length - 1]
      const sameDay =
        last != null &&
        last.asOf.slice(0, 10) === new Date().toISOString().slice(0, 10) &&
        Math.abs(last.value - liveValue) < 0.05
      if (sameDay) {
        series = fromHistory.map((p, i) =>
          i === fromHistory.length - 1
            ? { ...p, kind: 'live' as const, value: liveValue }
            : p,
        )
      } else {
        series = [
          ...fromHistory,
          {
            asOf: new Date().toISOString(),
            value: liveValue,
            kind: 'live' as const,
          },
        ]
      }
    }

    if (series.length < 2) {
      return {
        id: metric.id,
        label: metric.label,
        unit: metric.unit,
        points: series,
        delta: null,
      }
    }

    const first = series[0]!.value
    const lastVal = series[series.length - 1]!.value
    return {
      id: metric.id,
      label: metric.label,
      unit: metric.unit,
      points: series,
      delta: Math.round((lastVal - first) * 10) / 10,
    }
  }).filter((s) => s.points.length >= 2)
}
