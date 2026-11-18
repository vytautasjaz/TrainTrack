import { collectAthleteData } from '@/lib/coach-engine/collect'
import { buildAthleteState, parseAthleteLevel } from '@/lib/coach-engine/state'
import type { CollectedWeek } from '@/lib/coach-engine/types'
import { parseDateOnly } from '@/lib/dates'
import { buildAthletePhysiologyModel } from './build-apm'
import { buildAthleteFingerprint } from './fingerprint'
import { mergeFingerprintWithPrior, applyPriorValuesToModel } from './merge'
import { predictResponse } from './predict'
import { calculateCapabilities, calculateGaps } from '@/lib/coach-engine/capability'
import { getDemandProfile } from '@/lib/coach-engine/demand'
import { resolveGoalProfile } from '@/lib/coach-engine/goal'
import {
  getLatestPhysiologySnapshot,
  listPhysiologySnapshots,
  savePhysiologySnapshotThrottled,
  type StoredPhysiologySnapshot,
} from './store'
import {
  ensurePhysiologyHistoryBackfill,
  utcMondayKey,
  utcSundayKeyFromMonday,
} from './backfill'
import { todayDateOnly } from '@/lib/dates'

/** Snapshots loaded for Fitness trends (~6 months of weekly/daily points). */
const PHYSIOLOGY_HISTORY_LIMIT = 26
import type {
  AthleteFingerprint,
  AthletePhysiologyModel,
  MetricEnvelope,
  MetricTrend,
  ResponsePrediction,
  ToleranceRange,
} from './types'
import type { AggregatedStreamFeatures } from './stream-features'
import {
  rateProfileMetric,
  type ProfileRating,
  type ProfileRatingContext,
  type TrainingTone,
} from './interpret'

export type PhysiologyMetricGroupId =
  | 'capacity'
  | 'quality'
  | 'recovery'
  | 'endurance'

export type { ProfileRating, TrainingTone }
/** @deprecated Prefer ProfileRating / TrainingTone */
export type PhysiologyRating = ProfileRating
/** @deprecated Prefer TrainingTone */
export type PhysiologyTone = TrainingTone

export type PhysiologyMetricCardVm = {
  id: string
  label: string
  /** Short label for compact tiles */
  shortLabel?: string
  value: number
  unit?: string
  previousValue: number | null
  trend: MetricTrend
  confidence: number
  explanation: string
  group: PhysiologyMetricGroupId
  /** Coach-style label + insight for UI. */
  rating: ProfileRating
  /** For tolerance cards */
  range?: { current: number; optimal: number; upperLimit: number }
}

export type PhysiologyTrendPoint = {
  asOf: string
  value: number
  /** Real DB snapshot vs live recompute vs inferred prior. */
  kind: 'snapshot' | 'live' | 'estimated'
  /** Current calendar week — totals can still rise. */
  inProgress?: boolean
}

export type PhysiologyTrendSeriesVm = {
  id: string
  label: string
  unit?: string
  /** Oldest → newest */
  points: PhysiologyTrendPoint[]
  /** Last − first over the series (null if < 2 points) */
  delta: number | null
  rating: ProfileRating
}

export type PhysiologyDashboardVm = {
  athleteId: string
  athleteName: string
  asOf: string | null
  source: string | null
  hasSnapshot: boolean
  cards: PhysiologyMetricCardVm[]
  fingerprint: {
    volumeResponder: number
    thresholdResponder: number
    vo2Responder: number
    longRunResponder: number
    frequencyResponder: number
  } | null
  prediction: ResponsePrediction | null
  streamFeatures: AggregatedStreamFeatures | null
  historyCount: number
  /** Snapshot-based sparklines (empty until enough history). */
  trends: PhysiologyTrendSeriesVm[]
}

function trendArrow(trend: MetricTrend): string {
  if (trend === 'improving') return 'improving'
  if (trend === 'declining') return 'declining'
  return 'stable'
}

function cardFromEnvelope(
  id: string,
  label: string,
  shortLabel: string,
  group: PhysiologyMetricGroupId,
  env: MetricEnvelope,
  explanation: string,
  unit?: string,
  ctx?: ProfileRatingContext,
): PhysiologyMetricCardVm {
  const displayValue = env.value
  return {
    id,
    label,
    shortLabel,
    group,
    value: displayValue,
    unit,
    previousValue: env.previousValue ?? null,
    trend: trendArrow(env.trend) as MetricTrend,
    confidence: env.confidence,
    explanation,
    rating: rateProfileMetric(id, displayValue, null, ctx),
  }
}

