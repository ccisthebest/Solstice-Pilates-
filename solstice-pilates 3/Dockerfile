FROM node:22-alpine

WORKDIR /app

# Install dependencies first so this layer is cached unless package.json changes.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY . .

# data.sqlite lives here — mount a volume at this path (see docker-compose.yml)
# so bookings/orders survive container restarts and image rebuilds.
VOLUME ["/app/data"]
ENV DB_PATH=/app/data/data.sqlite

EXPOSE 3000
CMD ["node", "server.js"]
