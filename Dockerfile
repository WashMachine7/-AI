FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000

COPY package.json server.js ./
COPY src ./src
COPY public ./public
COPY data/catalog.json data/demo-offers.json ./data/
RUN mkdir -p /app/storage && node -e "require('fs').writeFileSync('/app/storage/offers.json', '[]')" && chown -R node:node /app
ENV OFFERS_FILE=/app/storage/offers.json

USER node
EXPOSE 3000
CMD ["node", "server.js"]
