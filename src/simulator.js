import { effectiveInterval } from './config.js'
import { createPoolState, createRng, normalizeThresholds, outOfRange, refreshPoolState, seedFromString, tick } from './model.js'
import { applyScenario } from './scenarios.js'

/**
 * Estado de todas as piscinas e um passo da simulação. Sem relógio nem I/O próprios (o `index.js` trata
 * disso), para se poder testar.
 */
export function createSimulator({ chances, intervalSeconds, maxWritesPerDay, seed = Date.now() }) {
  const pools = new Map()
  const applied = new Set()
  let thresholds = normalizeThresholds(null)
  let lastTick = null

  return {
    /** Atualiza as piscinas ativas e os limiares: as novas entram, as desativadas saem. */
    setPools(activePools, rawThresholds, now) {
      thresholds = normalizeThresholds(rawThresholds)
      const ids = new Set(activePools.map((pool) => pool.id))
      for (const id of pools.keys()) if (!ids.has(id)) pools.delete(id)
      for (const pool of activePools) {
        const current = pools.get(pool.id)
        if (current) {
          pools.set(pool.id, { ...current, state: refreshPoolState(current.state, pool) })
        } else {
          const rng = createRng(seedFromString(`${pool.id}:${seed}`))
          pools.set(pool.id, { rng, state: createPoolState(pool, thresholds, now, rng) })
        }
      }
    },

    /** Aplica os cenários forçados ainda não aplicados; devolve as mensagens para os registos. */
    applyScenarios(scenarios, now) {
      const messages = []
      for (const scenario of scenarios) {
        if (applied.has(scenario.id)) continue
        const entry = pools.get(scenario.poolId)
        if (!entry) {
          messages.push(`Cenário "${scenario.id}": a piscina ${scenario.poolId} não está ativa; fica à espera.`)
          continue
        }
        applied.add(scenario.id)
        pools.set(scenario.poolId, { ...entry, state: applyScenario(entry.state, scenario, { thresholds, now, rng: entry.rng }) })
        messages.push(`Cenário "${scenario.id}" aplicado à piscina ${scenario.poolId} (${scenario.type}).`)
      }
      return messages
    },

    /** Intervalo entre envios para o número atual de piscinas (respeita a quota diária). */
    interval() {
      return effectiveInterval(pools.size, intervalSeconds, maxWritesPerDay)
    },

    /** Um envio: avança todas as piscinas até `now` e devolve as leituras e os eventos. */
    step(now) {
      const dtSeconds = lastTick ? (now.getTime() - lastTick) / 1000 : this.interval()
      lastTick = now.getTime()
      const readings = []
      const events = []
      for (const [poolId, entry] of pools) {
        const result = tick(entry.state, { now, dtSeconds, thresholds, rng: entry.rng, chances })
        pools.set(poolId, { ...entry, state: result.state })
        readings.push(result.reading)
        result.events.forEach((event) => events.push({ poolId, ...event }))
        const alerts = outOfRange(result.reading, thresholds)
        if (alerts.length > 0) events.push({ poolId, type: 'out_of_range', metrics: alerts })
      }
      return { readings, events }
    },

    get size() {
      return pools.size
    },
  }
}
