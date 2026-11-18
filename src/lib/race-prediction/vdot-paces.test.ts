import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { paceMinPerKmAtVo2Fraction } from './vdot'
import { trainingPacesFromVdot, raceEquivalentsFromVdot } from './vdot-paces'

describe('vdot training paces', () => {
  it('derives a coherent E/M/T/I/R ladder for mid-pack VDOT', () => {
    const paces = trainingPacesFromVdot(50)
    assert.ok(paces)
    assert.ok(paces!.easyMinPerKm.low < paces!.easyMinPerKm.high)
    // Faster training → lower min/km
    assert.ok(paces!.easyMinPerKm.low > paces!.marathonMinPerKm)
    assert.ok(paces!.marathonMinPerKm > paces!.thresholdMinPerKm)
    assert.ok(paces!.thresholdMinPerKm > paces!.intervalMinPerKm)
    assert.ok(paces!.intervalMinPerKm > paces!.repetitionMinPerKm)
  })

  it('threshold pace is near classic ~T for VDOT 50', () => {
    // Daniels T for VDOT 50 is roughly mid-4:00s /km
    const t = paceMinPerKmAtVo2Fraction(50, 0.88)
    assert.ok(t != null && t > 3.8 && t < 4.6)
  })

  it('builds race equivalents for a VDOT', () => {
    const races = raceEquivalentsFromVdot(50)
    assert.ok(races)
    assert.equal(races!.length, 4)
    assert.ok(races![0]!.predictedMinutes < races![3]!.predictedMinutes)
  })
})
