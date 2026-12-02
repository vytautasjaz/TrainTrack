import type { CollectedSession } from '@/lib/coach-engine/types'
import { riegelPredictMinutes } from '@/lib/calculators/race-predictor'
import {
  capacitySpreadPct,
  clampCapacityVdot,
  mixVdotForDistance,
  type CapacityKey,
  type CapacityVdots,
} from './capacity-vdot'
import {
  speedBlockToFiveKSeed,
  thresholdBlockToTenKSeed,
  type QualityLapEffort,
} from './quality-from-laps'
import {
  applyPredictionRange,
  predictionRangePct,
  vdotSpreadPct,
} from './prediction-range'
import {
  predictTimeMinutesForDistance,
  RACE_DISTANCES_KM,
  vdotFromEffort,
  type RaceDistanceKey,
} from './vdot'

export type TrainingEffortSeed = {
  date: string
  title: string
  distanceKm: number
  durationMin: number
  paceMinPerKm: number
  kind: 'best_effort' | 'quality_laps' | 'aerobic_floor' | 'profile_pace'
  /** Speed / threshold / endurance bucket for distance-specific mixing. */
  capacity: CapacityKey
  /** How strongly we trust this seed for current race fitness. */
  weight: number
}

export type RacePredictionRow = {
  key: RaceDistanceKey
  label: string
  distanceKm: number
  /** Best-guess / realistic finish time. */
  predictedMinutes: number
  /** Optimistic (faster) bound. */
  lowMinutes: number
  /** Conservative (slower) bound. */
  highMinutes: number
  paceMinPerKm: number
}

export type TrainingRacePrediction = {
  vdot: number
  confidence: 'high' | 'medium' | 'low'
  confidenceNote: string
  primarySeed: TrainingEffortSeed
  supportingSeeds: TrainingEffortSeed[]
  predictions: RacePredictionRow[]
  /** Per-capacity VDOTs after clamp (null = no signal; fell back in mix). */
  capacityVdots: CapacityVdots
  /** Marathon slowed vs pure VDOT when long-run/volume readiness is thin. */
  marathonAdjustmentPct: number
  assumptions: string[]
}

/** Map a continuous effort to speed / threshold / endurance by distance shape. */
export function capacityForContinuousEffort(distanceKm: number): CapacityKey {
  if (distanceKm < 8) return 'speed'
  if (distanceKm < 16) return 'threshold'
  return 'endurance'
}

/** Profile T must sit in a realistic band vs easy (~7–20% faster). */
function profileThresholdPlausible(
  thresholdPace: number,
  easyPace: number,
): boolean {
  return thresholdPace >= easyPace * 0.8 && thresholdPace <= easyPace * 0.93
}

function paceOf(distanceKm: number, durationMin: number): number {
  return durationMin / distanceKm
}

function daysAgo(dateKey: string, now = new Date()): number {
  const t = new Date(`${dateKey}T12:00:00`).getTime()
  const n = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
  return Math.max(0, Math.round((n - t) / (24 * 60 * 60 * 1000)))
}

function recencyWeight(dateKey: string): number {
  const d = daysAgo(dateKey)
  if (d <= 14) return 1
  if (d <= 28) return 0.85
  if (d <= 42) return 0.7
  if (d <= 63) return 0.5
  return 0.3
}

type CompletedRun = {
  date: string
  title: string
  distanceKm: number
  durationMin: number
  paceMinPerKm: number
}

function completedRuns(sessions: CollectedSession[]): CompletedRun[] {
  const out: CompletedRun[] = []
  for (const s of sessions) {
    if (s.status !== 'COMPLETED' || s.type !== 'RUN') continue
    const distanceKm = s.actualDistanceKm
    const durationMin = s.actualDurationMin
    if (
      distanceKm == null ||
      durationMin == null ||
      distanceKm < 3 ||
      durationMin < 12
    ) {
      continue
    }
    const paceMinPerKm = paceOf(distanceKm, durationMin)
    if (paceMinPerKm > 9) continue
    out.push({
      date: s.date,
      title: s.title,
      distanceKm,
      durationMin,
      paceMinPerKm,
    })
  }
  return out
}

