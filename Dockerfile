FROM node:24-alpine
WORKDIR /app
COPY package.json ./
# Zero npm dependencies, so no install step is needed.
COPY server.js ./
COPY src ./src
COPY public ./public
COPY scripts ./scripts
RUN mkdir -p /app/data && chown -R node:node /app
USER node
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0 DB_PATH=/app/data/store.db
EXPOSE 3000
VOLUME ["/app/data"]
CMD ["node", "server.js"]
