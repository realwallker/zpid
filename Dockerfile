FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production DB_PATH=/data/zpid.db
COPY package*.json ./
RUN npm ci --omit=dev
COPY server ./server
COPY public ./public
COPY scripts ./scripts
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://localhost:3000/healthz || exit 1
CMD ["node", "--no-warnings=ExperimentalWarning", "server/index.js"]
