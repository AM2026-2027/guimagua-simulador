# Guimágua — simulador de telemetria: regras de engenharia

Regras para qualquer agente de IA e para qualquer pessoa que trabalhe neste repositório.

- **Contexto:** decisão D-22 e coleção `pool_telemetry` no repositório do backoffice (`AM2026-2027/guimagua-web-backoffice`, `docs/decisoes.md` e `docs/modelo-dados.md`); a documentação do simulador está em `docs/07-simulador/` e `docs/02-arquitetura/simulador.md`. Em caso de dúvida, a documentação do backoffice prevalece.
- **Segurança:**
  - nunca ler, mostrar, pedir nem commitar a chave da conta de serviço (`secrets/`), o `.env` ou qualquer token;
  - nunca publicar regras do Firestore (D-13);
  - nunca escrever fora de `pool_telemetry`; em particular, nunca em `pool_readings`.
- **Quotas (D-14):** sem Cloud Functions; o intervalo mínimo é 30 s e o total de escritas por dia tem teto (`MAX_WRITES_PER_DAY`).
- **Camadas:** só `src/firestore.js` importa `firebase-admin`; `src/model.js` é lógica pura (o relógio e o gerador aleatório chegam por parâmetro) e tem testes.
- **Idioma:** código em inglês; comentários, registos e documentação em PT-PT.
- **Fluxo Git:** nunca trabalhar diretamente na `main`; `feat/*` → PR para a `main` → merge (squash) com a CI verde. Dependências novas só com aprovação explícita.
- **Provar:** `npm test` e `node src/index.js --dry-run --once`, e mostrar o resultado real.
