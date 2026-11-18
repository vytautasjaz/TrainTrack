import { WorkoutType } from '@prisma/client'
import { formatElapsedClock } from '@/lib/race-legs'
import type { WorkoutBlock, WorkoutStructure, Segment } from '@/lib/workout-builder/types'
import {
  formatSplitPaceOrSpeed,
  parseLapsCache,
  type ActivityLapsCache,
  type ActivitySplitRow,
} from '@/lib/strava/laps'
import type { SplitUnitPrefs } from '@/lib/units'

export type PlannedIntervalTarget = {
  reps: number
  /** Planned work distance per rep (meters), when distance-based. */
  workDistanceM: number | null
  /** Planned work duration per rep (seconds), when time-based. */
  workDurationSec: number | null
  label: string
}

export type DetectedIntervalRep = {
  /** 1-based display order among work reps. */
  index: number
  /** Original Strava lap / split index (matches ActivitySplitRow.index). */
  sourceIndex: number
  distanceM: number
  elapsedSec: number
  avgSpeedMps: number
  avgHr: number | null
  timeLabel: string
  paceValue: string
  paceUnit: string
}

export type DetectedIntervals = {
  source: 'laps' | 'splits'
  confidence: 'high' | 'medium' | 'low'
  plannedReps: number | null
  completedReps: number
  reps: DetectedIntervalRep[]
  /** e.g. "5/5" or "4 intervals" */
  title: string
  /** e.g. "3:52 · 3:48 · 3:55" */
  timesLine: string
  /** e.g. "3:52 /km avg" */
  paceLine: string | null
}

function segmentMeters(segment: Segment | undefined): number | null {
  if (!segment || segment.mode !== 'distance') return null
  if (segment.unit === 'km') return segment.value * 1000
  if (segment.unit === 'm') return segment.value
  return null
}

function segmentSeconds(segment: Segment | undefined): number | null {
  if (!segment || segment.mode !== 'time') return null
  if (segment.unit === 'min') return segment.value * 60
  if (segment.unit === 'sec') return segment.value
  return null
}

function formatWorkLabel(block: WorkoutBlock): string {
  const reps = block.repetitions ?? 1
  const work = block.work
  if (!work) return `${reps}x`
  if (work.mode === 'distance') {
    if (work.unit === 'km') {
      const v = work.value
      return `${reps}×${Number.isInteger(v) ? v : v.toFixed(1)} km`
    }
    return `${reps}×${Math.round(work.value)} m`
  }
  if (work.unit === 'min') return `${reps}×${work.value} min`
  return `${reps}×${Math.round(work.value)}s`
}

/** First INTERVAL / REPETITION block in main set (then anywhere). */
export function plannedIntervalTarget(
  structure: WorkoutStructure | null | undefined,
): PlannedIntervalTarget | null {
  if (!structure) return null
  const blocks = [
    ...structure.mainSet,
    ...structure.warmup,
    ...structure.cooldown,
  ]
  const block = blocks.find(
    (b) =>
      (b.type === 'INTERVAL' || b.type === 'REPETITION') &&
      (b.repetitions ?? 0) >= 2 &&
      b.work,
  )
  if (!block?.work) return null
  return {
    reps: Math.max(1, block.repetitions ?? 1),
    workDistanceM: segmentMeters(block.work),
    workDurationSec: segmentSeconds(block.work),
    label: formatWorkLabel(block),
  }
}

function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0
    ? (sorted[mid - 1]! + sorted[mid]!) / 2
    : sorted[mid]!
}

function withinPct(value: number, target: number, pct: number): boolean {
  if (target <= 0) return false
  return Math.abs(value - target) / target <= pct
}

function scoreLap(
  lap: ActivitySplitRow,
  planned: PlannedIntervalTarget | null,
  speedMedian: number,
): number {
  let score = 0

  if (planned?.workDistanceM) {
    const err = Math.abs(lap.distanceM - planned.workDistanceM) / planned.workDistanceM
    if (err <= 0.12) score += 1.2
    else if (err <= 0.22) score += 0.7
    else if (err <= 0.35) score += 0.25
    else score -= 0.4
  }

  if (planned?.workDurationSec) {
    const err =
      Math.abs(lap.elapsedSec - planned.workDurationSec) / planned.workDurationSec
    if (err <= 0.15) score += 1
    else if (err <= 0.3) score += 0.5
    else if (err <= 0.45) score += 0.15
  }

  if (speedMedian > 0) {
    const rel = lap.avgSpeedMps / speedMedian
    if (rel >= 1.12) score += 0.9
    else if (rel >= 1.05) score += 0.5
    else if (rel >= 0.98) score += 0.1
    else score -= 0.35
  }

  return score
}

function toRep(
  lap: ActivitySplitRow,
  index: number,
  sport: WorkoutType,
  prefs: SplitUnitPrefs,
): DetectedIntervalRep {
  const pace = formatSplitPaceOrSpeed(sport, lap.avgSpeedMps, prefs)
  return {
    index,
    sourceIndex: lap.index,
    distanceM: lap.distanceM,
    elapsedSec: lap.elapsedSec,
    avgSpeedMps: lap.avgSpeedMps,
    avgHr: lap.avgHr,
    timeLabel: formatElapsedClock(lap.elapsedSec),
    paceValue: pace.value,
    paceUnit: pace.unit,
  }
}

