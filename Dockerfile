FROM node:22-alpine
WORKDIR /app
# No dependencies to install: the server uses only Node's built-in modules.
COPY server.js ./
COPY public ./public
# Settings live in /data (config.json), so the image itself never changes and can run read-only.
ENV CONFIG=/data/config.json PORT=8190
VOLUME /data
EXPOSE 8190
HEALTHCHECK --interval=60s --timeout=5s --retries=3 CMD wget -qO- http://127.0.0.1:8190/health || exit 1
CMD ["node", "server.js"]
