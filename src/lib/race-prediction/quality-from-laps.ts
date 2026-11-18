import {
  parseLapsCache,
  type ActivitySplitRow,
} from '@/lib/strava/laps'

export type QualityLapEffort = {
  date: string
  title: string
  distanceKm: number
  durationMin: number
  paceMinPerKm: number
  /** threshold = sustained hard; speed = short VO₂-style reps. */
  block: 'threshold' | 'speed'
}

function lapPaceMinPerKm(lap: ActivitySplitRow): number | null {
  if (lap.distanceM < 200 || lap.elapsedSec < 40) return null
  return lap.elapsedSec / 60 / (lap.distanceM / 1000)
}

function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]!
}

/**
 * True when hard laps look like structured reps (similar length, recoveries between).
 * Performance-only — no workout title involved.
 */
function looksStructured(
  orderedLaps: ActivitySplitRow[],
  hardIndexes: Set<number>,
  hard: { distanceM: number; pace: number }[],
): boolean {
  if (hard.length < 3) return false
  const dists = hard.map((h) => h.distanceM)
  const med = median(dists)
  if (med < 250) return false
  const similar = dists.filter((d) => Math.abs(d - med) / med <= 0.28).length
  // Need a real set of reps — 2–3 random surges on a long run don't count.
  if (similar < 4) return false

  // Hard → easier → hard again (≥2 recoveries) = interval structure.
  let recoveryCycles = 0
  let state: 'none' | 'hard' | 'easy_after_hard' = 'none'
  for (const lap of orderedLaps) {
    const isHard = hardIndexes.has(lap.index)
    if (isHard) {
      if (state === 'easy_after_hard') recoveryCycles += 1
      state = 'hard'
    } else if (state === 'hard') {
      state = 'easy_after_hard'
    }
  }
  return recoveryCycles >= 2 && similar >= 4
}

/**
 * Pull hard work from Strava laps by pace vs easy — titles are ignored.
 * Rejects casual surges inside easy/long volume.
 */
export function qualityWorkFromLaps(
  rawCache: unknown,
  easyPaceMinPerKm: number,
): Omit<QualityLapEffort, 'date' | 'title'> | null {
  const cache = parseLapsCache(rawCache)
  if (!cache?.hasLaps || cache.laps.length < 4) return null

  const easy = easyPaceMinPerKm > 3 && easyPaceMinPerKm < 9 ? easyPaceMinPerKm : 5.5
  // Clear quality vs easy (~12%+ faster).
  const hardCut = easy * 0.88

  const hard: {
    index: number
    distanceM: number
    elapsedSec: number
    pace: number
  }[] = []
  let totalDistanceM = 0
  for (const lap of cache.laps) {
    totalDistanceM += lap.distanceM
    const pace = lapPaceMinPerKm(lap)
    if (pace == null) continue
    if (lap.distanceM > 2500) continue
    if (pace > hardCut || pace > 7) continue
    hard.push({
      index: lap.index,
      distanceM: lap.distanceM,
      elapsedSec: lap.elapsedSec,
      pace,
    })
  }

  if (hard.length < 3) return null

  const distanceM = hard.reduce((s, h) => s + h.distanceM, 0)
  const elapsedSec = hard.reduce((s, h) => s + h.elapsedSec, 0)
  if (distanceM < 3000 || elapsedSec < 10 * 60) return null

  const hardShare = totalDistanceM > 0 ? distanceM / totalDistanceM : 0
  const hardIndexes = new Set(hard.map((h) => h.index))
  const structured =
    looksStructured(cache.laps, hardIndexes, hard) && distanceM >= 4000

  // Sustained tempo / continuous quality: large hard share, not hillside spikes.
  const sustained =
    hard.length >= 5 && hardShare >= 0.35 && distanceM >= 5000

  if (!structured && !sustained) return null

  const distanceKm = distanceM / 1000
  const durationMin = elapsedSec / 60
  const paceMinPerKm = durationMin / distanceKm
  const medianRepPace = median(hard.map((h) => h.pace))
  const avgRepDist = distanceM / hard.length

  const block: 'threshold' | 'speed' =
    avgRepDist < 600 || (avgRepDist < 800 && medianRepPace <= easy * 0.76)
      ? 'speed'
      : 'threshold'

  return { distanceKm, durationMin, paceMinPerKm, block }
}

/**
 * Speed blocks shouldn't be treated as a continuous race of interval distance.
 * Map average work pace to a slightly conservative 5K equivalent.
 */
export function speedBlockToFiveKSeed(effort: {
  paceMinPerKm: number
}): { distanceKm: number; durationMin: number } {
  const fiveKPace = effort.paceMinPerKm * 1.06
  return { distanceKm: 5, durationMin: fiveKPace * 5 }
}

/**
 * Threshold reps include recoveries — don't treat summed work as a short race
 * (that overstates VDOT). Map work pace to a conservative 10K at ~T + 2.5%.
 */
export function thresholdBlockToTenKSeed(effort: {
  paceMinPerKm: number
}): { distanceKm: number; durationMin: number } {
  const tenKPace = effort.paceMinPerKm * 1.025
  return { distanceKm: 10, durationMin: tenKPace * 10 }
}
