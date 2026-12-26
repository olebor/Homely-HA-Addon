ARG BUILD_FROM=ghcr.io/home-assistant/amd64-base:3.19

FROM ${BUILD_FROM} AS build
# The compiler is for sqlite3, which has no ready-made binary for every architecture
RUN apk add --no-cache --repository=https://dl-cdn.alpinelinux.org/alpine/v3.18/main nodejs~=18 npm python3 make g++
WORKDIR /app
COPY rootfs/app/package.json rootfs/app/package-lock.json ./
RUN npm ci
COPY rootfs/app ./
RUN npm run build && npm prune --omit=dev

FROM ${BUILD_FROM}
RUN apk add --no-cache --repository=https://dl-cdn.alpinelinux.org/alpine/v3.18/main nodejs~=18
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/config ./config
COPY --from=build /app/dist ./dist
COPY run.sh /
RUN chmod a+x /run.sh

CMD ["/run.sh"]
