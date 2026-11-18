/**
 * Jack Daniels / Jimmy Gilbert VDOT (Oxygen Power).
 * v = speed in meters/minute, t = duration in minutes.
 */

export function oxygenCostMlPerKgMin(speedMPerMin: number): number {
  return -4.6 + 0.182258 * speedMPerMin + 0.000104 * speedMPerMin ** 2
}

export function percentVo2Max(durationMin: number): number {
  return (
    0.8 +
    0.1894393 * Math.exp(-0.012778 * durationMin) +
    0.2989558 * Math.exp(-0.1932605 * durationMin)
  )
}

/** VDOT from a known race/effort (distance km + time minutes). */
export function vdotFromEffort(
  distanceKm: number,
  durationMin: number,
): number | null {
  if (
    !Number.isFinite(distanceKm) ||
    !Number.isFinite(durationMin) ||
    distanceKm <= 0 ||
    durationMin <= 0
  ) {
    return null
  }
  const speed = (distanceKm * 1000) / durationMin
  const cost = oxygenCostMlPerKgMin(speed)
  const pct = percentVo2Max(durationMin)
  if (pct <= 0 || cost <= 0) return null
  return Math.round((cost / pct) * 10) / 10
}

/** Pace min/km implied by VDOT at a given duration (binary search). */
export function predictTimeMinutesForDistance(
  vdot: number,
  distanceKm: number,
): number | null {
  if (
    !Number.isFinite(vdot) ||
    !Number.isFinite(distanceKm) ||
    vdot < 20 ||
    vdot > 90 ||
    distanceKm <= 0
  ) {
    return null
  }

  // Bounds: ~2:00/km elite → ~10:00/km beginner for long races.
  let lo = distanceKm * 2.0
  let hi = distanceKm * 12
  for (let i = 0; i < 48; i++) {
    const mid = (lo + hi) / 2
    const estimated = vdotFromEffort(distanceKm, mid)
    if (estimated == null) return null
    if (estimated > vdot) lo = mid
    else hi = mid
  }
  return Math.round(((lo + hi) / 2) * 10) / 10
}

export const RACE_DISTANCES_KM = {
  fiveK: 5,
  tenK: 10,
  half: 21.0975,
  marathon: 42.195,
} as const

export type RaceDistanceKey = keyof typeof RACE_DISTANCES_KM

/**
 * Speed (m/min) that costs `fraction` of VDOT oxygen demand.
 * Solves: -4.6 + 0.182258 v + 0.000104 v² = vdot × fraction
 */
export function speedMPerMinAtVo2Fraction(
  vdot: number,
  fraction: number,
): number | null {
  if (
    !Number.isFinite(vdot) ||
    !Number.isFinite(fraction) ||
    vdot < 20 ||
    vdot > 90 ||
    fraction <= 0 ||
    fraction > 1.2
  ) {
    return null
  }
  const target = vdot * fraction
  const a = 0.000104
  const b = 0.182258
  const c = -4.6 - target
  const disc = b * b - 4 * a * c
  if (disc < 0) return null
  const v = (-b + Math.sqrt(disc)) / (2 * a)
  return v > 0 ? v : null
}

/** Pace min/km at a Daniels %VO₂ intensity. */
export function paceMinPerKmAtVo2Fraction(
  vdot: number,
  fraction: number,
): number | null {
  const speed = speedMPerMinAtVo2Fraction(vdot, fraction)
  if (speed == null || speed <= 0) return null
  return Math.round((1000 / speed) * 100) / 100
}
