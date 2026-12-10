/**
 * Configuração por variáveis de ambiente (ver `.env.example`). Função pura: recebe o `env` e os argumentos,
 * devolve a configuração e a lista de erros, para o arranque falhar com uma mensagem clara.
 */

const DEFAULTS = {
  intervalSeconds: 300,
  poolsRefreshMinutes: 60,
  maxWritesPerDay: 15000,
  episodesPerPoolDay: 0.43,
  spikesPerPoolDay: 0.72,
  faultsPerPoolDay: 0.036,
  scenariosFile: './scenarios/forced.json',
}

export const MIN_INTERVAL_SECONDS = 30
const MIN_POOLS_REFRESH_MINUTES = 5

function number(env, name, fallback, errors, { min = 0 } = {}) {
  const raw = env[name]
  if (raw === undefined || raw === '') return fallback
  const value = Number(raw)
  if (!Number.isFinite(value) || value < min) {
    errors.push(`${name} tem de ser um número maior ou igual a ${min} (recebido: "${raw}").`)
    return fallback
  }
  return value
}

function flag(value) {
  return ['1', 'true', 'yes', 'sim'].includes(String(value ?? '').trim().toLowerCase())
}

export function parseConfig(env = {}, argv = []) {
  const errors = []
  const dryRun = flag(env.DRY_RUN) || argv.includes('--dry-run')
  const config = {
    dryRun,
    /** `--once`: faz um só envio e termina (para experimentar). */
    once: argv.includes('--once'),
    projectId: env.FIREBASE_PROJECT_ID || undefined,
    credentialsFile: env.GOOGLE_APPLICATION_CREDENTIALS || null,
    intervalSeconds: number(env, 'INTERVAL_SECONDS', DEFAULTS.intervalSeconds, errors, { min: MIN_INTERVAL_SECONDS }),
    poolsRefreshMinutes: number(env, 'POOLS_REFRESH_MINUTES', DEFAULTS.poolsRefreshMinutes, errors, {
      min: MIN_POOLS_REFRESH_MINUTES,
    }),
    maxWritesPerDay: number(env, 'MAX_WRITES_PER_DAY', DEFAULTS.maxWritesPerDay, errors, { min: 1 }),
    chances: {
      episodePerHour: number(env, 'EPISODES_PER_POOL_DAY', DEFAULTS.episodesPerPoolDay, errors) / 24,
      spikePerHour: number(env, 'SPIKES_PER_POOL_DAY', DEFAULTS.spikesPerPoolDay, errors) / 24,
      faultPerHour: number(env, 'FAULTS_PER_POOL_DAY', DEFAULTS.faultsPerPoolDay, errors) / 24,
    },
    scenariosFile: env.SCENARIOS_FILE || DEFAULTS.scenariosFile,
  }
  if (!dryRun && !config.credentialsFile) {
    errors.push(
      'Falta GOOGLE_APPLICATION_CREDENTIALS (caminho da chave da conta de serviço). Para experimentar sem Firebase, use DRY_RUN=true.',
    )
  }
  return { config, errors }
}

/**
 * Intervalo efetivo para caber nas quotas (D-14, D-22): com muitas piscinas, o intervalo alarga para que
 * piscinas × envios por dia não passe de `maxWritesPerDay`.
 */
export function effectiveInterval(poolCount, intervalSeconds, maxWritesPerDay) {
  if (poolCount <= 0) return intervalSeconds
  return Math.max(intervalSeconds, Math.ceil((86400 * poolCount) / maxWritesPerDay))
}
