import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { WorkoutType } from '@prisma/client'
import type { CollectedSession } from '@/lib/coach-engine/types'
import {
  buildTrainingRacePrediction,
  extractTrainingEffortSeeds,
  marathonReadinessPenaltyPct,
} from './from-training'
import { predictTimeMinutesForDistance, vdotFromEffort } from './vdot'

describe('vdot', () => {
  it('round-trips a mid-pack 10K near known VDOT band', () => {
    const v = vdotFromEffort(10, 45)
    assert.ok(v != null && v > 40 && v < 52)
    const t = predictTimeMinutesForDistance(v!, 10)
    assert.ok(t != null)
    assert.ok(Math.abs(t! - 45) < 1.5)
  })
})

describe('from-training race prediction', () => {
  const sessions: CollectedSession[] = [
    {
      date: '2026-11-01',
      type: WorkoutType.RUN,
      title: 'Whatever the athlete named it',
      status: 'COMPLETED',
      plannedDistanceKm: 12,
      plannedDurationMin: 60,
      actualDistanceKm: 12,
      actualDurationMin: 58,
      rpe: 7,
      estimatedTss: 80,
    },
    {
      date: '2026-11-05',
      type: WorkoutType.RUN,
      title: 'Threshold', // title lies — pace is easy
      status: 'COMPLETED',
      plannedDistanceKm: 8,
      plannedDurationMin: 50,
      actualDistanceKm: 8,
      actualDurationMin: 52,
      rpe: 4,
      estimatedTss: 40,
    },
    {
      date: '2026-11-08',
      type: WorkoutType.RUN,
      title: 'Long run',
      status: 'COMPLETED',
      plannedDistanceKm: 24,
      plannedDurationMin: 140,
      actualDistanceKm: 24,
      actualDurationMin: 138,
      rpe: 6,
      estimatedTss: 130,
    },
  ]

  it('seeds by pace vs easy, ignoring misleading titles', () => {
    const seeds = extractTrainingEffortSeeds(sessions, {
      easyPaceMinPerKm: 6.0,
    })
    // 12km @ ~4:50 vs easy 6:00 → best_effort
    assert.ok(
      seeds.some(
        (s) =>
          s.kind === 'best_effort' &&
          s.title === 'Whatever the athlete named it',
      ),
    )
    // Titled "Threshold" but ~6:30/km — not a seed
    assert.ok(!seeds.some((s) => s.title === 'Threshold'))
  })

  it('does not treat slow social runs as race fitness', () => {
    const cruise: CollectedSession = {
      date: '2026-11-10',
      type: WorkoutType.RUN,
      title: 'Cruise Run Club',
      status: 'COMPLETED',
      plannedDistanceKm: 8,
      plannedDurationMin: 45,
      actualDistanceKm: 8,
      actualDurationMin: 44,
      rpe: 5,
      estimatedTss: 50,
    }
    const seeds = extractTrainingEffortSeeds([...sessions, cruise], {
      easyPaceMinPerKm: 6.0,
    })
    // 5:30/km vs easy 6:00 — not ≥10% faster
    assert.ok(!seeds.some((s) => /cruise/i.test(s.title)))
  })

  it('builds 5K–marathon predictions from training only', () => {
    const pred = buildTrainingRacePrediction({
      sessions,
      weekCompletedKm: [35, 40, 38, 42],
    })
    assert.ok(pred)
    assert.equal(pred!.predictions.length, 4)
    assert.ok(pred!.vdot > 30)
    const five = pred!.predictions.find((p) => p.key === 'fiveK')
    const mara = pred!.predictions.find((p) => p.key === 'marathon')
    assert.ok(five && mara)
    assert.ok(mara!.predictedMinutes > five!.predictedMinutes * 7)
  })

  it('lets speed vs endurance pull 5K and marathon apart', () => {
    const pred = buildTrainingRacePrediction({
      sessions,
      weekCompletedKm: [20, 22, 18, 24],
      profile: { easyPaceMinPerKm: 6.0 },
      qualityEfforts: [
        {
          date: '2026-11-10',
          title: 'Reps',
          distanceKm: 5,
          durationMin: 17.5,
          paceMinPerKm: 3.5,
          block: 'speed',
        },
        {
          date: '2026-11-08',
          title: 'Tempo',
          distanceKm: 8,
          durationMin: 36,
          paceMinPerKm: 4.5,
          block: 'threshold',
        },
      ],
    })
    assert.ok(pred)
    const five = pred!.predictions.find((p) => p.key === 'fiveK')!
    const mara = pred!.predictions.find((p) => p.key === 'marathon')!
    const pureFive = predictTimeMinutesForDistance(pred!.vdot, 5)!
    const pureMara = predictTimeMinutesForDistance(pred!.vdot, 42.195)!
    // 5K should be at least as fast as pure global VDOT; marathon not faster than pure.
    assert.ok(five.predictedMinutes <= pureFive + 0.05)
    assert.ok(mara.predictedMinutes >= pureMara - 0.05)
    assert.ok(pred!.capacityVdots.speed != null)
    assert.ok(pred!.capacityVdots.endurance != null)
  })

  it('penalizes thin marathon readiness', () => {
    assert.ok(
      marathonReadinessPenaltyPct({ longestRunKm: 14, avgWeeklyKm: 20 }) >
        marathonReadinessPenaltyPct({ longestRunKm: 32, avgWeeklyKm: 60 }),
    )
  })

  it('rejects profile threshold that is unrealistically fast vs easy', () => {
    const seeds = extractTrainingEffortSeeds(sessions, {
      easyPaceMinPerKm: 4.58,
      thresholdPaceMinPerKm: 3.58,
    })
    assert.ok(!seeds.some((s) => s.kind === 'profile_pace'))
  })

  it('prefers hard-lap performance over diluted whole-run averages', () => {
    const pred = buildTrainingRacePrediction({
      sessions,
      weekCompletedKm: [35, 40, 38, 42],
      profile: {
        easyPaceMinPerKm: 6.0,
        thresholdPaceMinPerKm: 4.5,
      },
      qualityEfforts: [
        {
          date: '2026-11-01',
          title: 'Morning run',
          distanceKm: 8,
          durationMin: 32,
          paceMinPerKm: 4.0,
          block: 'threshold',
        },
      ],
    })
    assert.ok(pred)
    assert.equal(pred!.primarySeed.kind, 'quality_laps')
    assert.ok(pred!.vdot > 42 && pred!.vdot < 58)
    const five = pred!.predictions.find((p) => p.key === 'fiveK')!
    assert.ok(five.predictedMinutes > 18 && five.predictedMinutes < 23)
  })
})
