import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { DEFAULT_THRESHOLDS, RECENT_LIMIT, appendRecent, parseRecent } from '../src/model.js'
import { createSimulator } from '../src/simulator.js'

const start = new Date('2026-07-15T10:00:00Z')
const NO_EVENTS = { episodePerHour: 0, spikePerHour: 0, faultPerHour: 0 }
const reading = { ph_level: 7.4, chlorine_ppm: 1.5, temperature_c: 27.1, salinity_gl: null, pool_id: 'p1', source: 'simulator' }

describe('últimas leituras (recent)', () => {
  it('a temperatura mínima por omissão é a do backoffice (22 °C)', () => {
    assert.equal(DEFAULT_THRESHOLDS.temperature_min_c, 22)
  })

  it('junta a leitura nova ao início, só com os valores e a hora, e fica com 10', () => {
    let recent = []
    for (let index = 0; index < 12; index += 1) {
      recent = appendRecent(recent, { ...reading, ph_level: 7 + index / 100 }, new Date(start.getTime() + index * 300_000))
    }
    assert.equal(recent.length, RECENT_LIMIT)
    assert.equal(recent[0].ph_level, 7.11)
    assert.equal(recent.at(-1).ph_level, 7.02)
    assert.deepEqual(Object.keys(recent[0]).sort(), ['at', 'chlorine_ppm', 'ph_level', 'salinity_gl', 'temperature_c'])
  })

  it('lê a lista gravada (Timestamps do Firestore), ordena e ignora entradas estragadas', () => {
    const timestamp = (date) => ({ toDate: () => date })
    const parsed = parseRecent([
      { at: timestamp(new Date('2026-07-15T09:50:00Z')), ph_level: 7.3, chlorine_ppm: 1.2, temperature_c: 26 },
      { at: timestamp(new Date('2026-07-15T09:55:00Z')), ph_level: 7.4, chlorine_ppm: 1.3, temperature_c: 26.2 },
      { ph_level: 7.5 },
      { at: timestamp(new Date('2026-07-15T09:45:00Z')) },
      'lixo',
    ])
    assert.deepEqual(parsed.map((entry) => entry.ph_level), [7.4, 7.3])
    assert.equal(parsed[0].salinity_gl, null)
    assert.deepEqual(parseRecent(null), [])
  })

  it('o simulador continua a lista já gravada e escreve-a em cada envio', () => {
    const simulator = createSimulator({ chances: NO_EVENTS, intervalSeconds: 300, maxWritesPerDay: 15000, seed: 3 })
    const pools = [{ id: 'p1', client_id: 'c1', treatment_type: 'cloro' }]
    assert.deepEqual(simulator.unknownPoolIds(pools), ['p1'])
    const saved = Array.from({ length: 9 }, (_, index) => ({
      at: new Date(start.getTime() - (index + 1) * 300_000),
      ph_level: 7.2,
      chlorine_ppm: 1.4,
      temperature_c: 26,
    }))
    simulator.setPools(pools, null, start, { p1: saved })
    assert.deepEqual(simulator.unknownPoolIds(pools), [])

    const first = simulator.step(start).readings[0]
    assert.equal(first.recent.length, 10)
    assert.equal(first.recent[0].at, start)
    assert.equal(first.recent[0].ph_level, first.ph_level)

    const second = simulator.step(new Date(start.getTime() + 300_000)).readings[0]
    assert.equal(second.recent.length, 10)
    assert.equal(second.recent[1].ph_level, first.ph_level)
  })
})
