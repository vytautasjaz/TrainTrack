import {
  paceMinPerKmAtVo2Fraction,
  predictTimeMinutesForDistance,
  RACE_DISTANCES_KM,
  type RaceDistanceKey,
} from './vdot'

/**
 * Jack Daniels training intensities (% of VDOT oxygen demand).
 * Easy is a band; others are single working paces from Oxygen Power tables.
 */
export const DANIELS_INTENSITY = {
  easyLow: 0.62,
  easyHigh: 0.7,
  threshold: 0.88,
  interval: 0.98,
  repetition: 1.05,
} as const

export type VdotTrainingPaces = {
  vdot: number
  /** Easy / recovery continuous pace band (min/km). */
  easyMinPerKm: { low: number; high: number }
  /** Marathon race pace for this VDOT (min/km). */
  marathonMinPerKm: number
  /** Threshold / tempo / T-pace (min/km). */
  thresholdMinPerKm: number
  /** Interval / I-pace — ~3K–5K effort (min/km). */
  intervalMinPerKm: number
  /** Repetition / R-pace — short fast reps (min/km). */
  repetitionMinPerKm: number
}

export type VdotRaceEquivalent = {
  key: RaceDistanceKey
  label: string
  distanceKm: number
  predictedMinutes: number
}

const RACE_LABELS: Record<RaceDistanceKey, string> = {
  fiveK: '5K',
  tenK: '10K',
  half: 'Half marathon',
  marathon: 'Marathon',
}

/** Daniels training paces for a VDOT. */
export function trainingPacesFromVdot(vdot: number): VdotTrainingPaces | null {
  const easyHigh = paceMinPerKmAtVo2Fraction(vdot, DANIELS_INTENSITY.easyLow)
  const easyLow = paceMinPerKmAtVo2Fraction(vdot, DANIELS_INTENSITY.easyHigh)
  const threshold = paceMinPerKmAtVo2Fraction(
    vdot,
    DANIELS_INTENSITY.threshold,
  )
  const interval = paceMinPerKmAtVo2Fraction(vdot, DANIELS_INTENSITY.interval)
  const repetition = paceMinPerKmAtVo2Fraction(
    vdot,
    DANIELS_INTENSITY.repetition,
  )
  const maraMin = predictTimeMinutesForDistance(
    vdot,
    RACE_DISTANCES_KM.marathon,
  )
  if (
    easyLow == null ||
    easyHigh == null ||
    threshold == null ||
    interval == null ||
    repetition == null ||
    maraMin == null
  ) {
    return null
  }

  return {
    vdot: Math.round(vdot * 10) / 10,
    // Higher %VO₂ → faster → lower min/km; swap so low < high numerically.
    easyMinPerKm: {
      low: Math.min(easyLow, easyHigh),
      high: Math.max(easyLow, easyHigh),
    },
    marathonMinPerKm:
      Math.round((maraMin / RACE_DISTANCES_KM.marathon) * 100) / 100,
    thresholdMinPerKm: threshold,
    intervalMinPerKm: interval,
    repetitionMinPerKm: repetition,
  }
}

/** Equivalent race performances for this VDOT (Daniels race table). */
export function raceEquivalentsFromVdot(
  vdot: number,
): VdotRaceEquivalent[] | null {
  if (!Number.isFinite(vdot) || vdot < 20 || vdot > 90) return null
  const out: VdotRaceEquivalent[] = []
  for (const key of Object.keys(RACE_DISTANCES_KM) as RaceDistanceKey[]) {
    const distanceKm = RACE_DISTANCES_KM[key]
    const predictedMinutes = predictTimeMinutesForDistance(vdot, distanceKm)
    if (predictedMinutes == null) return null
    out.push({
      key,
      label: RACE_LABELS[key],
      distanceKm,
      predictedMinutes,
    })
  }
  return out
}
