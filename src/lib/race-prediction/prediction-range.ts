import type { RaceDistanceKey } from './vdot'

export type PredictionConfidence = 'high' | 'medium' | 'low'

/**
 * Asymmetric time band around the realistic prediction.
 * lowPct → faster (optimistic) bound; highPct → slower (conservative) bound.
 * Longer races and lower confidence widen the band; seed disagreement adds width.
 */
export function predictionRangePct(args: {
  confidence: PredictionConfidence
  distanceKey: RaceDistanceKey
  /** Relative VDOT spread across blended seeds, 0–~20. */
  seedVdotSpreadPct?: number
}): { lowPct: number; highPct: number } {
  const base =
    args.confidence === 'high'
      ? 0.022
      : args.confidence === 'medium'
        ? 0.038
        : 0.06

  const distance =
    args.distanceKey === 'marathon'
      ? 0.028
      : args.distanceKey === 'half'
        ? 0.016
        : args.distanceKey === 'tenK'
          ? 0.008
          : 0.005

  const spread = Math.min(0.035, Math.max(0, args.seedVdotSpreadPct ?? 0) * 0.004)

  return {
    // Optimistic side is a bit tighter — perfect day is rarer than a soft day.
    lowPct: Math.round((base + distance * 0.45 + spread * 0.5) * 1000) / 1000,
    highPct: Math.round((base + distance + spread) * 1000) / 1000,
  }
}

export function applyPredictionRange(
  realisticMinutes: number,
  pct: { lowPct: number; highPct: number },
): { lowMinutes: number; highMinutes: number } {
  const lowMinutes =
    Math.round(realisticMinutes * (1 - pct.lowPct) * 10) / 10
  const highMinutes =
    Math.round(realisticMinutes * (1 + pct.highPct) * 10) / 10
  return { lowMinutes, highMinutes }
}

/** (max − min) / mid × 100 for a set of VDOT samples. */
export function vdotSpreadPct(vdots: number[]): number {
  if (vdots.length < 2) return 0
  const min = Math.min(...vdots)
  const max = Math.max(...vdots)
  const mid = (min + max) / 2
  if (mid <= 0) return 0
  return ((max - min) / mid) * 100
}
