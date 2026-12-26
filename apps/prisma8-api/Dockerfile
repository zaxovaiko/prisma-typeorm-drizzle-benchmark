FROM node:24-alpine AS build
WORKDIR /app
COPY package.json ./
RUN npm install
COPY prisma.config.ts tsconfig.json nest-cli.json ./
COPY src ./src
RUN npx prisma contract emit
RUN npm run build
RUN npm prune --omit=dev

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
EXPOSE 3004
CMD ["node", "dist/main.js"]
