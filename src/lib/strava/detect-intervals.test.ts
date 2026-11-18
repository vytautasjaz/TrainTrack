import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { WorkoutType } from '@prisma/client'
import {
  detectIntervalsFromLaps,
  plannedIntervalTarget,
} from '@/lib/strava/detect-intervals'
import type { ActivityLapsCache, ActivitySplitRow } from '@/lib/strava/laps'
import type { WorkoutStructure } from '@/lib/workout-builder/types'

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

function cache(laps: ActivitySplitRow[]): ActivityLapsCache {
  return {
    version: 5,
    fetched: true,
    hasLaps: true,
    laps,
    splitsMetric: [],
  }
}

const fiveBy1k: WorkoutStructure = {
  warmup: [],
  mainSet: [
    {
      id: 'i1',
      order: 0,
      type: 'INTERVAL',
      repetitions: 5,
      work: { mode: 'distance', value: 1000, unit: 'm' },
      recovery: { mode: 'time', value: 90, unit: 'sec' },
    },
  ],
  cooldown: [],
}

describe('plannedIntervalTarget', () => {
  it('reads reps and work distance from main set', () => {
    const target = plannedIntervalTarget(fiveBy1k)
    assert.ok(target)
    assert.equal(target!.reps, 5)
    assert.equal(target!.workDistanceM, 1000)
    assert.equal(target!.workDurationSec, null)
  })
})

describe('detectIntervalsFromLaps', () => {
  it('picks five ~1k hard laps and reports 5/5', () => {
    const laps = [
      lap(1, 2200, 720), // WU easy
      lap(2, 1005, 232),
      lap(3, 280, 90), // jog
      lap(4, 998, 228),
      lap(5, 290, 95),
      lap(6, 1010, 235),
      lap(7, 275, 88),
      lap(8, 1002, 230),
      lap(9, 300, 100),
      lap(10, 995, 226),
      lap(11, 1800, 600), // CD
    ]
    const result = detectIntervalsFromLaps({
      cache: cache(laps),
      structure: fiveBy1k,
      sport: WorkoutType.RUN,
    })
    assert.ok(result)
    assert.equal(result!.completedReps, 5)
    assert.equal(result!.plannedReps, 5)
    assert.equal(result!.title, '5/5 intervals')
    assert.equal(result!.source, 'laps')
    assert.equal(result!.confidence, 'high')
    assert.match(result!.timesLine, /3:/)
  })

  it('reports partial completion when fewer hard laps match', () => {
    const laps = [
      lap(1, 1500, 500),
      lap(2, 1000, 240),
      lap(3, 300, 100),
      lap(4, 1005, 245),
      lap(5, 300, 100),
      lap(6, 1010, 250),
      lap(7, 2000, 700),
    ]
    const result = detectIntervalsFromLaps({
      cache: cache(laps),
      structure: fiveBy1k,
      sport: WorkoutType.RUN,
    })
    assert.ok(result)
    assert.equal(result!.completedReps, 3)
    assert.equal(result!.title, '3/5 intervals')
  })

  it('returns null without enough signal', () => {
    const result = detectIntervalsFromLaps({
      cache: cache([lap(1, 5000, 1800), lap(2, 5000, 1850)]),
      structure: fiveBy1k,
      sport: WorkoutType.RUN,
    })
    assert.equal(result, null)
  })
})
