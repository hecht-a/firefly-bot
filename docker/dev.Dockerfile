# Image de développement : Node 26 + pnpm, outils de build pour better-sqlite3
FROM node:26-alpine
RUN apk add --no-cache python3 make g++ git \
 && npm install -g pnpm@12.23.0
WORKDIR /app
USER node
