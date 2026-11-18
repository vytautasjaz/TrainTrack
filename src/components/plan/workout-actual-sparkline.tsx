'use client'

import { useState } from 'react'
import { WorkoutType } from '@prisma/client'
import type { PlanWorkoutDetail } from '@/lib/plan-workout'
import { useUnits } from '@/components/units/units-context'
import { detectIntervalsForWorkout } from '@/lib/strava/detect-intervals'
import {
  formatSplitDistance,
  formatSplitElapsed,
  formatSplitPaceOrSpeed,
  lapsChartReady,
  parseLapsCache,
  type ActivitySplitRow,
} from '@/lib/strava/laps'
import { cn } from '@/lib/utils'

const MAX_BARS = 28

type SparkSeries = {
  rows: ActivitySplitRow[]
  /** Manual / multi laps from Strava — bar width follows covered distance. */
  kind: 'laps' | 'splits'
}

function pickSeries(workout: PlanWorkoutDetail): SparkSeries | null {
  const cache = parseLapsCache(workout.result?.stravaLapsCache)
  if (!cache || !lapsChartReady(cache)) return null

  // Prefer real Strava laps (manual lap button → usually 2+). A single
  // auto-lap for the whole activity is ignored in favour of 1 km splits.
  const kind: SparkSeries['kind'] =
    cache.laps.length >= 2 ? 'laps' : 'splits'
  const source = kind === 'laps' ? cache.laps : cache.splitsMetric
  if (source.length < 2) return null

  if (source.length <= MAX_BARS) return { rows: source, kind }

  // Evenly sample so long activities still fit the card.
  const rows: ActivitySplitRow[] = []
  const step = (source.length - 1) / (MAX_BARS - 1)
  for (let i = 0; i < MAX_BARS; i += 1) {
    rows.push(source[Math.round(i * step)]!)
  }
  return { rows, kind }
}

function coverage(
  rows: ActivitySplitRow[],
  pick: (r: ActivitySplitRow) => number | null | undefined,
): number {
  return rows.filter((r) => {
    const v = pick(r)
    return v != null && v > 0
  }).length
}

/**
 * Height signal = pace/speed contrast (Strava-like). Prefer watts on bike
 * when the meter wrote them — never HR (flattens work vs recovery).
 */
function effortValues(rows: ActivitySplitRow[], sport: WorkoutType): number[] {
  const need = Math.ceil(rows.length * 0.55)
  const wattsCount = coverage(rows, (r) => r.avgWatts)
  if (sport === WorkoutType.BIKE && wattsCount >= need) {
    return rows.map((r) => r.avgWatts ?? 0)
  }
  return rows.map((r) => r.avgSpeedMps)
}

function median(values: number[]): number {
  const sorted = values.filter((v) => v > 0).sort((a, b) => a - b)
  if (sorted.length === 0) return 0
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0
    ? (sorted[mid - 1]! + sorted[mid]!) / 2
    : sorted[mid]!
}

/**
 * Only highlight when we confidently found intervals AND work is clearly
 * faster than the rest. Otherwise keep a single colour (no fake W/R split).
 */
function intervalHighlightIndexes(
  workout: PlanWorkoutDetail,
  rows: ActivitySplitRow[],
  unitPrefs: {
    unitSystem: 'METRIC' | 'IMPERIAL'
    swimDistanceUnit: 'METERS' | 'YARDS'
  },
): Set<number> | null {
  const detected = detectIntervalsForWorkout({
    stravaLapsCache: workout.result?.stravaLapsCache,
    structure: workout.structure ?? null,
    sport: workout.type,
    unitPrefs,
  })
  if (!detected || detected.completedReps < 2) return null
  // Splits-only guesses are too noisy for colour — require real laps,
  // or medium+ confidence with a planned target.
  if (detected.source === 'splits' && detected.confidence === 'low') {
    return null
  }
  if (detected.confidence === 'low' && detected.plannedReps == null) {
    return null
  }

  const workIndexes = new Set(detected.reps.map((r) => r.sourceIndex))
  if (workIndexes.size < 2) return null

  const workSpeeds = rows
    .filter((r) => workIndexes.has(r.index))
    .map((r) => r.avgSpeedMps)
  const otherSpeeds = rows
    .filter((r) => !workIndexes.has(r.index))
    .map((r) => r.avgSpeedMps)

  // No surrounding laps to compare — still OK to highlight work set.
  if (otherSpeeds.length === 0) return workIndexes

  const workMed = median(workSpeeds)
  const otherMed = median(otherSpeeds)
  if (workMed <= 0 || otherMed <= 0) return null
  // Need a clear effort gap (~12%+ faster than non-work laps).
  if (workMed < otherMed * 1.12) return null

  return workIndexes
}

export function workoutHasActualSparkline(workout: PlanWorkoutDetail): boolean {
  return pickSeries(workout) != null
}

const SPARK_HEIGHT = {
  sm: 'h-3',
  /** Match structure chart `md` when used as fallback. */
  md: 'h-9',
  /** Session report — taller so work vs recovery reads clearly. */
  lg: 'h-[4.75rem]',
} as const

