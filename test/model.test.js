import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  DEFAULT_CHANCES,
  VALID_RANGES,
  createPoolState,
  createRng,
  isSaltPool,
  lisbonHour,
  normalizeThresholds,
  outOfRange,
  startFault,
  startSpike,
  tick,
} from '../src/model.js'

const thresholds = normalizeThresholds(null)
const start = new Date('2026-07-15T10:00:00Z')
const pool = { id: 'p1', client_id: 'c1', treatment_type: 'cloro' }
const NO_EVENTS = { episodePerHour: 0, spikePerHour: 0, faultPerHour: 0 }

function run(state, { hours, stepSeconds = 300, chances = DEFAULT_CHANCES, seed = 1 }) {
  const rng = createRng(seed)
  const readings = []
  let current = state
  for (let second = stepSeconds; second <= hours * 3600; second += stepSeconds) {
    const now = new Date(start.getTime() + second * 1000)
    const result = tick(current, { now, dtSeconds: stepSeconds, thresholds, rng, chances })
    current = result.state
    readings.push(result.reading)
  }
  return { state: current, readings }
}

describe('modelo da telemetria', () => {
  it('o mesmo gerador com a mesma semente repete a sequência', () => {
    const first = createRng(42)
    const second = createRng(42)
    assert.deepEqual([first(), first(), first()], [second(), second(), second()])
  })

  it('reconhece as piscinas de sal pelo tipo de tratamento', () => {
    assert.equal(isSaltPool({ treatment_type: 'sal' }), true)
    assert.equal(isSaltPool({ treatment_type: 'Eletrólise de sal' }), true)
    assert.equal(isSaltPool({ treatment_type: 'cloro' }), false)
    assert.equal(isSaltPool({}), false)
  })

  it('usa os limiares por omissão quando os do Firestore faltam ou estão trocados', () => {
    const result = normalizeThresholds({ ph_min: 7.8, ph_max: 7.0, chlorine_min_ppm: 1.2, chlorine_max_ppm: 2.5 })
    assert.equal(result.ph_min, 7.2)
    assert.equal(result.chlorine_min_ppm, 1.2)
    assert.equal(result.chlorine_max_ppm, 2.5)
  })

  it('calcula a hora de Lisboa com a hora de verão', () => {
    assert.equal(lisbonHour(new Date('2026-07-15T10:30:00Z')), 11.5)
    assert.equal(lisbonHour(new Date('2026-01-15T10:30:00Z')), 10.5)
  })

  it('sem eventos, fica uma semana dentro dos intervalos válidos e perto dos limiares', () => {
    const state = createPoolState(pool, thresholds, start, createRng(7))
    const { readings } = run(state, { hours: 24 * 7, chances: NO_EVENTS })
    for (const reading of readings) {
      assert.ok(reading.ph_level >= VALID_RANGES.ph[0] && reading.ph_level <= VALID_RANGES.ph[1])
      assert.ok(reading.chlorine_ppm >= VALID_RANGES.chlorine[0] && reading.chlorine_ppm <= VALID_RANGES.chlorine[1])
      assert.equal(reading.salinity_gl, null)
      assert.equal(reading.source, 'simulator')
    }
    const outside = readings.filter((reading) => outOfRange(reading, thresholds).length > 0).length
    assert.ok(outside / readings.length < 0.2, `demasiados valores fora dos limiares: ${outside}/${readings.length}`)
  })

  it('a temperatura é mais alta a meio da tarde do que de madrugada', () => {
    const state = createPoolState(pool, thresholds, start, createRng(3))
    const { readings } = run(state, { hours: 48, chances: NO_EVENTS })
    const at = (hour) => readings.filter((_, index) => Math.round(((index + 1) * 300) / 3600 + 11) % 24 === hour)
    const average = (items) => items.reduce((sum, item) => sum + item.temperature_c, 0) / items.length
    assert.ok(average(at(15)) > average(at(3)) + 1)
  })

  it('as piscinas de sal enviam a salinidade', () => {
    const state = createPoolState({ ...pool, treatment_type: 'sal' }, thresholds, start, createRng(5))
    const { readings } = run(state, { hours: 2, chances: NO_EVENTS })
    assert.ok(readings.every((reading) => reading.salinity_gl >= 2 && reading.salinity_gl <= 6))
  })

  it('um pico dura só os envios pedidos e depois o valor volta', () => {
    const rng = createRng(11)
    let state = createPoolState(pool, thresholds, start, rng)
    const before = tick(state, { now: start, dtSeconds: 300, thresholds, rng, chances: NO_EVENTS })
    state = startSpike(before.state, rng, { metric: 'ph', direction: 1, samples: 2 })
    const spikes = []
    for (let index = 1; index <= 3; index += 1) {
      const now = new Date(start.getTime() + index * 300_000)
      const result = tick(state, { now, dtSeconds: 300, thresholds, rng, chances: NO_EVENTS })
      state = result.state
      spikes.push(result.reading.ph_level)
    }
    assert.ok(spikes[0] > before.reading.ph_level + 0.4)
    assert.ok(spikes[1] > before.reading.ph_level + 0.4)
    assert.ok(Math.abs(spikes[2] - before.reading.ph_level) < 0.2)
  })

  it('numa avaria de desvio fixo, o sensor afasta-se da água', () => {
    const rng = createRng(13)
    let state = createPoolState(pool, thresholds, start, rng)
    state = startFault(state, start, rng, { metric: 'chlorine', kind: 'offset', direction: 1, hours: 4 })
    const result = tick(state, { now: new Date(start.getTime() + 300_000), dtSeconds: 300, thresholds, rng, chances: NO_EVENTS })
    assert.ok(result.reading.chlorine_ppm - result.state.water.chlorine >= 0.5)
  })

  it('numa avaria de valor parado, o sensor repete sempre o mesmo valor', () => {
    const rng = createRng(17)
    let state = createPoolState(pool, thresholds, start, rng)
    state = startFault(state, start, rng, { metric: 'temperature', kind: 'stuck', hours: 6 })
    const { readings } = run(state, { hours: 3, chances: NO_EVENTS })
    assert.equal(new Set(readings.map((reading) => reading.temperature_c)).size, 1)
  })

  it('a avaria acaba no fim do período e o sensor volta à água', () => {
    const rng = createRng(19)
    let state = createPoolState(pool, thresholds, start, rng)
    state = startFault(state, start, rng, { metric: 'ph', kind: 'offset', direction: 1, hours: 1 })
    const { state: after, readings } = run(state, { hours: 2, chances: NO_EVENTS })
    assert.equal(after.fault, null)
    assert.ok(Math.abs(readings.at(-1).ph_level - after.water.ph) < 0.01)
  })

  it('com as probabilidades por omissão, um mês tem vários episódios e picos', () => {
    const state = createPoolState(pool, thresholds, start, createRng(23))
    const rng = createRng(29)
    const counts = { episode: 0, spike: 0 }
    let current = state
    for (let second = 300; second <= 30 * 24 * 3600; second += 300) {
      const now = new Date(start.getTime() + second * 1000)
      const result = tick(current, { now, dtSeconds: 300, thresholds, rng })
      current = result.state
      result.events.forEach((event) => {
        if (event.type in counts) counts[event.type] += 1
      })
    }
    assert.ok(counts.episode >= 5, `episódios: ${counts.episode}`)
    assert.ok(counts.spike >= 8, `picos: ${counts.spike}`)
  })
})
