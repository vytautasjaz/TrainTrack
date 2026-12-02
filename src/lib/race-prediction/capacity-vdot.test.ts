import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  capacitySpreadPct,
  clampCapacityVdot,
  mixVdotForDistance,
} from './capacity-vdot'

describe('capacity-vdot', () => {
  it('pulls 5K toward speed and marathon toward endurance', () => {
    const caps = { speed: 58, threshold: 55, endurance: 52 }
    const five = mixVdotForDistance('fiveK', caps, 55)
    const mara = mixVdotForDistance('marathon', caps, 55)
    assert.ok(five > 55)
    assert.ok(mara < 55)
    assert.ok(five > mara)
  })

  it('uses fallback when a capacity is missing', () => {
    const caps = { speed: null, threshold: 55, endurance: null }
    const ten = mixVdotForDistance('tenK', caps, 55)
    assert.equal(ten, 55)
  })

  it('clamps outliers near global VDOT', () => {
    assert.equal(clampCapacityVdot(70, 55, 0.06), Math.round(55 * 1.06 * 10) / 10)
    assert.equal(clampCapacityVdot(40, 55, 0.06), Math.round(55 * 0.94 * 10) / 10)
  })

  it('reports capacity spread', () => {
    assert.ok(capacitySpreadPct({ speed: 58, threshold: 55, endurance: 52 }) > 5)
    assert.equal(capacitySpreadPct({ speed: 55, threshold: null, endurance: null }), 0)
  })
})
