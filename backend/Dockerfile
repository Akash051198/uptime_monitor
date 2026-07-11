# ---- Stage 1: build ----
# Compiles better-sqlite3's native binding. Needs the full build toolchain,
# but none of this stage ends up in the final image.
FROM node:20-alpine AS build

RUN apk add --no-cache python3 make g++

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev

COPY . .

# ---- Stage 2: runtime ----
# Same Alpine/musl base as the build stage (required so the compiled native
# binding is compatible), but with zero build tools — just the app and its
# already-built node_modules.
FROM node:20-alpine

WORKDIR /app

COPY --from=build /app ./

RUN mkdir -p /data
VOLUME ["/data"]

EXPOSE 4000

CMD ["node", "server.js"]