function buildResult(
  selected: ActivitySplitRow[],
  source: 'laps' | 'splits',
  planned: PlannedIntervalTarget | null,
  sport: WorkoutType,
  prefs: SplitUnitPrefs,
  confidence: DetectedIntervals['confidence'],
): DetectedIntervals | null {
  if (selected.length === 0) return null

  const ordered = [...selected].sort((a, b) => a.index - b.index)
  const reps = ordered.map((lap, i) => toRep(lap, i + 1, sport, prefs))
  const plannedReps = planned?.reps ?? null
  const completedReps = reps.length

  const title =
    plannedReps != null
      ? `${completedReps}/${plannedReps} intervals`
      : `${completedReps} interval${completedReps === 1 ? '' : 's'}`

  const timesLine = reps.map((r) => r.timeLabel).join(' · ')

  const avgSpeed =
    reps.reduce((sum, r) => sum + r.avgSpeedMps, 0) / Math.max(reps.length, 1)
  const avgPace = formatSplitPaceOrSpeed(sport, avgSpeed, prefs)
  const paceLine =
    avgPace.value !== '—'
      ? `${avgPace.value} ${avgPace.unit} avg`
      : null

  return {
    source,
    confidence,
    plannedReps,
    completedReps,
    reps,
    title,
    timesLine,
    paceLine,
  }
}

/**
 * Pick work intervals from Strava laps (preferred) or km splits when
 * the prescription is ~1 km reps.
 */
export function detectIntervalsFromLaps(args: {
  cache: ActivityLapsCache | null | undefined
  structure?: WorkoutStructure | null
  sport: WorkoutType
  unitPrefs?: SplitUnitPrefs
}): DetectedIntervals | null {
  const cache = args.cache
  if (!cache) return null

  const planned = plannedIntervalTarget(args.structure)
  const prefs = args.unitPrefs ?? {}
  const sport = args.sport

  const useLaps = cache.hasLaps && cache.laps.length >= 2
  const rows = useLaps ? cache.laps : cache.splitsMetric
  const source: 'laps' | 'splits' = useLaps ? 'laps' : 'splits'

  if (rows.length < 2) return null

  // Splits only help when work is roughly a kilometre (or we have no plan but many fast km).
  if (source === 'splits') {
    const targetM = planned?.workDistanceM
    if (targetM != null && (targetM < 750 || targetM > 1300)) {
      return null
    }
  }

  const speeds = rows.map((r) => r.avgSpeedMps).filter((v) => v > 0)
  const speedMed = median(speeds)

  const scored = rows.map((lap) => ({
    lap,
    score: scoreLap(lap, planned, speedMed),
  }))

  let selected: ActivitySplitRow[] = []
  let confidence: DetectedIntervals['confidence'] = 'low'

  if (planned) {
    const distanceMatched = planned.workDistanceM
      ? scored.filter((s) =>
          withinPct(s.lap.distanceM, planned.workDistanceM!, 0.28),
        )
      : []
    const timeMatched =
      planned.workDurationSec && distanceMatched.length === 0
        ? scored.filter((s) =>
            withinPct(s.lap.elapsedSec, planned.workDurationSec!, 0.35),
          )
        : []

    const pool =
      distanceMatched.length > 0
        ? distanceMatched
        : timeMatched.length > 0
          ? timeMatched
          : scored.filter((s) => s.score >= 0.55)

    const ranked = [...pool].sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      return b.lap.avgSpeedMps - a.lap.avgSpeedMps
    })

    selected = ranked.slice(0, planned.reps).map((s) => s.lap)

    // Prefer chronological work reps that matched distance closely.
    if (distanceMatched.length >= Math.min(2, planned.reps)) {
      selected = [...distanceMatched]
        .sort((a, b) => b.score - a.score || b.lap.avgSpeedMps - a.lap.avgSpeedMps)
        .slice(0, planned.reps)
        .map((s) => s.lap)
      confidence =
        distanceMatched.length >= planned.reps && source === 'laps'
          ? 'high'
          : source === 'laps'
            ? 'medium'
            : 'low'
    } else if (selected.length >= 2 && source === 'laps') {
      confidence = 'medium'
    } else if (selected.length >= 2) {
      confidence = 'low'
    }
  } else if (source === 'laps') {
    // No plan: hard laps = clearly faster than median; drop long bookends.
    const hard = scored
      .filter((s) => s.lap.avgSpeedMps >= speedMed * 1.08)
      .map((s) => s.lap)

    if (hard.length >= 2) {
      const distMed = median(hard.map((h) => h.distanceM))
      selected = hard.filter((h) => {
        // Drop WU/CD-sized outliers when the hard set is clustered.
        if (distMed > 0 && h.distanceM > distMed * 2.2) return false
        if (distMed > 0 && h.distanceM < distMed * 0.35) return false
        return true
      })
      confidence = selected.length >= 3 ? 'medium' : 'low'
    }
  }

  // Need at least 2 work reps to call it an interval set.
  if (selected.length < 2) return null

  // Reject if selected are not meaningfully faster / matched (noise).
  const avgSelected =
    selected.reduce((s, r) => s + r.avgSpeedMps, 0) / selected.length
  if (speedMed > 0 && avgSelected < speedMed * 0.95 && !planned?.workDistanceM) {
    return null
  }

  return buildResult(selected, source, planned, sport, prefs, confidence)
}

/** Convenience for workout DTOs that stash laps on `result.stravaLapsCache`. */
export function detectIntervalsForWorkout(args: {
  stravaLapsCache: unknown
  structure?: WorkoutStructure | null
  sport: WorkoutType
  unitPrefs?: SplitUnitPrefs
}): DetectedIntervals | null {
  return detectIntervalsFromLaps({
    cache: parseLapsCache(args.stravaLapsCache),
    structure: args.structure,
    sport: args.sport,
    unitPrefs: args.unitPrefs,
  })
}
