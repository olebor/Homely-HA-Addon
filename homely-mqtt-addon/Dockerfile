# Not through BUILD_FROM: older Supervisors pass their own value for it, and
# newer ones none
FROM ghcr.io/home-assistant/base:3.24-2026.11.1 AS base
RUN apk add --no-cache nodejs~=24

FROM base AS build
RUN apk add --no-cache npm
WORKDIR /app
COPY rootfs/app/package.json rootfs/app/package-lock.json ./
# Needs no compiler: sqlite3 has ready-made binaries for amd64 and aarch64
RUN npm ci
COPY rootfs/app ./
RUN npm run build && npm prune --omit=dev

FROM base
# DEP0170 logs the whole MQTT_HOST, also a password in it, if its port isn't valid.
# Autoselection gives an address only 250 ms, and hides why connecting failed
ENV NODE_OPTIONS="--disable-warning=DEP0170 --no-network-family-autoselection"
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/config ./config
COPY --from=build /app/dist ./dist
COPY run.sh /
RUN chmod a+x /run.sh

CMD ["/run.sh"]
