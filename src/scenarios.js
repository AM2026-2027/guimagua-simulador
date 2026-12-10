import { startEpisode, startFault, startSpike } from './model.js'

/**
 * Cenários forçados (para demonstrações e testes): um ficheiro JSON com uma lista de eventos a aplicar a
 * piscinas concretas, sem esperar pelo acaso. Cada entrada é aplicada uma só vez (pelo `id`).
 *
 * Exemplo: [{ "id": "demo-1", "pool_id": "abc", "type": "fault", "metric": "ph", "kind": "offset",
 *             "direction": "up", "hours": 2 }]
 */

const TYPES = ['episode', 'spike', 'fault']
const METRICS = ['ph', 'chlorine', 'temperature', 'salinity']
const KINDS = ['offset', 'stuck', 'drift']
const DIRECTIONS = { up: 1, down: -1 }

/** Lê o texto do ficheiro e devolve as entradas válidas e os erros (as inválidas são ignoradas). */
export function parseScenarios(text) {
  let data
  try {
    data = JSON.parse(text)
  } catch {
    return { scenarios: [], errors: ['O ficheiro de cenários não é JSON válido.'] }
  }
  if (!Array.isArray(data)) return { scenarios: [], errors: ['O ficheiro de cenários tem de ser uma lista.'] }

  const scenarios = []
  const errors = []
  data.forEach((item, index) => {
    const where = `Cenário ${index + 1}`
    if (!item || typeof item !== 'object') return errors.push(`${where}: não é um objeto.`)
    if (!item.id || !item.pool_id) return errors.push(`${where}: faltam "id" ou "pool_id".`)
    if (!TYPES.includes(item.type)) return errors.push(`${where}: "type" tem de ser ${TYPES.join(', ')}.`)
    if (item.metric !== undefined && !METRICS.includes(item.metric)) {
      return errors.push(`${where}: "metric" tem de ser ${METRICS.join(', ')}.`)
    }
    if (item.kind !== undefined && !KINDS.includes(item.kind)) {
      return errors.push(`${where}: "kind" tem de ser ${KINDS.join(', ')}.`)
    }
    if (item.direction !== undefined && !(item.direction in DIRECTIONS)) {
      return errors.push(`${where}: "direction" tem de ser "up" ou "down".`)
    }
    if (item.hours !== undefined && !(Number(item.hours) > 0)) return errors.push(`${where}: "hours" tem de ser > 0.`)
    scenarios.push({
      id: String(item.id),
      poolId: String(item.pool_id),
      type: item.type,
      metric: item.metric,
      kind: item.kind,
      direction: item.direction ? DIRECTIONS[item.direction] : undefined,
      hours: item.hours !== undefined ? Number(item.hours) : undefined,
      samples: item.samples !== undefined ? Math.max(1, Math.round(Number(item.samples))) : undefined,
    })
  })
  return { scenarios, errors }
}

/** Aplica um cenário ao estado da piscina (substitui o evento do mesmo tipo que estiver a decorrer). */
export function applyScenario(state, scenario, { thresholds, now, rng }) {
  const forced = { metric: scenario.metric, direction: scenario.direction, hours: scenario.hours }
  if (scenario.type === 'episode') return startEpisode(state, thresholds, now, rng, forced)
  if (scenario.type === 'spike') return startSpike(state, rng, { ...forced, samples: scenario.samples })
  if (scenario.metric === 'salinity' && !state.salt) return state
  return startFault(state, now, rng, { ...forced, kind: scenario.kind })
}
