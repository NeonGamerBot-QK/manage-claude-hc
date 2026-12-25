FROM oven/bun:1

WORKDIR /app

# Install dependencies first so this layer is cached until the lockfile changes.
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY . .

# The dashboard must listen on all interfaces to be reachable through the published port.
ENV NODE_ENV=production \
  DASH_HOST=0.0.0.0 \
  DASH_PORT=3100

RUN chown -R bun:bun /app
USER bun

EXPOSE 3100
CMD ["bun", "start.ts"]
