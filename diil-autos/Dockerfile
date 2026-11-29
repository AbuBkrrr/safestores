# DiiL Autos: one container = web app + API + file vault + daily backups.
FROM node:22-bookworm-slim AS web
WORKDIR /app/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npx vite build --outDir /app/public

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORT=4100 DATA_DIR=/data WEB_DIR=/app/public
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server/src ./src
COPY --from=web /app/public ./public
RUN mkdir -p /data /backups && chown -R node:node /data /backups
USER node
EXPOSE 4100
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:4100/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/index.js"]
