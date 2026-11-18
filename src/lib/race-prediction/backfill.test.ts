import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { selectRecentWeekEndsForBackfill } from './backfill'

describe('race prediction backfill', () => {
  it('returns recent completed Sundays newest-first', () => {
    // Wednesday 2026-11-18 → current Monday 2026-11-16; last completed Sunday = 2026-11-15
    const ends = selectRecentWeekEndsForBackfill({
      now: new Date('2026-11-18T12:00:00.000Z'),
      existingAsOfs: [],
      lookbackWeeks: 4,
    })
    assert.deepEqual(ends, [
      '2026-11-15',
      '2026-11-08',
      '2026-11-01',
      '2026-10-25',
    ])
  })

  it('skips weeks that already have a snapshot', () => {
    const ends = selectRecentWeekEndsForBackfill({
      now: new Date('2026-11-18T12:00:00.000Z'),
      existingAsOfs: [new Date('2026-11-15T12:00:00.000Z')],
      lookbackWeeks: 3,
    })
    assert.equal(ends[0], '2026-11-08')
    assert.ok(!ends.includes('2026-11-15'))
  })
})
