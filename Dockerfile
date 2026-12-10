# syntax=docker/dockerfile:1
# Imagen de producción de PagaLaGasofa. La construye GitHub Actions (.github/workflows/docker.yml)
# y Coolify solo la descarga y la arranca.
ARG NODE_VERSION=24

FROM node:${NODE_VERSION}-slim AS build
WORKDIR /app
ENV CI=true NEXT_TELEMETRY_DISABLED=1
# Misma versión de pnpm que declara package.json (packageManager).
RUN npm install -g pnpm@12.14.0

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# El postinstall del proyecto ejecuta scripts/copy-maplibre-worker.mjs.
COPY scripts ./scripts
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile

# Las variables NEXT_PUBLIC_* las incrusta Next en el cliente al compilar: tienen que llegar como build args.
# Son valores públicos. Los secretos (DATABASE_URL, CRON_SECRET, Mailjet, VAPID_PRIVATE_KEY) NO entran en la imagen:
# se inyectan en tiempo de ejecución desde Coolify.
ARG NEXT_PUBLIC_SITE_URL
ARG NEXT_PUBLIC_SUPABASE_URL
ARG NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
ARG NEXT_PUBLIC_VAPID_PUBLIC_KEY
ENV NEXT_PUBLIC_SITE_URL=$NEXT_PUBLIC_SITE_URL \
    NEXT_PUBLIC_SUPABASE_URL=$NEXT_PUBLIC_SUPABASE_URL \
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=$NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY \
    NEXT_PUBLIC_VAPID_PUBLIC_KEY=$NEXT_PUBLIC_VAPID_PUBLIC_KEY

COPY . .
RUN --mount=type=cache,id=next-cache,target=/app/.next/cache pnpm run build

FROM node:${NODE_VERSION}-slim AS runtime
WORKDIR /app
# curl y wget: los usan los healthchecks de Coolify dentro del contenedor.
RUN apt-get update && apt-get install -y --no-install-recommends curl wget libatomic1 \
    && rm -rf /var/lib/apt/lists/* \
    && npm install -g pnpm@12.14.0
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build /app ./
EXPOSE 3000
CMD ["pnpm", "run", "start"]
