FROM node:24-bookworm-slim AS build
WORKDIR /app
ENV NX_DAEMON=false NX_NO_CLOUD=true NG_CLI_ANALYTICS=false
COPY . .
RUN --mount=type=cache,target=/root/.npm npm ci --no-fund --no-audit \
    && npm run build \
    && npm prune --omit=dev --ignore-scripts --no-fund --no-audit \
    && mkdir -p /out/libs/db /out/media \
    && cp -r libs/db/migrations /out/libs/db/ \
    && mv package.json node_modules dist /out/

FROM node:24-bookworm-slim
WORKDIR /app
ARG PORT=4316
ENV NODE_ENV=production PORT=${PORT}
COPY --from=build --chown=node:node /out/ ./
USER node
EXPOSE ${PORT}
CMD ["node", "dist/server/apps/api/src/main.js"]
