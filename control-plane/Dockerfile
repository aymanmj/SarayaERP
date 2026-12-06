FROM node:24-slim

WORKDIR /app

COPY package.json ./
COPY src ./src
COPY public ./public

RUN mkdir -p /app/data/keys && chown -R node:node /app

USER node

EXPOSE 4100

ENV NODE_ENV=production \
    PORT=4100 \
    HOST=0.0.0.0 \
    CONTROL_PLANE_DATA_DIR=/app/data

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4100/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/server.cjs"]
