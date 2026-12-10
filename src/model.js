/**
 * Modelo da telemetria simulada (D-22). Lógica pura: sem Firestore, sem relógio nem aleatoriedade escondidos
 * (o `now` e o gerador `rng` chegam por parâmetro), para os testes serem repetíveis.
 *
 * Cada piscina tem duas camadas:
 * - **água**: o valor "real", que varia devagar à volta do ideal e às vezes entra num episódio fora dos
 *   limiares (cloro a descer, pH a subir, água quente) durante algumas horas;
 * - **sensor**: o que é enviado. Normalmente é o valor da água, mas pode ter **picos** (1 a 2 envios com
 *   valores extremos) ou uma **avaria** (desvio fixo, valor parado ou desvio a crescer) durante horas ou dias.
 *   Numa avaria do sensor a água está bem: é o que a comparação com a leitura manual do técnico deve detetar.
 */

/** Intervalos válidos do dicionário de dados; a salinidade (g/L) só existe nas piscinas de sal. */
export const VALID_RANGES = {
  ph: [6.8, 8.2],
  chlorine: [0.5, 3.0],
  temperature: [0, 45],
  salinity: [2.0, 6.0],
}

/** Limiares usados se `settings/alert_thresholds` não existir (RF-WEB05). */
export const DEFAULT_THRESHOLDS = {
  ph_min: 7.2,
  ph_max: 7.6,
  chlorine_min_ppm: 1.0,
  chlorine_max_ppm: 2.0,
  temperature_min_c: 22,
  temperature_max_c: 30,
}

export const METRICS = ['ph', 'chlorine', 'temperature', 'salinity']

/** Nome do campo no Firestore (os mesmos de `pool_readings`). */
export const FIELD_NAMES = {
  ph: 'ph_level',
  chlorine: 'chlorine_ppm',
  temperature: 'temperature_c',
  salinity: 'salinity_gl',
}

const DECIMALS = { ph: 2, chlorine: 2, temperature: 1, salinity: 1 }

/** Volatilidade por hora e velocidade de regresso ao ideal (por hora). */
const DYNAMICS = {
  ph: { sigma: 0.04, theta: 0.5 },
  chlorine: { sigma: 0.08, theta: 0.4 },
  temperature: { sigma: 0.25, theta: 0.6 },
  salinity: { sigma: 0.03, theta: 0.2 },
}

const SALINITY_IDEAL = 4.0
const TEMPERATURE_DAILY_AMPLITUDE = 1.5
const TEMPERATURE_PEAK_HOUR = 15

// --- Gerador aleatório com semente (mulberry32) ---

