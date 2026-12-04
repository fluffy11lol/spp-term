# Multi-stage Dockerfile for UptimePulse Monitoring Platform
FROM node:22-alpine AS builder

WORKDIR /app

# Copy package files and install dependencies
COPY backend/package*.json backend/tsconfig.json ./
RUN npm ci

# Copy source code and build TypeScript
COPY backend/src/ ./src/
RUN npm run build

# Production runtime stage
FROM node:22-alpine AS runner

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3001

COPY backend/package*.json ./
RUN npm ci --omit=dev

# Copy compiled JavaScript and frontend assets
COPY --from=builder /app/dist ./dist
COPY frontend/public ./public

EXPOSE 3001

CMD ["node", "dist/server.js"]