/** Estimate easy pace from profile or slower half of recent runs. */
function estimateEasyPaceMinPerKm(
  runs: CompletedRun[],
  profileEasy?: number | null,
): number {
  if (profileEasy != null && profileEasy > 3 && profileEasy < 9) {
    return profileEasy
  }
  if (runs.length === 0) return 6.0
  const paces = [...runs.map((r) => r.paceMinPerKm)].sort((a, b) => a - b)
  const slow = paces.slice(Math.floor(paces.length / 2))
  return slow[Math.floor(slow.length / 2)] ?? paces[paces.length - 1]!
}

/**
 * Seeds from measured performance only (laps + pace vs easy).
 * Workout titles are display labels — never classifiers.
 */
export function extractTrainingEffortSeeds(
  sessions: CollectedSession[],
  profile?: {
    thresholdPaceMinPerKm?: number | null
    vo2PaceMinPerKm?: number | null
    easyPaceMinPerKm?: number | null
  },
  qualityEfforts: QualityLapEffort[] = [],
): TrainingEffortSeed[] {
  const runs = completedRuns(sessions)
  const easyPace = estimateEasyPaceMinPerKm(runs, profile?.easyPaceMinPerKm)
  const seeds: TrainingEffortSeed[] = []
  const usedQualityKeys = new Set<string>()

  for (const q of qualityEfforts) {
    const recent = recencyWeight(q.date)
    if (q.block === 'speed') {
      const five = speedBlockToFiveKSeed(q)
      seeds.push({
        date: q.date,
        title: `${q.title} (hard reps → 5K eq.)`,
        distanceKm: five.distanceKm,
        durationMin: five.durationMin,
        paceMinPerKm: five.durationMin / five.distanceKm,
        kind: 'quality_laps',
        capacity: 'speed',
        weight: 0.75 * recent,
      })
    } else {
      const ten = thresholdBlockToTenKSeed(q)
      seeds.push({
        date: q.date,
        title: `${q.title} (hard pace → 10K eq.)`,
        distanceKm: ten.distanceKm,
        durationMin: ten.durationMin,
        paceMinPerKm: ten.durationMin / ten.distanceKm,
        kind: 'quality_laps',
        capacity: 'threshold',
        weight: 1.0 * recent,
      })
    }
    usedQualityKeys.add(`${q.date}|${q.title}`)
  }

  for (const r of runs) {
    if (usedQualityKeys.has(`${r.date}|${r.title}`)) continue
    const recent = recencyWeight(r.date)

    // Continuous race-like effort: ≥10% faster than easy, race-shaped distance.
    // Longer efforts need to be closer to threshold to count (not plodding volume).
    const paceCut =
      r.distanceKm >= 16 ? easyPace * 0.88 : easyPace * 0.9
    if (
      r.distanceKm >= 5 &&
      r.distanceKm <= 22 &&
      r.paceMinPerKm <= paceCut
    ) {
      const distanceFactor =
        r.distanceKm <= 12 ? 1 : r.distanceKm <= 18 ? 0.85 : 0.7
      seeds.push({
        ...r,
        kind: 'best_effort',
        capacity: capacityForContinuousEffort(r.distanceKm),
        weight: 1.0 * recent * distanceFactor,
      })
    }
  }

  // Fastest shorter continuous run if clearly faster than easy.
  const continuous = runs
    .filter(
      (r) =>
        r.distanceKm >= 5 &&
        r.distanceKm <= 15 &&
        r.paceMinPerKm <= easyPace * 0.9,
    )
    .sort((a, b) => a.paceMinPerKm - b.paceMinPerKm)
  const fastest = continuous[0]
  if (
    fastest &&
    !seeds.some(
      (s) =>
        s.date === fastest.date &&
        s.title === fastest.title &&
        Math.abs(s.distanceKm - fastest.distanceKm) < 0.2,
    )
  ) {
    seeds.push({
      ...fastest,
      kind: 'best_effort',
      capacity: capacityForContinuousEffort(fastest.distanceKm),
      weight: 0.95 * recencyWeight(fastest.date),
    })
  }

  const strongSeeds = seeds.filter((s) => s.kind !== 'aerobic_floor')
  if (strongSeeds.length === 0) {
    const floor = [...runs]
      .filter((r) => r.distanceKm >= 8)
      .sort((a, b) => a.paceMinPerKm - b.paceMinPerKm)[0]
    if (floor) {
      seeds.push({
        ...floor,
        kind: 'aerobic_floor',
        capacity: 'endurance',
        weight: 0.55 * recencyWeight(floor.date),
      })
    }
  }

  const sessionSeeds = seeds.filter((s) => s.kind !== 'profile_pace')
  sessionSeeds.sort(
    (a, b) => a.paceMinPerKm / a.weight - b.paceMinPerKm / b.weight,
  )

  const performanceSeeds = sessionSeeds.filter(
    (s) => s.kind === 'quality_laps' || s.kind === 'best_effort',
  )
  const medianSessionPace =
    performanceSeeds.length > 0
      ? [...performanceSeeds.map((s) => s.paceMinPerKm)].sort((a, b) => a - b)[
          Math.floor(performanceSeeds.length / 2)
        ]!
      : null

  const profileSeeds: TrainingEffortSeed[] = []
  const thr = profile?.thresholdPaceMinPerKm
  if (
    thr != null &&
    thr > 2.5 &&
    thr < 8 &&
    profileThresholdPlausible(thr, easyPace)
  ) {
    const hasStrong = performanceSeeds.length > 0
    const agrees =
      medianSessionPace == null ||
      Math.abs(thr - medianSessionPace) / medianSessionPace <= 0.12
    if (!hasStrong || agrees) {
      profileSeeds.push({
        date: new Date().toISOString().slice(0, 10),
        title: 'Profile threshold pace',
        distanceKm: 60 / thr,
        durationMin: 60,
        paceMinPerKm: thr,
        kind: 'profile_pace',
        capacity: 'threshold',
        weight: hasStrong ? 0.35 : 0.55,
      })
    }
  }

  return [...sessionSeeds, ...profileSeeds]
}

