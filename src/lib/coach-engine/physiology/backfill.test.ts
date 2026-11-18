import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { WorkoutType } from '@prisma/client'
import { parseDateOnly } from '@/lib/dates'
import type { CollectedAthleteData } from '@/lib/coach-engine/types'
import {
  countDistinctUtcWeeks,
  selectWeekEndsForBackfill,
  sliceCollectedDataAsOf,
  utcMondayKey,
  utcSundayKeyFromMonday,
} from './backfill'

describe('utcMondayKey / utcSundayKeyFromMonday', () => {
  it('maps Wednesday to the Monday of that week', () => {
    // 2026-03-18 is Wednesday → Monday 2026-03-16
    assert.equal(utcMondayKey(parseDateOnly('2026-03-18')), '2026-03-16')
    assert.equal(utcSundayKeyFromMonday('2026-03-16'), '2026-03-22')
  })

  it('keeps Monday as itself', () => {
    assert.equal(utcMondayKey(parseDateOnly('2026-03-16')), '2026-03-16')
  })
})

describe('countDistinctUtcWeeks', () => {
  it('counts unique UTC weeks', () => {
    assert.equal(
      countDistinctUtcWeeks([
        { asOf: parseDateOnly('2026-03-16') },
        { asOf: parseDateOnly('2026-03-18') },
        { asOf: parseDateOnly('2026-03-09') },
      ]),
      2,
    )
  })
})

describe('selectWeekEndsForBackfill', () => {
  // Wednesday 2026-03-18 → current week Mon 2026-03-16; completed weeks end 03-15, 03-08, …
  const now = parseDateOnly('2026-03-18')

  it('returns oldest-first Sunday ends, excluding current week', () => {
    const ends = selectWeekEndsForBackfill({
      now,
      existingAsOfs: [],
      lookbackWeeks: 3,
      maxInserts: 8,
    })
    assert.deepEqual(ends, ['2026-03-01', '2026-03-08', '2026-03-15'])
  })

  it('skips weeks that already have a snapshot', () => {
    const ends = selectWeekEndsForBackfill({
      now,
      existingAsOfs: [
        parseDateOnly('2026-03-10'), // week of Mon 2026-03-09 → Sun 2026-03-15
      ],
      lookbackWeeks: 3,
      maxInserts: 8,
    })
    assert.deepEqual(ends, ['2026-03-01', '2026-03-08'])
    assert.ok(!ends.includes('2026-03-15'))
  })

  it('caps inserts and keeps oldest first', () => {
    const ends = selectWeekEndsForBackfill({
      now,
      existingAsOfs: [],
      lookbackWeeks: 12,
      maxInserts: 2,
    })
    assert.equal(ends.length, 2)
    assert.ok(ends[0]! < ends[1]!)
    // Oldest of the last 12 completed weeks (Mon 2025-12-22 → Sun 2025-12-28)
    assert.deepEqual(ends, ['2025-12-28', '2026-01-04'])
  })
})

describe('sliceCollectedDataAsOf', () => {
  const base: CollectedAthleteData = {
    athleteId: 'ath_test_1',
    name: 'Test',
    paces: { easy: null, tempo: null, threshold: null, vo2: null },
    bikeFtpWatts: null,
    swimCssSecPer100m: null,
    hr: { max: null, resting: null },
    races: [
      {
        name: 'A',
        date: '2026-03-01',
        type: 'ROAD',
        sport: 'RUN',
        priority: 'A',
        goal: null,
      },
      {
        name: 'B',
        date: '2026-04-01',
        type: 'ROAD',
        sport: 'RUN',
        priority: 'B',
        goal: null,
      },
    ],
    recentSessions: [
      {
        date: '2026-03-10',
        type: WorkoutType.RUN,
        title: 'Easy',
        status: 'COMPLETED',
        plannedDistanceKm: 8,
        plannedDurationMin: 50,
        actualDistanceKm: 8,
        actualDurationMin: 50,
        rpe: 5,
        estimatedTss: 40,
      },
      {
        date: '2026-03-20',
        type: WorkoutType.RUN,
        title: 'Tempo',
        status: 'COMPLETED',
        plannedDistanceKm: 10,
        plannedDurationMin: 55,
        actualDistanceKm: 10,
        actualDurationMin: 55,
        rpe: 7,
        estimatedTss: 60,
      },
    ],
    weekSummaries: [
      {
        weekStart: '2026-03-16',
        planned: 2,
        completed: 1,
        skipped: 0,
        plannedDistanceKm: 10,
        completedDistanceKm: 10,
        estimatedTss: 60,
      },
      {
        weekStart: '2026-03-09',
        planned: 3,
        completed: 2,
        skipped: 0,
        plannedDistanceKm: 20,
        completedDistanceKm: 18,
        estimatedTss: 100,
      },
    ],
    streamFeatures: null,
  }

  it('keeps only sessions, weeks, and races on or before asOf', () => {
    const sliced = sliceCollectedDataAsOf(base, '2026-03-15')
    assert.deepEqual(
      sliced.recentSessions.map((s) => s.date),
      ['2026-03-10'],
    )
    assert.deepEqual(
      sliced.weekSummaries.map((w) => w.weekStart),
      ['2026-03-09'],
    )
    assert.deepEqual(
      sliced.races.map((r) => r.date),
      ['2026-03-01'],
    )
  })
})
