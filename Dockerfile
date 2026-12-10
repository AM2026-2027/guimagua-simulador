# Simulador de telemetria (D-22): Node 22, só as dependências de produção, a correr sem privilégios.
FROM node:22-alpine

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src

# A chave da conta de serviço e os cenários chegam por volumes (docker-compose.yml), nunca na imagem.
RUN mkdir -p /app/scenarios && chown node:node /app/scenarios
USER node

CMD ["node", "src/index.js"]
