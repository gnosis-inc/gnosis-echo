# npm run bundle の dist/index.js だけを入れる（依存は同梱済み）。COPY だけなので、どの CPU からでも amd64 を作れる
FROM node:22-slim
# 限定版は --build-arg TELEMETRY_BUNDLE=dist/usage-only.js で明示する
ARG TELEMETRY_BUNDLE=dist/index.js
COPY ${TELEMETRY_BUNDLE} /app/index.js
USER node
CMD ["node", "/app/index.js"]
