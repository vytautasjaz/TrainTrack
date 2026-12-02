import type { RaceDistanceKey } from './vdot'

export type CapacityKey = 'speed' | 'threshold' | 'endurance'

export type CapacityVdots = Record<CapacityKey, number | null>

/** How much each capacity feeds each race distance. */
export const DISTANCE_CAPACITY_WEIGHTS: Record<
  RaceDistanceKey,
  Record<CapacityKey, number>
> = {
  fiveK: { speed: 0.55, threshold: 0.35, endurance: 0.1 },
  tenK: { speed: 0.25, threshold: 0.55, endurance: 0.2 },
  half: { speed: 0.1, threshold: 0.4, endurance: 0.5 },
  marathon: { speed: 0.05, threshold: 0.25, endurance: 0.7 },
}

/** Keep distance VDOTs near the blended score so one outlier session can't dominate. */
export const CAPACITY_VDOT_CLAMP_PCT = 0.06

/**
 * Blend capacity VDOTs for one race distance.
 * Missing capacities use `fallbackVdot` (global blend) so weights stay meaningful.
 */
export function mixVdotForDistance(
  distanceKey: RaceDistanceKey,
  capacities: CapacityVdots,
  fallbackVdot: number,
): number {
  const weights = DISTANCE_CAPACITY_WEIGHTS[distanceKey]
  let num = 0
  let den = 0
  for (const key of Object.keys(weights) as CapacityKey[]) {
    const w = weights[key]
    if (w <= 0) continue
    const raw = capacities[key]
    const v =
      raw != null && Number.isFinite(raw) ? raw : fallbackVdot
    num += v * w
    den += w
  }
  if (den <= 0) return fallbackVdot
  return Math.round((num / den) * 10) / 10
}

/** Clamp a capacity VDOT toward the global blended score. */
export function clampCapacityVdot(
  capacityVdot: number,
  globalVdot: number,
  pct = CAPACITY_VDOT_CLAMP_PCT,
): number {
  const lo = globalVdot * (1 - pct)
  const hi = globalVdot * (1 + pct)
  return Math.round(Math.min(hi, Math.max(lo, capacityVdot)) * 10) / 10
}

/**
 * Relative spread of available capacity VDOTs (0–~12).
 * Used to widen optimistic/pessimistic bands when speed vs endurance disagree.
 */
export function capacitySpreadPct(capacities: CapacityVdots): number {
  const vals = (Object.values(capacities) as (number | null)[]).filter(
    (v): v is number => v != null && Number.isFinite(v),
  )
  if (vals.length < 2) return 0
  const min = Math.min(...vals)
  const max = Math.max(...vals)
  const mid = (min + max) / 2
  if (mid <= 0) return 0
  return ((max - min) / mid) * 100
}