function seedToVdot(seed: TrainingEffortSeed): number | null {
  return vdotFromEffort(seed.distanceKm, seed.durationMin)
}

/**
 * Blend top seeds into a current-fitness VDOT (training-based, not race-result based).
 */
export function estimateVdotFromTrainingSeeds(
  seeds: TrainingEffortSeed[],
): {
  vdot: number
  primary: TrainingEffortSeed
  supporting: TrainingEffortSeed[]
} | null {
  const rankedPools = [
    seeds.filter((s) => s.kind === 'quality_laps' || s.kind === 'best_effort'),
    seeds.filter((s) => s.kind !== 'profile_pace'),
    seeds,
  ]
  const pool = rankedPools.find((p) => p.length > 0) ?? seeds

  const scored = pool
    .map((s) => {
      let v = seedToVdot(s)
      if (v == null) return null
      if (s.kind === 'aerobic_floor') v = Math.round(v * 0.9 * 10) / 10
      return { seed: s, vdot: v, score: v * s.weight }
    })
    .filter((x): x is NonNullable<typeof x> => x != null)
    .sort((a, b) => b.score - a.score)

  if (scored.length === 0) return null

  const primary = scored[0]!
  const near = scored.filter(
    (s) => Math.abs(s.vdot - primary.vdot) / primary.vdot <= 0.08,
  )
  const top = near.slice(0, 3)
  const weightSum = top.reduce((s, x) => s + x.seed.weight, 0)
  const vdot =
    Math.round(
      (top.reduce((s, x) => s + x.vdot * x.seed.weight, 0) / weightSum) * 10,
    ) / 10

  return {
    vdot,
    primary: primary.seed,
    supporting: top.slice(1).map((t) => t.seed),
  }
}

