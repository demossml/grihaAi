# Griha AI runtime image (Node 22 + built monorepo).
# One image serves many isolated client instances; each instance mounts its
# own volume at /data (GRISH_AI_HOME=/data).
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json turbo.json ./
COPY apps ./apps
COPY packages ./packages
RUN npm ci --no-audit --no-fund && npm run build

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    GRISH_AI_HOME=/data \
    GRIHA_OBS=1
WORKDIR /app
COPY --from=build /app /app
RUN useradd -m -u 10001 griha && mkdir -p /data && chown -R griha:griha /data
USER griha
VOLUME ["/data"]
WORKDIR /app/apps/agent
CMD ["node", "--import", "tsx", "src/bot.ts"]

# API + PWA (secretary) runtime target (R-12):
#   podman build --target runtime-api -t localhost/griha-api:latest .
# Serves the PWA + /api/app on PORT (default 8787) with /ready as the gate.
FROM runtime AS runtime-api
EXPOSE 8787
WORKDIR /app/apps/api
CMD ["node", "--import", "tsx", "src/index.ts"]
