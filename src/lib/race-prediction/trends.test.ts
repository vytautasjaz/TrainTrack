import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildRacePredictionTrendSeries,
  sliceTrendSeriesByDays,
} from './trends'
import type { StoredRacePredictionSnapshot } from './store'
import type { TrainingRacePrediction } from './from-training'

function snap(
  asOf: string,
  fiveKMin: number,
): StoredRacePredictionSnapshot {
  return {
    id: asOf,
    athleteId: 'a1',
    asOf: new Date(asOf),
    source: 'weekly_backfill',
    vdot: 50,
    confidence: 'medium',
    fiveKMin,
    tenKMin: fiveKMin * 2.08,
    halfMin: fiveKMin * 4.6,
    marathonMin: fiveKMin * 9.6,
    prediction: {} as TrainingRacePrediction,
    createdAt: new Date(asOf),
  }
}

describe('race prediction trends', () => {
  it('builds series with delta when history has 2+ points', () => {
    const history = [
      snap('2026-10-05T12:00:00.000Z', 20),
      snap('2026-10-12T12:00:00.000Z', 19.5),
      snap('2026-10-19T12:00:00.000Z', 19),
    ]
    const series = buildRacePredictionTrendSeries(history, null)
    assert.equal(series.length, 4)
    const five = series.find((s) => s.id === 'fiveK')!
    assert.equal(five.points.length, 3)
    assert.equal(five.delta, -1)
  })

  it('slices series to a recent day window and recomputes delta', () => {
    const history = [
      snap('2026-09-01T12:00:00.000Z', 21),
      snap('2026-10-05T12:00:00.000Z', 20),
      snap('2026-10-12T12:00:00.000Z', 19.5),
      snap('2026-10-19T12:00:00.000Z', 19),
    ]
    const series = buildRacePredictionTrendSeries(history, null).find(
      (s) => s.id === 'fiveK',
    )!
    const sliced = sliceTrendSeriesByDays(
      series,
      28,
      new Date('2026-10-20T12:00:00.000Z'),
    )
    assert.ok(sliced.points.length >= 2)
    assert.ok(sliced.points.length < series.points.length)
    assert.equal(sliced.delta, -1)
  })

  it('appends live point when it differs from last snapshot', () => {
    const history = [
      snap('2026-10-05T12:00:00.000Z', 20),
      snap('2026-10-12T12:00:00.000Z', 19.5),
    ]
    const live = {
      vdot: 52,
      confidence: 'high',
      confidenceNote: '',
      primarySeed: {
        date: '2026-11-01',
        title: 't',
        distanceKm: 10,
        durationMin: 40,
        paceMinPerKm: 4,
        kind: 'quality_laps',
        weight: 1,
      },
      supportingSeeds: [],
      predictions: [
        { key: 'fiveK', label: '5K', distanceKm: 5, predictedMinutes: 18.8, lowMinutes: 18.3, highMinutes: 19.4, paceMinPerKm: 3.76 },
        { key: 'tenK', label: '10K', distanceKm: 10, predictedMinutes: 39, lowMinutes: 37.8, highMinutes: 40.5, paceMinPerKm: 3.9 },
        { key: 'half', label: 'Half', distanceKm: 21.1, predictedMinutes: 86, lowMinutes: 83, highMinutes: 90, paceMinPerKm: 4.08 },
        { key: 'marathon', label: 'Marathon', distanceKm: 42.2, predictedMinutes: 180, lowMinutes: 172, highMinutes: 192, paceMinPerKm: 4.27 },
      ],
      marathonAdjustmentPct: 0,
      assumptions: [],
    } satisfies TrainingRacePrediction

    const series = buildRacePredictionTrendSeries(history, live)
    const five = series.find((s) => s.id === 'fiveK')!
    assert.ok(five.points.length >= 3)
    assert.equal(five.points[five.points.length - 1]!.value, 18.8)
    assert.equal(five.points[five.points.length - 1]!.kind, 'live')
  })
})
