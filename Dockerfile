FROM node:22.16-bookworm-slim
WORKDIR /app
COPY . .
RUN npm ci
USER node
CMD ["node","--import","tsx","apps/control/src/index.ts"]