function barTooltip(
  row: ActivitySplitRow,
  sport: WorkoutType,
  kind: SparkSeries['kind'],
  unitPrefs: {
    unitSystem: 'METRIC' | 'IMPERIAL'
    swimDistanceUnit: 'METERS' | 'YARDS'
  },
  usedPower: boolean,
  role: 'Work' | 'Recovery' | null,
): string {
  const label = kind === 'laps' ? `Lap ${row.index}` : `Split ${row.index}`
  const pace = formatSplitPaceOrSpeed(sport, row.avgSpeedMps, unitPrefs)
  const time = formatSplitElapsed(row.elapsedSec)
  const dist = formatSplitDistance(row.distanceM, sport, unitPrefs)
  const parts = [
    role ? `${label} · ${role}` : label,
    pace.value !== '—' ? `${pace.value} ${pace.unit}` : null,
    time,
    dist,
  ]
  if (usedPower && row.avgWatts != null && row.avgWatts > 0) {
    parts.push(`${Math.round(row.avgWatts)} W`)
  }
  if (row.avgHr != null && row.avgHr > 0) {
    parts.push(`${Math.round(row.avgHr)} bpm`)
  }
  return parts.filter(Boolean).join(' · ')
}

/** Compact actual effort bars from Strava laps (preferred) or km splits. */
export function WorkoutActualSparkline({
  workout,
  className,
  size = 'sm',
}: {
  workout: PlanWorkoutDetail
  className?: string
  size?: keyof typeof SPARK_HEIGHT
}) {
  const { unitSystem, swimDistanceUnit } = useUnits()
  const unitPrefs = { unitSystem, swimDistanceUnit }
  const [hoverIndex, setHoverIndex] = useState<number | null>(null)
  const series = pickSeries(workout)
  if (!series) return null

  const { rows, kind } = series
  const values = effortValues(rows, workout.type)
  const max = Math.max(...values, 0.01)
  const positive = values.filter((v) => v > 0)
  const min = positive.length > 0 ? Math.min(...positive) : max
  // Low floor → recoveries stay short; work bars stretch (Strava-like contrast).
  const floor = Math.max(min * 0.25, 0)
  const span = Math.max(max - floor, 0.01)
  const workIndexes = intervalHighlightIndexes(workout, rows, unitPrefs)
  const highlightIntervals = workIndexes != null
  const widthByDistance = kind === 'laps'
  const usedPower =
    workout.type === WorkoutType.BIKE &&
    coverage(rows, (r) => r.avgWatts) >= Math.ceil(rows.length * 0.55)
  const detail = size === 'lg' || size === 'md'
  const gapClass = detail ? 'gap-[2px]' : 'gap-px'
  const hovered = hoverIndex != null ? rows[hoverIndex] : null
  const hoverRole =
    highlightIntervals && hovered
      ? workIndexes!.has(hovered.index)
        ? 'Work'
        : 'Recovery'
      : null
  const hoverTip = hovered
    ? barTooltip(
        hovered,
        workout.type,
        kind,
        unitPrefs,
        usedPower,
        hoverRole,
      )
    : null

  return (
    <div
      className={cn('relative', className)}
      onMouseLeave={() => setHoverIndex(null)}
    >
      {hoverTip ? (
        <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 -translate-x-1/2 whitespace-nowrap rounded-[6px] bg-[var(--tt-ink,#111)] px-2 py-1 text-[11px] font-semibold tabular-nums text-white shadow-sm">
          {hoverTip}
        </div>
      ) : null}
      <div
        className={cn(
          'flex w-full items-end',
          gapClass,
          SPARK_HEIGHT[size],
        )}
        role="img"
        aria-label={
          usedPower
            ? kind === 'laps'
              ? 'Actual power by Strava lap'
              : 'Actual power by kilometre split'
            : kind === 'laps'
              ? 'Actual pace by Strava lap'
              : 'Actual pace by kilometre split'
        }
      >
        {rows.map((row, i) => {
          const v = values[i] ?? 0
          // Recoveries can be very short; work bars use most of the height.
          const pct = Math.max(
            detail ? 6 : 10,
            Math.round(((v - floor) / span) * 94),
          )
          const flexGrow = widthByDistance ? Math.max(row.distanceM, 1) : 1
          const isInterval =
            highlightIntervals && workIndexes!.has(row.index)
          const role: 'Work' | 'Recovery' | null = highlightIntervals
            ? isInterval
              ? 'Work'
              : 'Recovery'
            : null
          const tip = barTooltip(
            row,
            workout.type,
            kind,
            unitPrefs,
            usedPower,
            role,
          )
          const active = hoverIndex === i
          return (
            <button
              key={`${row.index}-${row.elapsedSec}-${i}`}
              type="button"
              title={tip}
              aria-label={tip}
              className={cn(
                'min-w-[3px] appearance-none rounded-t-[2px] border-0 p-0 transition-opacity',
                highlightIntervals
                  ? isInterval
                    ? 'bg-[var(--tt-sparkline,var(--tt-good,#16a34a))] opacity-85'
                    : 'bg-[var(--tt-ink-faint,#9aa0a8)] opacity-40'
                  : 'bg-[var(--tt-sparkline,var(--tt-good,#16a34a))] opacity-55',
                active && 'opacity-100',
              )}
              style={{ height: `${pct}%`, flexGrow }}
              onMouseEnter={() => setHoverIndex(i)}
              onFocus={() => setHoverIndex(i)}
              onBlur={() => setHoverIndex(null)}
            />
          )
        })}
      </div>
    </div>
  )
}
