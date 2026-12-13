# Production Dockerfile for AI SIP Voice Agent
# Uses Node.js 22 LTS (native TypeScript execution + zero native VoIP build deps)
FROM node:22-alpine AS builder

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .
RUN npm run build

FROM node:22-alpine AS runner

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000

COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server.ts ./server.ts
COPY --from=builder /app/src/server ./src/server
COPY --from=builder /app/src/shared ./src/shared
COPY --from=builder /app/tsconfig.json ./tsconfig.json

RUN mkdir -p /app/data

# HTTP/WS dashboard (3000/tcp), SIP signaling (5060/udp+tcp), RTP media (10000-10100/udp)
EXPOSE 3000/tcp
EXPOSE 5060/udp
EXPOSE 5060/tcp
EXPOSE 10000-10100/udp

CMD ["node", "server.ts"]
