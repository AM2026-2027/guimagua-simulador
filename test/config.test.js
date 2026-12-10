import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { effectiveInterval, parseConfig } from '../src/config.js'

describe('configuração', () => {
  it('sem chave e sem modo de ensaio, recusa arrancar', () => {
    const { errors } = parseConfig({})
    assert.equal(errors.length, 1)
    assert.match(errors[0], /GOOGLE_APPLICATION_CREDENTIALS/)
  })

  it('o modo de ensaio não precisa de chave e aceita o argumento --dry-run', () => {
    assert.deepEqual(parseConfig({ DRY_RUN: 'true' }).errors, [])
    assert.equal(parseConfig({}, ['--dry-run']).config.dryRun, true)
  })

  it('usa 5 minutos por omissão e recusa intervalos abaixo de 30 segundos', () => {
    assert.equal(parseConfig({ DRY_RUN: '1' }).config.intervalSeconds, 300)
    const { config, errors } = parseConfig({ DRY_RUN: '1', INTERVAL_SECONDS: '10' })
    assert.equal(config.intervalSeconds, 300)
    assert.match(errors[0], /INTERVAL_SECONDS/)
  })

  it('converte as probabilidades por dia em probabilidades por hora', () => {
    const { config } = parseConfig({ DRY_RUN: '1', SPIKES_PER_POOL_DAY: '2.4' })
    assert.ok(Math.abs(config.chances.spikePerHour - 0.1) < 1e-9)
  })

  it('alarga o intervalo quando as piscinas passariam a quota diária', () => {
    assert.equal(effectiveInterval(10, 300, 15000), 300)
    assert.equal(effectiveInterval(100, 300, 15000), 576)
    assert.equal(effectiveInterval(0, 300, 15000), 300)
  })
})
