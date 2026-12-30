FROM node:22-alpine
RUN apk add --no-cache openssl

EXPOSE 3000

WORKDIR /app

ENV NODE_ENV=production

COPY package.json package-lock.json* ./

RUN npm ci --omit=dev && npm cache clean --force

COPY . .

RUN npm run build

# docker-start writes to these: the SQLite file sits beside the schema, and `prisma generate`
# rewrites the client.
RUN chown -R node:node prisma node_modules/prisma node_modules/.prisma node_modules/@prisma
USER node

CMD ["npm", "run", "docker-start"]
