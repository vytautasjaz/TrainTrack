import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { shouldSeedAnalyticsAfterStravaSync } from './seed-analytics'

describe('shouldSeedAnalyticsAfterStravaSync', () => {
  it('seeds on first sync even with no new imports', () => {
    assert.equal(
      shouldSeedAnalyticsAfterStravaSync({
        wasFirstSync: true,
        historyWindowSync: false,
        imported: 0,
        matched: 0,
      }),
      true,
    )
  })

  it('seeds history-window sync when activities were imported or matched', () => {
    assert.equal(
      shouldSeedAnalyticsAfterStravaSync({
        wasFirstSync: false,
        historyWindowSync: true,
        imported: 3,
        matched: 0,
      }),
      true,
    )
    assert.equal(
      shouldSeedAnalyticsAfterStravaSync({
        wasFirstSync: false,
        historyWindowSync: true,
        imported: 0,
        matched: 2,
      }),
      true,
    )
  })

  it('skips routine incremental sync', () => {
    assert.equal(
      shouldSeedAnalyticsAfterStravaSync({
        wasFirstSync: false,
        historyWindowSync: false,
        imported: 1,
        matched: 1,
      }),
      false,
    )
  })

  it('skips empty history-window sync', () => {
    assert.equal(
      shouldSeedAnalyticsAfterStravaSync({
        wasFirstSync: false,
        historyWindowSync: true,
        imported: 0,
        matched: 0,
      }),
      false,
    )
  })
})
