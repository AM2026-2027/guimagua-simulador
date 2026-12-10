import { readFile, stat } from 'node:fs/promises'
import { parseConfig } from './config.js'
import { createDryRunStore, createFirestoreStore } from './firestore.js'
import { parseScenarios } from './scenarios.js'
import { createSimulator } from './simulator.js'

/**
 * Simulador de telemetria (D-22): a cada envio escreve `pool_telemetry/{poolId}` para todas as piscinas
 * ativas. Corre sem parar (Docker com `restart: unless-stopped`) e termina de forma limpa com SIGTERM/SIGINT.
 */

const METRIC_LABELS = { ph: 'pH', chlorine: 'cloro', temperature: 'temperatura', salinity: 'salinidade' }
const FAULT_LABELS = { offset: 'desvio fixo', stuck: 'valor parado', drift: 'desvio a crescer' }

function log(message) {
  console.log(`${new Date().toISOString()} ${message}`)
}

function describe(event) {
  const metric = METRIC_LABELS[event.metric] ?? event.metric
  if (event.type === 'episode') return `episódio na água: ${metric} ${event.direction > 0 ? 'a subir' : 'a descer'}`
  if (event.type === 'episode_end') return `fim do episódio (${metric})`
  if (event.type === 'spike') return `pico de ${metric} (${event.delta > 0 ? 'alto' : 'baixo'}, ${event.remaining} envio(s))`
  if (event.type === 'fault') return `AVARIA SIMULADA do sensor de ${metric} (${FAULT_LABELS[event.kind]})`
  if (event.type === 'fault_end') return `fim da avaria do sensor de ${metric}`
  if (event.type === 'out_of_range') return `fora dos limiares: ${event.metrics.map((item) => METRIC_LABELS[item]).join(', ')}`
  return event.type
}

async function loadScenarios(file, cache) {
  try {
    const info = await stat(file)
    if (cache.mtimeMs === info.mtimeMs) return cache.scenarios
    const { scenarios, errors } = parseScenarios(await readFile(file, 'utf8'))
    errors.forEach((error) => log(`Aviso: ${error}`))
    cache.mtimeMs = info.mtimeMs
    cache.scenarios = scenarios
    return scenarios
  } catch (error) {
    if (error.code !== 'ENOENT') log(`Aviso: não foi possível ler ${file} (${error.message}).`)
    return []
  }
}

async function main() {
  const { config, errors } = parseConfig(process.env, process.argv.slice(2))
  if (errors.length > 0) {
    errors.forEach((error) => console.error(`Erro de configuração: ${error}`))
    process.exit(1)
  }

  const store = config.dryRun ? createDryRunStore() : createFirestoreStore({ projectId: config.projectId })
  const simulator = createSimulator(config)
  const scenarioCache = { mtimeMs: null, scenarios: [] }
  let running = true
  let timer = null
  let nextRefresh = 0

  const stop = (signal) => {
    log(`${signal} recebido: a terminar.`)
    running = false
    clearTimeout(timer)
  }
  process.on('SIGTERM', () => stop('SIGTERM'))
  process.on('SIGINT', () => stop('SIGINT'))

  log(`Simulador de telemetria a arrancar${config.dryRun ? ' em modo de ensaio (sem escritas no Firestore)' : ''}.`)

  async function loop() {
    const now = new Date()
    try {
      if (now.getTime() >= nextRefresh) {
        const [pools, thresholds] = await Promise.all([store.listActivePools(), store.getThresholds()])
        const previousRecent = await store.getRecent(simulator.unknownPoolIds(pools))
        simulator.setPools(pools, thresholds, now, previousRecent)
        nextRefresh = now.getTime() + config.poolsRefreshMinutes * 60_000
        log(`${simulator.size} piscina(s) ativa(s); envio a cada ${simulator.interval()} s.`)
        if (simulator.interval() > config.intervalSeconds) {
          log(`Aviso: o intervalo foi alargado para caber em ${config.maxWritesPerDay} escritas por dia.`)
        }
      }
      const scenarios = await loadScenarios(config.scenariosFile, scenarioCache)
      simulator.applyScenarios(scenarios, now).forEach(log)

      const { readings, events } = simulator.step(now)
      if (readings.length > 0) await store.writeTelemetry(readings)
      events.forEach((event) => log(`Piscina ${event.poolId}: ${describe(event)}.`))
      log(`Envio concluído: ${readings.length} piscina(s).`)
    } catch (error) {
      // Uma falha (ex.: sem rede) não para o simulador: tenta de novo no envio seguinte.
      log(`Erro no envio: ${error.message}`)
    }
    if (running && !config.once) timer = setTimeout(loop, simulator.interval() * 1000)
  }

  await loop()
}

main()
