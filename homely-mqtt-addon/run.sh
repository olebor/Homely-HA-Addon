#!/usr/bin/with-contenv bashio

# Export environment variables from Home Assistant config
export HOMELY_USER="$(bashio::config 'HOMELY_USER')"
export HOMELY_PASSWORD="$(bashio::config 'HOMELY_PASSWORD')"
export MQTT_HOST="$(bashio::config 'MQTT_HOST')"
export MQTT_PORT="$(bashio::config 'MQTT_PORT')"
export MQTT_USER="$(bashio::config 'MQTT_USER')"
export MQTT_PASSWORD="$(bashio::config 'MQTT_PASSWORD')"

for name in HOMELY_USER HOMELY_PASSWORD MQTT_HOST; do
    if bashio::var.is_empty "${!name}"; then
        bashio::exit.nok "The option ${name} is empty. Set it on the Configuration tab."
    fi
done

# Log environment variables for debugging (excluding passwords, also in a url)
bashio::log.info "MQTT_HOST: $(sed -E 's#^([A-Za-z][A-Za-z0-9+.-]*://)?.*@#\1#' <<< "${MQTT_HOST}")"
bashio::log.info "MQTT_PORT: ${MQTT_PORT}"
bashio::log.info "Starting Homely MQTT Bridge..."

cd /app || exit 1
# exec, so that no shell is left waiting around the bridge
exec node dist/index.js
