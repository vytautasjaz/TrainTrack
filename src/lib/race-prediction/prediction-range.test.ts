import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  applyPredictionRange,
  predictionRangePct,
  vdotSpreadPct,
} from './prediction-range'
import { buildTrainingRacePrediction } from './from-training'
import { WorkoutType } from '@prisma/client'
import type { CollectedSession } from '@/lib/coach-engine/types'

describe('prediction range', () => {
  it('widens for lower confidence and longer distances', () => {
    const fiveHigh = predictionRangePct({
      confidence: 'high',
      distanceKey: 'fiveK',
    })
    const maraLow = predictionRangePct({
      confidence: 'low',
      distanceKey: 'marathon',
    })
    assert.ok(maraLow.highPct > fiveHigh.highPct)
    assert.ok(maraLow.highPct >= maraLow.lowPct)
  })

  it('keeps low < realistic < high', () => {
    const { lowMinutes, highMinutes } = applyPredictionRange(40, {
      lowPct: 0.03,
      highPct: 0.05,
    })
    assert.ok(lowMinutes < 40)
    assert.ok(highMinutes > 40)
  })

  it('measures VDOT seed spread', () => {
    assert.equal(vdotSpreadPct([50]), 0)
    assert.ok(vdotSpreadPct([50, 54]) > 5)
  })

  it('attaches ranges on built predictions', () => {
    const sessions: CollectedSession[] = [
      {
        date: '2026-11-01',
        type: WorkoutType.RUN,
        title: 'Hard continuous',
        status: 'COMPLETED',
        plannedDistanceKm: 12,
        plannedDurationMin: 60,
        actualDistanceKm: 12,
        actualDurationMin: 58,
        rpe: 7,
        estimatedTss: 80,
      },
    ]
    const pred = buildTrainingRacePrediction({
      sessions,
      weekCompletedKm: [35, 40],
      profile: { easyPaceMinPerKm: 6.0 },
    })
    assert.ok(pred)
    for (const row of pred!.predictions) {
      assert.ok(row.lowMinutes < row.predictedMinutes)
      assert.ok(row.highMinutes > row.predictedMinutes)
    }
  })
})
