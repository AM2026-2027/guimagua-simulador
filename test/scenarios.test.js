import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createRng, normalizeThresholds } from '../src/model.js'
import { parseScenarios } from '../src/scenarios.js'
import { createSimulator } from '../src/simulator.js'

const now = new Date('2026-07-15T10:00:00Z')
const NO_EVENTS = { episodePerHour: 0, spikePerHour: 0, faultPerHour: 0 }

describe('cenários forçados', () => {
  it('aceita as entradas válidas e explica as inválidas', () => {
    const { scenarios, errors } = parseScenarios(
      JSON.stringify([
        { id: 'a', pool_id: 'p1', type: 'fault', metric: 'ph', kind: 'offset', direction: 'up', hours: 2 },
        { id: 'b', pool_id: 'p1', type: 'storm' },
        { pool_id: 'p1', type: 'spike' },
      ]),
    )
    assert.equal(scenarios.length, 1)
    assert.equal(scenarios[0].direction, 1)
    assert.equal(errors.length, 2)
    assert.deepEqual(parseScenarios('{').scenarios, [])
  })

  it('aplica cada cenário uma só vez e espera pela piscina se ainda não estiver ativa', () => {
    const simulator = createSimulator({ chances: NO_EVENTS, intervalSeconds: 300, maxWritesPerDay: 15000, seed: 1 })
    simulator.setPools([{ id: 'p1', client_id: 'c1', treatment_type: 'cloro' }], null, now)
    const scenarios = parseScenarios(
      JSON.stringify([
        { id: 'a', pool_id: 'p1', type: 'fault', metric: 'chlorine', kind: 'offset', direction: 'up', hours: 2 },
        { id: 'b', pool_id: 'p9', type: 'spike' },
      ]),
    ).scenarios
    const first = simulator.applyScenarios(scenarios, now)
    assert.match(first[0], /aplicado/)
    assert.match(first[1], /não está ativa/)
    assert.equal(simulator.applyScenarios(scenarios, now).length, 1)
  })

  it('um passo devolve uma leitura por piscina e retira as piscinas desativadas', () => {
    const simulator = createSimulator({ chances: NO_EVENTS, intervalSeconds: 300, maxWritesPerDay: 15000, seed: 2 })
    simulator.setPools(
      [
        { id: 'p1', client_id: 'c1', treatment_type: 'cloro' },
        { id: 'p2', client_id: 'c2', treatment_type: 'sal' },
      ],
      normalizeThresholds(null),
      now,
    )
    assert.equal(simulator.step(now).readings.length, 2)
    simulator.setPools([{ id: 'p2', client_id: 'c2', treatment_type: 'sal' }], null, now)
    const { readings } = simulator.step(new Date(now.getTime() + 300_000))
    assert.deepEqual(readings.map((reading) => reading.pool_id), ['p2'])
    assert.equal(typeof createRng(1)(), 'number')
  })
})
