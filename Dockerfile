# syntax=docker/dockerfile:1.14
FROM node:24-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci
COPY index.html vite.config.ts tsconfig.json ./
COPY public ./public
COPY src ./src
RUN npm run build

FROM node:24-alpine
ENV NODE_ENV=production PORT=5000
WORKDIR /app

COPY --chmod=644 package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --chmod=644 server.ts ./
COPY --chmod=u=rwX,go=rX engine ./engine
COPY --chmod=u=rwX,go=rX security ./security
COPY --from=build --chmod=u=rwX,go=rX /app/dist ./dist

RUN mkdir /app/runs && chown -R node:node /app/runs
USER node
EXPOSE 5000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:5000/api/readyz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["./node_modules/.bin/tsx", "server.ts"]