function cardFromTolerance(
  id: string,
  label: string,
  shortLabel: string,
  group: PhysiologyMetricGroupId,
  tol: ToleranceRange,
  explanation: string,
  unit: string,
): PhysiologyMetricCardVm {
  const range = {
    current: tol.current,
    optimal: tol.optimal,
    upperLimit: tol.upperLimit,
  }
  return {
    id,
    label,
    shortLabel,
    group,
    value: tol.optimal,
    unit,
    previousValue: null,
    trend: tol.trend,
    confidence: tol.confidence,
    explanation,
    range,
    rating: rateProfileMetric(id, tol.current, range),
  }
}

function buildCards(
  model: AthletePhysiologyModel,
  opts?: { currentWeekInProgress?: boolean },
): PhysiologyMetricCardVm[] {
  const ctx: ProfileRatingContext = {
    aerobicBase: model.aerobic.aerobicStrength.value,
    thresholdCapacity: model.threshold.thresholdStrength.value,
    vo2Fitness: model.intensity.vo2Response.value,
  }
  const volumeExplanation = opts?.currentWeekInProgress
    ? 'Completed run kilometres so far this week (still in progress) vs your productive weekly range.'
    : 'Completed run kilometres in the latest week vs your productive weekly range.'
  return [
    cardFromEnvelope(
      'aerobicStrength',
      'Aerobic base',
      'Base',
      'capacity',
      model.aerobic.aerobicStrength,
      'Your underlying easy-running engine.',
      undefined,
      ctx,
    ),
    cardFromEnvelope(
      'aerobicEfficiency',
      'Aerobic efficiency',
      'Efficiency',
      'capacity',
      model.aerobic.aerobicEfficiency,
      'How much pace you produce at a given effort / HR.',
    ),
    cardFromTolerance(
      'volumeTolerance',
      'Weekly volume',
      'Volume',
      'capacity',
      model.aerobic.volumeTolerance,
      volumeExplanation,
      'km/wk',
    ),
    cardFromTolerance(
      'frequencyTolerance',
      'Running days',
      'Days',
      'capacity',
      model.aerobic.frequencyTolerance,
      'Run days per week vs your productive frequency.',
      'days',
    ),
    cardFromEnvelope(
      'thresholdStrength',
      'Threshold capacity',
      'Threshold',
      'quality',
      model.threshold.thresholdStrength,
      'How strong your controlled threshold work currently is.',
    ),
    cardFromEnvelope(
      'thresholdDurability',
      'Threshold repeatability',
      'Repeatability',
      'quality',
      model.threshold.thresholdDurability,
      'How consistently you can repeat threshold work without quality falling off.',
    ),
    cardFromEnvelope(
      'vo2Response',
      'VO₂ fitness',
      'VO₂',
      'quality',
      model.intensity.vo2Response,
      'Current high-intensity aerobic fitness.',
    ),
    cardFromEnvelope(
      'fatigueResistance',
      'Fatigue resistance',
      'Resistance',
      'recovery',
      model.fatigue.fatigueResistance,
      'How much training stress you absorb before quality drops.',
    ),
    cardFromEnvelope(
      'overreachRisk',
      'Overreach risk',
      'Risk',
      'recovery',
      model.fatigue.overreachRisk,
      'Lower is better — risk of load tipping into unproductive fatigue.',
    ),
    cardFromEnvelope(
      'recoverySpeed',
      'Recovery',
      'Recovery',
      'recovery',
      model.recovery.recoverySpeed,
      'How quickly performance returns after demanding training.',
    ),
    cardFromEnvelope(
      'longRunTolerance',
      'Long-run tolerance',
      'Long run',
      'endurance',
      model.durability.longRunTolerance,
      'Longest run distance you tolerate well.',
      'km',
    ),
    cardFromEnvelope(
      'marathonReadiness',
      'Marathon readiness',
      'Marathon',
      'endurance',
      model.durability.marathonReadiness,
      'Readiness for longer racing from volume, long runs, and consistency.',
    ),
  ]
}