export function createRng(seed) {
  let state = seed >>> 0
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

/** Semente estável a partir do id da piscina (cada piscina tem a sua sequência). */
export function seedFromString(text) {
  let hash = 2166136261
  for (const char of String(text)) {
    hash ^= char.codePointAt(0)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

function normal(rng) {
  // Box–Muller; 1 - rng() evita log(0).
  return Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng())
}

function between(rng, min, max) {
  return min + (max - min) * rng()
}

function pick(rng, items) {
  return items[Math.floor(rng() * items.length) % items.length]
}

export function clamp(value, [min, max]) {
  return Math.min(max, Math.max(min, value))
}

export function round(value, decimals) {
  const factor = 10 ** decimals
  return Math.round(value * factor) / factor
}

// --- Piscina ---

/** Piscina de sal quando o `treatment_type` fala em sal (ex.: "sal", "Eletrólise de sal", "salt"). */
export function isSaltPool(pool) {
  return /\bsal\b|salt|eletr[oó]lise|electr[oó]lise/i.test(pool?.treatment_type ?? '')
}

/** Limiares completos e coerentes: o que faltar ou estiver trocado vem dos valores por omissão. */
export function normalizeThresholds(raw) {
  const thresholds = { ...DEFAULT_THRESHOLDS }
  for (const [min, max] of [
    ['ph_min', 'ph_max'],
    ['chlorine_min_ppm', 'chlorine_max_ppm'],
    ['temperature_min_c', 'temperature_max_c'],
  ]) {
    const low = Number(raw?.[min])
    const high = Number(raw?.[max])
    if (Number.isFinite(low) && Number.isFinite(high) && low < high) {
      thresholds[min] = low
      thresholds[max] = high
    }
  }
  return thresholds
}

function range(thresholds, metric) {
  if (metric === 'ph') return [thresholds.ph_min, thresholds.ph_max]
  if (metric === 'chlorine') return [thresholds.chlorine_min_ppm, thresholds.chlorine_max_ppm]
  if (metric === 'temperature') return [thresholds.temperature_min_c, thresholds.temperature_max_c]
  return [SALINITY_IDEAL - 0.5, SALINITY_IDEAL + 0.5]
}

function middle(thresholds, metric) {
  const [low, high] = range(thresholds, metric)
  return (low + high) / 2
}

/** Hora do dia em Lisboa (0–24, com fração), para o ciclo da temperatura. */
export function lisbonHour(now) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Lisbon',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now)
  const hour = Number(parts.find((part) => part.type === 'hour').value)
  const minute = Number(parts.find((part) => part.type === 'minute').value)
  return hour + minute / 60
}

/** Ideal da temperatura com o ciclo do dia: mínimo de madrugada, máximo a meio da tarde. */
function temperatureTarget(thresholds, now) {
  const angle = (2 * Math.PI * (lisbonHour(now) - TEMPERATURE_PEAK_HOUR + 6)) / 24
  return middle(thresholds, 'temperature') + TEMPERATURE_DAILY_AMPLITUDE * Math.sin(angle)
}

/** Estado inicial: perto do ideal, com uma pequena diferença por piscina. */
export function createPoolState(pool, thresholds, now, rng) {
  const salt = isSaltPool(pool)
  const water = {
    ph: middle(thresholds, 'ph') + normal(rng) * 0.05,
    chlorine: middle(thresholds, 'chlorine') + normal(rng) * 0.1,
    temperature: temperatureTarget(thresholds, now) + normal(rng) * 0.3,
    salinity: salt ? SALINITY_IDEAL + normal(rng) * 0.2 : null,
  }
  return { poolId: pool.id, clientId: pool.client_id ?? null, salt, water, episode: null, spike: null, fault: null, frozen: null }
}

/** Atualiza os dados da piscina (cliente, tipo de tratamento) sem perder os valores atuais. */
export function refreshPoolState(state, pool) {
  const salt = isSaltPool(pool)
  const water = { ...state.water, salinity: salt ? state.water.salinity ?? SALINITY_IDEAL : null }
  return { ...state, clientId: pool.client_id ?? null, salt, water }
}

// --- Eventos ---

/** Probabilidades por hora e por piscina (configuráveis em `config.js`). */
export const DEFAULT_CHANCES = {
  /** Água fora dos limiares durante 1–6 h: cerca de um a cada 2–3 dias. */
  episodePerHour: 0.018,
  /** Pico de 1–2 envios: cerca de um a cada 1–2 dias. */
  spikePerHour: 0.03,
  /** Avaria do sensor durante 12–72 h: cerca de uma a cada 3–4 semanas. */
  faultPerHour: 0.0015,
}

const EPISODES = [
  { metric: 'chlorine', direction: -1, overshoot: [0.3, 0.6] },
  { metric: 'ph', direction: 1, overshoot: [0.2, 0.4] },
  { metric: 'ph', direction: -1, overshoot: [0.15, 0.3] },
  { metric: 'temperature', direction: 1, overshoot: [2, 4] },
]

const SPIKE_SIZES = { ph: [0.6, 1.0], chlorine: [1.0, 1.8], temperature: [5, 9], salinity: [1.0, 2.0] }

const FAULT_KINDS = ['offset', 'stuck', 'drift']
const FAULT_OFFSETS = { ph: [0.4, 0.8], chlorine: [0.6, 1.2], temperature: [3, 6], salinity: [0.8, 1.5] }

function availableMetrics(state) {
  return state.salt ? METRICS : METRICS.filter((metric) => metric !== 'salinity')
}

/** Episódio da água: o alvo passa para fora dos limiares e volta ao ideal quando acaba. */
export function startEpisode(state, thresholds, now, rng, forced = {}) {
  const options = EPISODES.filter((item) => !forced.metric || item.metric === forced.metric)
  const template = pick(rng, options.length > 0 ? options : EPISODES)
  const direction = forced.direction ?? template.direction
  const [low, high] = range(thresholds, template.metric)
  const edge = direction > 0 ? high : low
  const target = clamp(edge + direction * between(rng, ...template.overshoot), VALID_RANGES[template.metric])
  const hours = forced.hours ?? between(rng, 1, 6)
  return { ...state, episode: { metric: template.metric, direction, target, endsAt: now.getTime() + hours * 3_600_000 } }
}

/** Pico: 1 a 2 envios com um valor extremo, para cima ou para baixo (falha momentânea ou pico real). */
export function startSpike(state, rng, forced = {}) {
  const metric = forced.metric ?? pick(rng, availableMetrics(state))
  const direction = forced.direction ?? (rng() < 0.5 ? -1 : 1)
  const size = between(rng, ...SPIKE_SIZES[metric])
  const samples = forced.samples ?? (rng() < 0.6 ? 1 : 2)
  return { ...state, spike: { metric, delta: direction * size, remaining: samples } }
}

/**
 * Avaria do sensor: a água está bem mas o valor enviado não. `offset` soma um desvio fixo, `stuck` repete o
 * último valor, `drift` desvia cada vez mais até ao valor máximo.
 */
export function startFault(state, now, rng, forced = {}) {
  const metric = forced.metric ?? pick(rng, availableMetrics(state))
  const kind = forced.kind ?? pick(rng, FAULT_KINDS)
  const direction = forced.direction ?? (rng() < 0.5 ? -1 : 1)
  const hours = forced.hours ?? between(rng, 12, 72)
  const offset = direction * between(rng, ...FAULT_OFFSETS[metric])
  return {
    ...state,
    fault: { metric, kind, offset, startedAt: now.getTime(), endsAt: now.getTime() + hours * 3_600_000 },
    frozen: kind === 'stuck' ? state.water[metric] : null,
  }
}

// --- Avanço no tempo ---

function stepWater(state, thresholds, now, dtHours, rng) {
  const water = { ...state.water }
  for (const metric of availableMetrics(state)) {
    const { sigma, theta } = DYNAMICS[metric]
    let target =
      metric === 'temperature'
        ? temperatureTarget(thresholds, now)
        : metric === 'salinity'
          ? SALINITY_IDEAL
          : middle(thresholds, metric)
    // Num episódio, o valor aproxima-se mais depressa do alvo fora dos limiares.
    const episode = state.episode?.metric === metric ? state.episode : null
    const pull = episode ? 1.5 : theta
    if (episode) target = episode.target
    // Processo de Ornstein–Uhlenbeck: regressa ao alvo com ruído proporcional a √dt.
    const next = water[metric] + pull * (target - water[metric]) * dtHours + sigma * Math.sqrt(dtHours) * normal(rng)
    water[metric] = clamp(next, VALID_RANGES[metric])
  }
  return water
}

function sensorValue(state, metric, now) {
  let value = state.water[metric]
  const fault = state.fault?.metric === metric ? state.fault : null
  if (fault?.kind === 'offset') value += fault.offset
  if (fault?.kind === 'stuck') value = state.frozen ?? value
  if (fault?.kind === 'drift') {
    // Desvio a crescer: chega ao valor máximo a meio da avaria e mantém-se.
    const progress = Math.min(1, (now.getTime() - fault.startedAt) / ((fault.endsAt - fault.startedAt) / 2))
    value += fault.offset * progress
  }
  if (state.spike?.metric === metric) value += state.spike.delta
  return clamp(value, VALID_RANGES[metric])
}

/**
 * Avança uma piscina até `now` (`dtSeconds` desde o envio anterior) e devolve o novo estado, o documento a
 * gravar e os eventos que começaram ou acabaram (para os registos do container).
 */
export function tick(state, { now, dtSeconds, thresholds, rng, chances = DEFAULT_CHANCES }) {
  const dtHours = Math.max(dtSeconds, 1) / 3600
  const events = []
  let next = { ...state }

  // Fim dos eventos que já passaram.
  if (next.episode && now.getTime() >= next.episode.endsAt) {
    events.push({ type: 'episode_end', metric: next.episode.metric })
    next = { ...next, episode: null }
  }
  if (next.fault && now.getTime() >= next.fault.endsAt) {
    events.push({ type: 'fault_end', metric: next.fault.metric })
    next = { ...next, fault: null, frozen: null }
  }
  if (next.spike && next.spike.remaining <= 0) next = { ...next, spike: null }

  // Eventos novos (no máximo um de cada tipo ao mesmo tempo).
  if (!next.episode && rng() < chances.episodePerHour * dtHours) {
    next = startEpisode(next, thresholds, now, rng)
    events.push({ type: 'episode', ...next.episode })
  }
  if (!next.spike && rng() < chances.spikePerHour * dtHours) {
    next = startSpike(next, rng)
    events.push({ type: 'spike', ...next.spike })
  }
  if (!next.fault && rng() < chances.faultPerHour * dtHours) {
    next = startFault(next, now, rng)
    events.push({ type: 'fault', ...next.fault })
  }

  next = { ...next, water: stepWater(next, thresholds, now, dtHours, rng) }
  const reading = toReading(next, now)
  if (next.spike) next = { ...next, spike: { ...next.spike, remaining: next.spike.remaining - 1 } }
  return { state: next, reading, events }
}

/** Documento `pool_telemetry/{poolId}` (sem o `updated_at`, que é o `serverTimestamp()` da escrita). */
export function toReading(state, now) {
  const reading = { pool_id: state.poolId, client_id: state.clientId, source: 'simulator' }
  for (const metric of METRICS) {
    const field = FIELD_NAMES[metric]
    reading[field] = metric === 'salinity' && !state.salt ? null : round(sensorValue(state, metric, now), DECIMALS[metric])
  }
  return reading
}

// --- Últimas leituras (`recent`) ---

/** Número de leituras guardadas em `recent` (D-22). */
export const RECENT_LIMIT = 10

/** Junta a leitura nova ao início da lista e fica só com as últimas 10 (a hora é a do simulador). */
export function appendRecent(recent, reading, now, limit = RECENT_LIMIT) {
  const entry = { at: now }
  for (const metric of METRICS) entry[FIELD_NAMES[metric]] = reading[FIELD_NAMES[metric]]
  return [entry, ...(recent ?? [])].slice(0, limit)
}

/**
 * Lista `recent` lida do Firestore (ao arrancar), já com `at` como `Date`. Entradas sem hora ou sem valores
 * são ignoradas, para uma lista estragada não parar o simulador.
 */
export function parseRecent(raw, limit = RECENT_LIMIT) {
  if (!Array.isArray(raw)) return []
  return raw
    .map((item) => {
      const at = item?.at?.toDate ? item.at.toDate() : item?.at instanceof Date ? item.at : null
      if (!at || Number.isNaN(at.getTime())) return null
      const entry = { at }
      for (const metric of METRICS) {
        const value = item[FIELD_NAMES[metric]]
        entry[FIELD_NAMES[metric]] = typeof value === 'number' && Number.isFinite(value) ? value : null
      }
      return entry.ph_level === null && entry.chlorine_ppm === null && entry.temperature_c === null ? null : entry
    })
    .filter(Boolean)
    .sort((first, second) => second.at - first.at)
    .slice(0, limit)
}

/** Valores fora dos limiares, para os registos (o dashboard e as apps fazem a sua própria verificação). */
export function outOfRange(reading, thresholds) {
  return ['ph', 'chlorine', 'temperature'].filter((metric) => {
    const value = reading[FIELD_NAMES[metric]]
    const [low, high] = range(thresholds, metric)
    return value < low || value > high
  })
}