/**
 * Weighted VDOT per capacity bucket, clamped near the global blended score.
 * Soft-fills missing speed/endurance so 5K vs marathon can still diverge a little.
 */
export function estimateCapacityVdots(
  seeds: TrainingEffortSeed[],
  globalVdot: number,
  opts?: { marathonReadinessPenaltyPct?: number },
): CapacityVdots {
  const out: CapacityVdots = {
    speed: null,
    threshold: null,
    endurance: null,
  }

  for (const key of Object.keys(out) as CapacityKey[]) {
    const pool = seeds.filter((s) => s.capacity === key)
    if (pool.length === 0) continue
    let num = 0
    let den = 0
    for (const s of pool) {
      let v = seedToVdot(s)
      if (v == null) continue
      if (s.kind === 'aerobic_floor') v = Math.round(v * 0.9 * 10) / 10
      num += v * s.weight
      den += s.weight
    }
    if (den <= 0) continue
    out[key] = clampCapacityVdot(num / den, globalVdot)
  }

  // No short speed work logged → slight 5K haircut vs threshold-heavy fitness.
  if (out.speed == null) {
    out.speed = clampCapacityVdot(globalVdot * 0.985, globalVdot)
  }

  // Thin long-run readiness → lower endurance VDOT (half/marathon pull down).
  if (out.endurance == null) {
    const pen = opts?.marathonReadinessPenaltyPct ?? 0
    out.endurance = clampCapacityVdot(
      globalVdot * (1 - Math.min(0.05, pen / 200)),
      globalVdot,
    )
  }

  return out
}

export function marathonReadinessPenaltyPct(args: {
  longestRunKm: number
  avgWeeklyKm: number
}): number {
  let pct = 0
  if (args.longestRunKm < 18) pct += 6
  else if (args.longestRunKm < 25) pct += 3.5
  else if (args.longestRunKm < 30) pct += 1.5

  if (args.avgWeeklyKm < 25) pct += 5
  else if (args.avgWeeklyKm < 40) pct += 2.5
  else if (args.avgWeeklyKm < 55) pct += 1

  return Math.min(12, pct)
}

const LABELS: Record<RaceDistanceKey, string> = {
  fiveK: '5K',
  tenK: '10K',
  half: 'Half marathon',
  marathon: 'Marathon',
}

