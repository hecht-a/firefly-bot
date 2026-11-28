# --- Dépendances complètes + build ------------------------------------------
FROM node:26-alpine AS build
RUN apk add --no-cache python3 make g++ \
 && npm install -g pnpm@12.23.0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN node ace build

# --- Dépendances de production seules ---------------------------------------
FROM node:26-alpine AS prod-deps
RUN apk add --no-cache python3 make g++ \
 && npm install -g pnpm@12.23.0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --prod

# --- Image d'exécution ------------------------------------------------------
FROM node:26-alpine AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3333 \
    TZ=Europe/Paris
RUN apk add --no-cache tzdata wget
WORKDIR /app
COPY --from=build --chown=node:node /app/build ./
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node docker/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN mkdir -p /app/data && chown node:node /app/data && chmod +x /usr/local/bin/entrypoint.sh
USER node
EXPOSE 3333
VOLUME ["/app/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3333/health >/dev/null || exit 1
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
CMD ["node", "bin/server.js"]
