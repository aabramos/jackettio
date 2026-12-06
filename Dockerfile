FROM node:24-slim

RUN mkdir -p /home/node/app && chown -R node:node /home/node/app \
  && mkdir -p /data && chown -R node:node /data

WORKDIR /home/node/app

COPY --chown=node:node package*.json ./
# Local replacement of a dependency (see package.json overrides)
COPY --chown=node:node shims ./shims

USER node

RUN npm ci --omit=dev

COPY --chown=node:node ./src ./src

EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 4000) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD [ "node", "src/index.js" ]