export function buildTrainingRacePrediction(args: {
  sessions: CollectedSession[]
  weekCompletedKm: number[]
  profile?: {
    thresholdPaceMinPerKm?: number | null
    vo2PaceMinPerKm?: number | null
    easyPaceMinPerKm?: number | null
  }
  qualityEfforts?: QualityLapEffort[]
}): TrainingRacePrediction | null {
  const seeds = extractTrainingEffortSeeds(
    args.sessions,
    args.profile,
    args.qualityEfforts ?? [],
  )
  const estimated = estimateVdotFromTrainingSeeds(seeds)
  if (!estimated) return null

  const longestRunKm = Math.max(
    0,
    ...args.sessions
      .filter((s) => s.status === 'COMPLETED' && s.type === 'RUN')
      .map((s) => s.actualDistanceKm ?? 0),
  )
  const activeWeeks = args.weekCompletedKm.filter((km) => km > 0)
  const avgWeeklyKm =
    activeWeeks.length > 0
      ? activeWeeks.reduce((a, b) => a + b, 0) / activeWeeks.length
      : 0

  const marathonAdj = marathonReadinessPenaltyPct({
    longestRunKm,
    avgWeeklyKm,
  })

  const qualityCount = seeds.filter((s) => s.kind === 'quality_laps').length
  const sessionSeeds = seeds.filter(
    (s) => s.kind !== 'profile_pace' && s.kind !== 'aerobic_floor',
  )
  const primaryRecent = daysAgo(estimated.primary.date) <= 28

  let confidence: TrainingRacePrediction['confidence'] = 'low'
  let confidenceNote =
    'Sparse or mixed signals — times are directional until you log clearer hard efforts.'
  if (
    estimated.primary.kind === 'quality_laps' &&
    primaryRecent &&
    qualityCount >= 1
  ) {
    confidence = qualityCount >= 2 || sessionSeeds.length >= 2 ? 'high' : 'medium'
    confidenceNote =
      'Anchored on hard Strava laps vs your easy pace (warm-up/recovery stripped out).'
  } else if (
    estimated.primary.kind === 'best_effort' &&
    primaryRecent &&
    sessionSeeds.length >= 2
  ) {
    confidence = 'high'
    confidenceNote =
      'Anchored on recent continuous efforts clearly faster than easy pace.'
  } else if (sessionSeeds.length >= 1) {
    confidence = 'medium'
    confidenceNote =
      'Based on measured paces. Sessions with Strava laps give a cleaner hard-work signal.'
  } else if (estimated.primary.kind === 'aerobic_floor') {
    confidence = 'low'
    confidenceNote =
      'No clear hard efforts recently — using continuous aerobic pace with a conservative haircut.'
  } else if (estimated.primary.kind === 'profile_pace') {
    confidence = 'low'
    confidenceNote =
      'Using profile paces only — sync more completed hard runs for a trustworthy estimate.'
  }

  const blendedVdots = [
    estimated.vdot,
    ...estimated.supporting
      .map((s) => seedToVdot(s))
      .filter((v): v is number => v != null),
  ]
  const seedSpread = vdotSpreadPct(blendedVdots)
  const capacities = estimateCapacityVdots(seeds, estimated.vdot, {
    marathonReadinessPenaltyPct: marathonAdj,
  })
  const capSpread = capacitySpreadPct(capacities)

  const predictions: RacePredictionRow[] = []
  for (const key of Object.keys(RACE_DISTANCES_KM) as RaceDistanceKey[]) {
    const distanceKm = RACE_DISTANCES_KM[key]
    const distanceVdot = mixVdotForDistance(key, capacities, estimated.vdot)
    let minutes = predictTimeMinutesForDistance(distanceVdot, distanceKm)
    if (minutes == null) {
      minutes = riegelPredictMinutes(
        estimated.primary.durationMin,
        estimated.primary.distanceKm,
        distanceKm,
      )
    }
    if (minutes == null) continue
    if (key === 'marathon' && marathonAdj > 0) {
      minutes = Math.round(minutes * (1 + marathonAdj / 100) * 10) / 10
    }
    const band = predictionRangePct({
      confidence,
      distanceKey: key,
      seedVdotSpreadPct: Math.max(seedSpread, capSpread),
    })
    const { lowMinutes, highMinutes } = applyPredictionRange(minutes, band)
    predictions.push({
      key,
      label: LABELS[key],
      distanceKm,
      predictedMinutes: minutes,
      lowMinutes,
      highMinutes,
      paceMinPerKm: Math.round((minutes / distanceKm) * 100) / 100,
    })
  }

  if (predictions.length === 0) return null

  return {
    vdot: estimated.vdot,
    confidence,
    confidenceNote,
    primarySeed: estimated.primary,
    supportingSeeds: estimated.supporting,
    predictions,
    capacityVdots: capacities,
    marathonAdjustmentPct: marathonAdj,
    assumptions: [
      'Flat course, cool weather, fresh legs — not a guarantee.',
      'The bold time is the realistic prediction; the range is optimistic → conservative for race day.',
      'Built from measured performance (pace and hard laps), not workout titles or typed race results.',
      'When Strava laps exist, only segments clearly faster than easy pace count as quality work.',
      capSpread >= 0.5
        ? '5K leans on speed work, 10K on threshold, half/marathon on longer endurance — times diverge when those capacities disagree.'
        : 'Distances still sit close together until speed, threshold, and long efforts pull apart.',
      marathonAdj > 0
        ? `Marathon eased +${marathonAdj.toFixed(1)}% because recent long-run/volume readiness is still building.`
        : 'Long-run and weekly volume look sufficient for the marathon projection.',
    ],
  }
}
