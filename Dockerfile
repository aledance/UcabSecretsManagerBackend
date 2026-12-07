FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production

COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY . .

# Render inyecta PORT (por defecto 10000); server.js hace fallback a 8080.
ENV PORT=8080
EXPOSE 8080

USER node
CMD ["node", "server.js"]