type MetricExtractor = {
  id: string
  label: string
  unit?: string
  read: (model: AthletePhysiologyModel) => {
    value: number
    previousValue?: number | null
  }
}

const TREND_METRICS: MetricExtractor[] = [
  {
    id: 'aerobicStrength',
    label: 'Aerobic base',
    read: (m) => m.aerobic.aerobicStrength,
  },
  {
    id: 'thresholdStrength',
    label: 'Threshold capacity',
    read: (m) => m.threshold.thresholdStrength,
  },
  {
    id: 'vo2Response',
    label: 'VO₂ fitness',
    read: (m) => m.intensity.vo2Response,
  },
  {
    id: 'fatigueResistance',
    label: 'Fatigue resistance',
    read: (m) => m.fatigue.fatigueResistance,
  },
  {
    id: 'recoverySpeed',
    label: 'Recovery',
    read: (m) => m.recovery.recoverySpeed,
  },
  {
    id: 'marathonReadiness',
    label: 'Marathon readiness',
    read: (m) => m.durability.marathonReadiness,
  },
  {
    id: 'longRunTolerance',
    label: 'Long-run tolerance',
    unit: 'km',
    read: (m) => m.durability.longRunTolerance,
  },
  {
    id: 'volumeTolerance',
    label: 'Weekly run volume',
    unit: 'km/wk',
    read: (m) => ({
      value: m.aerobic.volumeTolerance.current,
      previousValue: null,
    }),
  },
]

/** Completed run km per week from collect — source of truth for volume trends. */
function volumeTrendPointsFromWeeks(
  weeksNewestFirst: CollectedWeek[],
  now: Date = todayDateOnly(),
): PhysiologyTrendPoint[] {
  const currentMonday = utcMondayKey(now)
  return [...weeksNewestFirst]
    .reverse()
    .map((w) => {
      const sunday = utcSundayKeyFromMonday(w.weekStart)
      const inProgress = w.weekStart === currentMonday
      return {
        asOf: parseDateOnly(sunday).toISOString(),
        value: Math.round(w.completedDistanceKm * 10) / 10,
        kind: inProgress ? ('live' as const) : ('snapshot' as const),
        inProgress,
      }
    })
}

function buildTrendSeries(
  historyOldestFirst: StoredPhysiologySnapshot[],
  live: AthletePhysiologyModel,
  weekSummaries?: CollectedWeek[],
): PhysiologyTrendSeriesVm[] {
  const volumeFromWeeks =
    weekSummaries && weekSummaries.length >= 2
      ? volumeTrendPointsFromWeeks(weekSummaries)
      : null

  // Need history (or week volume series) — don't invent a chart from one point.
  if (historyOldestFirst.length < 2 && !volumeFromWeeks) return []

  const ctx: ProfileRatingContext = {
    aerobicBase: live.aerobic.aerobicStrength.value,
    thresholdCapacity: live.threshold.thresholdStrength.value,
    vo2Fitness: live.intensity.vo2Response.value,
  }

  return TREND_METRICS.map((metric) => {
    const liveRead = metric.read(live)
    const liveAsOf = live.asOf

    let series: PhysiologyTrendPoint[]
    if (metric.id === 'volumeTolerance' && volumeFromWeeks) {
      // Prefer real weekly completed run km — not APM rolling averages from snapshots.
      series = volumeFromWeeks
    } else if (historyOldestFirst.length < 2) {
      return {
        id: metric.id,
        label: metric.label,
        unit: metric.unit,
        points: [],
        delta: null,
        rating: rateProfileMetric(metric.id, liveRead.value, null, ctx),
      }
    } else {
      const fromHistory: PhysiologyTrendPoint[] = historyOldestFirst.map(
        (snap) => ({
          asOf: snap.asOf.toISOString(),
          value: metric.read(snap.model).value,
          kind: 'snapshot' as const,
        }),
      )
      const lastHist = fromHistory[fromHistory.length - 1]
      const currentMonday = utcMondayKey(todayDateOnly())
      series =
        lastHist &&
        Math.abs(lastHist.value - liveRead.value) < 0.05 &&
        lastHist.asOf.slice(0, 10) === liveAsOf.slice(0, 10)
          ? fromHistory.map((p, i) => {
              const isLatest = i === fromHistory.length - 1
              const sameWeek =
                utcMondayKey(new Date(p.asOf)) === currentMonday
              return isLatest && sameWeek
                ? { ...p, kind: 'live' as const, inProgress: true }
                : p
            })
          : [
              ...fromHistory,
              {
                asOf: liveAsOf,
                value: liveRead.value,
                kind: 'live' as const,
                inProgress: true,
              },
            ]
    }

    const first = series[0]?.value
    const last = series[series.length - 1]?.value
    const delta =
      first != null && last != null
        ? Math.round((last - first) * 10) / 10
        : null

    const range =
      metric.id === 'volumeTolerance'
        ? {
            current: live.aerobic.volumeTolerance.current,
            optimal: live.aerobic.volumeTolerance.optimal,
            upperLimit: live.aerobic.volumeTolerance.upperLimit,
          }
        : null

    return {
      id: metric.id,
      label: metric.label,
      unit: metric.unit,
      points: series,
      delta,
      rating: rateProfileMetric(
        metric.id,
        last ?? liveRead.value,
        range,
        ctx,
      ),
    }
  }).filter((s) => s.points.length >= 2)
}

