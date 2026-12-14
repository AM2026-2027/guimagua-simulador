# Guimágua — simulador de telemetria

Enquanto não houver sensores nas piscinas, este container gera valores em tempo real para o dashboard do backoffice (RF-WEB05), para a App Cliente (RF-CLI01) e para a comparação com o sensor na App Guimágua. Decisão **D-22**, no repositório do backoffice (`docs/decisoes.md`); a coleção `pool_telemetry` está em `docs/modelo-dados.md`. A documentação do simulador (configuração, cenários, registos, testes) está em [`docs/07-simulador/`](https://github.com/AM2026-2027/guimagua-web-backoffice/tree/main/docs/07-simulador) e a arquitetura em [`docs/02-arquitetura/simulador.md`](https://github.com/AM2026-2027/guimagua-web-backoffice/blob/main/docs/02-arquitetura/simulador.md).

## O que faz

- A cada envio (**5 minutos** por omissão), escreve `pool_telemetry/{poolId}` para cada piscina ativa (`pools.is_active`), com `ph_level`, `chlorine_ppm`, `temperature_c`, `salinity_gl` (só nas piscinas de sal), `source: 'simulator'` e `updated_at`.
- O mesmo documento guarda também as **últimas 10 leituras** (`recent`, com a hora de cada envio), para o backoffice mostrar algum registo do sensor sem escritas a mais. Ao arrancar, o simulador lê a lista já gravada de cada piscina, para não a perder.
- Os valores variam devagar à volta do meio dos limiares de `settings/alert_thresholds` e nunca saem dos intervalos válidos do dicionário de dados. A temperatura segue o ciclo do dia (hora de Lisboa).
- De vez em quando acontecem eventos, para o sistema detetar anomalias:

| Evento | O que é | Frequência média por piscina |
|---|---|---|
| Episódio na água | A água sai dos limiares durante 1–6 h (cloro a descer, pH a subir ou a descer, água quente) | ~1 a cada 2–3 dias |
| Pico | 1 ou 2 envios com um valor extremo, alto ou baixo | ~1 a cada 1–2 dias |
| Avaria do sensor | Durante 12–72 h o sensor envia um valor errado (desvio fixo, valor parado ou desvio a crescer), com a água bem | ~1 a cada 3–4 semanas |

- Numa avaria do sensor, a leitura manual do técnico não bate certo com a telemetria: é isso que a comparação na App Guimágua e no backoffice deve detetar.
- Os eventos aparecem nos registos do container (ex.: `Piscina abc: AVARIA SIMULADA do sensor de pH (desvio fixo).`), para se saber o que foi simulado.
- Os dados simulados **nunca** entram em `pool_readings` (leituras dos técnicos).

## Experimentar sem Firebase (modo de ensaio)

Precisa só do Node 22 ou mais recente:

```powershell
npm ci
node src/index.js --dry-run --once
```

Mostra no terminal os documentos que seriam gravados para três piscinas de exemplo. Sem `--once`, continua a correr (Ctrl+C para parar; `INTERVAL_SECONDS=30` para ver mais depressa).

## Correr a sério (Docker)

1. **Docker Desktop** (precisa do WSL 2): `winget install Docker.DockerDesktop`.
2. **Conta de serviço** (só o product owner, na consola do Google Cloud do projeto `guimagua-app`):
   - *IAM e administração › Contas de serviço › Criar*: nome `guimagua-simulador`;
   - função **Cloud Datastore User** (só acesso ao Firestore; nada mais);
   - *Chaves › Adicionar chave › JSON*: guardar o ficheiro como `secrets/service-account.json` nesta pasta.
   - **A chave nunca vai para o Git nem para o chat.** A pasta `secrets/` está no `.gitignore` e no `.dockerignore`.
3. Copiar `.env.example` para `.env` e ajustar, se for preciso.
4. Arrancar e ver os registos:

```powershell
docker compose up -d --build
```

```powershell
docker compose logs -f simulador
```

5. Parar: `docker compose down`. Com `restart: unless-stopped`, o container volta a arrancar sozinho quando o Docker arranca.

## Cenários forçados (demonstrações)

Para provocar um evento numa piscina concreta, sem esperar pelo acaso, criar `scenarios/forced.json` (copiar de `scenarios/example.json`) com o id da piscina. O simulador lê o ficheiro a cada envio e aplica cada entrada uma só vez (pelo `id`; para repetir, usar um `id` novo).

| Campo | Valores |
|---|---|
| `id` | Texto único |
| `pool_id` | Id da piscina (documento de `pools`) |
| `type` | `episode` (água), `spike` (pico) ou `fault` (avaria do sensor) |
| `metric` | `ph`, `chlorine`, `temperature` ou `salinity` (opcional) |
| `direction` | `up` ou `down` (opcional) |
| `kind` | Só nas avarias: `offset`, `stuck` ou `drift` (opcional) |
| `hours` | Duração do episódio ou da avaria (opcional) |
| `samples` | Só nos picos: número de envios (opcional) |

## Quotas (D-14, D-22)

Cada envio é uma escrita por piscina: 288 por dia a 5 minutos. O simulador alarga o intervalo sozinho para não passar de `MAX_WRITES_PER_DAY` (15 000 por omissão; a quota grátis é de 20 000 e o resto fica para as apps). Cada ecrã aberto com a telemetria conta uma leitura por envio.

## Onde corre

- Nesta fase, num PC da equipa com o Docker Desktop.
- Para estar sempre ligado: uma VM `e2-micro` do nível gratuito do Google Cloud (regiões `us-west1`, `us-central1` ou `us-east1`), com o Docker instalado e esta pasta copiada. O Cloud Run não serve, porque um processo sempre ligado obriga a pagar uma instância mínima.

## Desenvolvimento

- `npm test`: testes (`node:test`, sem dependências extra).
- Estrutura: `src/model.js` (lógica pura), `src/simulator.js` (estado das piscinas), `src/scenarios.js`, `src/config.js`, `src/firestore.js` (único ficheiro que importa o `firebase-admin`), `src/index.js` (ciclo principal).
- Fluxo Git: `feat/*` → PR para a `main` com a CI verde (job `lint-build`: testes, uma volta em modo de ensaio e build da imagem).
