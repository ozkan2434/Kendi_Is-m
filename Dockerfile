# Tam imaj git içerir; geliştirici ajan ayrı çalışma kopyası için git kullanır.
FROM node:22-bookworm
RUN git config --system --add safe.directory '*'
WORKDIR /app
RUN chown node:node /app
USER node
COPY --chown=node:node package.json package-lock.json ./
RUN PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci
COPY --chown=node:node . .
CMD ["node", "apps/teklifkur/src/server.ts"]
