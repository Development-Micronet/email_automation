FROM node:24-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json prisma.config.js ./
COPY prisma ./prisma
COPY src ./src
RUN npm ci
COPY scripts ./scripts
COPY public ./public
CMD ["node", "--no-warnings", "src/server.js"]