/**
 * Load or compute physiology dashboard for an athlete.
 * Always day-throttles a `recompute` snapshot; backfills weekly history when thin.
 */
export async function getPhysiologyDashboard(
  athleteId: string,
): Promise<PhysiologyDashboardVm> {
  const data = await collectAthleteData(athleteId, {
    lookbackWeeks: 12,
    maxSessions: 40,
  })
  const level = parseAthleteLevel('intermediate')
  const state = buildAthleteState(data, level)
  const stored = await getLatestPhysiologySnapshot(athleteId)
  let history = await listPhysiologySnapshots(
    athleteId,
    PHYSIOLOGY_HISTORY_LIMIT,
  )

  let model = buildAthletePhysiologyModel({ state, data })
  model = applyPriorValuesToModel({ model, prior: stored?.model })
  const fingerprint: AthleteFingerprint = mergeFingerprintWithPrior({
    fresh: buildAthleteFingerprint(model),
    prior: stored?.fingerprint,
  })

  const goal = resolveGoalProfile({
    skillSlug: 'run-half-marathon',
    brief: { weekCount: 8, level, notes: '' },
    data,
  })
  const demand = getDemandProfile(goal.demandId)
  const caps = calculateCapabilities(state, data, goal)
  const gaps = calculateGaps(caps, demand.demands)
  const prediction: ResponsePrediction =
    stored?.prediction ??
    predictResponse({ gaps, fingerprint, model })

  try {
    await ensurePhysiologyHistoryBackfill({
      athleteId,
      data,
      history,
      level: 'intermediate',
    })
  } catch {
    // Backfill is best-effort; dashboard still renders.
  }

  try {
    await savePhysiologySnapshotThrottled({
      athleteId,
      source: 'recompute',
      model,
      fingerprint,
      prediction,
    })
  } catch {
    // Dashboard still renders without persist.
  }

  history = await listPhysiologySnapshots(athleteId, PHYSIOLOGY_HISTORY_LIMIT)
  const historyOldestFirst = [...history].reverse()
  const latest = history[0] ?? stored
  const currentWeekInProgress =
    data.weekSummaries[0]?.weekStart === utcMondayKey(todayDateOnly())

  return {
    athleteId,
    athleteName: data.name,
    asOf: latest?.asOf.toISOString() ?? model.asOf,
    source: latest?.source ?? 'recompute',
    hasSnapshot: history.length > 0 || Boolean(stored),
    cards: buildCards(model, { currentWeekInProgress }),
    fingerprint: {
      volumeResponder: fingerprint.volumeResponder.value,
      thresholdResponder: fingerprint.thresholdResponder.value,
      vo2Responder: fingerprint.vo2Responder.value,
      longRunResponder: fingerprint.longRunResponder.value,
      frequencyResponder: fingerprint.frequencyResponder.value,
    },
    prediction,
    streamFeatures: data.streamFeatures ?? null,
    historyCount: history.length,
    trends: buildTrendSeries(historyOldestFirst, model, data.weekSummaries),
  }
}
