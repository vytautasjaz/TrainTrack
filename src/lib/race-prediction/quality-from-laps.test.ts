import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { LAPS_CACHE_VERSION, type ActivitySplitRow } from '@/lib/strava/laps'
import {
  qualityWorkFromLaps,
  speedBlockToFiveKSeed,
} from './quality-from-laps'

function lap(
  index: number,
  distanceM: number,
  elapsedSec: number,
): ActivitySplitRow {
  return {
    index,
    label: String(index),
    distanceM,
    elapsedSec,
    avgSpeedMps: distanceM / elapsedSec,
    avgHr: null,
    avgWatts: null,
  }
}

describe('quality-from-laps', () => {
  it('extracts hard reps by pace and ignores easy warm-up laps', () => {
    const cache = {
      version: LAPS_CACHE_VERSION,
      fetched: true as const,
      hasLaps: true,
      laps: [
        lap(1, 1000, 330),
        lap(2, 1000, 335),
        lap(3, 1000, 240),
        lap(4, 60, 60),
        lap(5, 1000, 230),
        lap(6, 60, 55),
        lap(7, 1000, 225),
        lap(8, 60, 55),
        lap(9, 1000, 220),
        lap(10, 1000, 340),
      ],
      splitsMetric: [],
    }
    const work = qualityWorkFromLaps(cache, 5.0)
    assert.ok(work)
    assert.equal(work!.block, 'threshold')
    assert.ok(work!.distanceKm >= 3.5)
    assert.ok(work!.paceMinPerKm < 4.2)
  })

  it('ignores a few surges inside an easy long run', () => {
    const laps = [
      lap(1, 1000, 330),
      lap(2, 1000, 328),
      lap(3, 1000, 335),
      lap(4, 1000, 250), // brief surge
      lap(5, 1000, 332),
      lap(6, 1000, 340),
      lap(7, 1000, 245), // brief surge
      lap(8, 1000, 338),
      lap(9, 1000, 335),
      lap(10, 1000, 330),
      lap(11, 1000, 248), // brief surge
      lap(12, 1000, 340),
      lap(13, 1000, 335),
      lap(14, 1000, 332),
      lap(15, 1000, 338),
      lap(16, 1000, 330),
    ]
    const cache = {
      version: LAPS_CACHE_VERSION,
      fetched: true as const,
      hasLaps: true,
      laps,
      splitsMetric: [],
    }
    assert.equal(qualityWorkFromLaps(cache, 5.5), null)
  })

  it('maps speed blocks to a conservative 5K equivalent', () => {
    const five = speedBlockToFiveKSeed({ paceMinPerKm: 3.3 })
    assert.equal(five.distanceKm, 5)
    assert.ok(Math.abs(five.durationMin - 3.3 * 1.06 * 5) < 0.01)
  })
})
