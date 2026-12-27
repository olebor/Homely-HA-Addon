# Homely MQTT Bridge for Home Assistant

[![Release][release-badge]][releases]
[![CI][ci-badge]][ci]
![Supports aarch64][aarch64-badge]
![Supports amd64][amd64-badge]
[![License][license-badge]](LICENSE)

A Home Assistant add-on that brings your [Homely](https://www.homely.no) alarm and sensors into Home Assistant. It reads their states from the Homely cloud and publishes them to MQTT, where Home Assistant discovers them on its own.

> [!NOTE]
> This is a community project. It isn't made or supported by Homely or by Home Assistant.

[![Add the repository to your Home Assistant][add-repo-badge]][add-repo]

## Features

- **Alarm panel** that follows your Homely alarm: disarmed, armed (away, night or partly), arming, pending and triggered
- **Sensors** for doors and windows, motion, smoke, flood, tamper and temperature
- **Locks** such as Yale Doorman, with locked/unlocked, the last lock event and, if the lock sends it, door open/closed, problems and settings
- **Energy** from the HAN plug: consumption, production and demand (not tested yet)
- **Diagnostics**: low or defect battery, battery voltage and signal strength
- **Live updates** over Homely's websocket, with a full poll about once an hour, and every 5 minutes when the websocket is down
- **Doesn't keep showing an old alarm state**: the panel turns unavailable when the add-on can't confirm the state
- **Careful logging**: no passwords or tokens, and lines marked `[API change]`, safe to share, when Homely sends something new

The add-on can only read: it can't arm or disarm the alarm, or control devices. See the [documentation](homely-mqtt-addon/DOCS.md) for the details.

## Installation

1. Click the button above. Or open the add-on store in Home Assistant (called the app store since Home Assistant 2026.2), choose **⋮ → Repositories** and add `https://github.com/olebor/Homely-HA-Addon`.
2. Install **Homely MQTT Bridge**.
3. On the **Configuration** tab, enter your Homely login and your MQTT broker.
4. Start the add-on. Your devices show up under **Settings → Devices & services → MQTT**.

You need a 64-bit system (`amd64` or `aarch64`), an MQTT broker such as the Mosquitto add-on, and the MQTT integration in Home Assistant.

## Documentation

See the [documentation](homely-mqtt-addon/DOCS.md) for configuration, entities, alarm states and troubleshooting. You can also find it on the add-on's **Documentation** tab in Home Assistant.

What changed in each version is in the [changelog](homely-mqtt-addon/CHANGELOG.md).

## Support

Found a bug, or does Homely send something the add-on doesn't know? [Open an issue][issues]. Lines marked `[API change]` in the log are safe to paste. Check other lines for private details first.

## Credits

Forked from [haugeSander/Homely-HA-Addon](https://github.com/haugeSander/Homely-HA-Addon), and based on [yusijs/homely-mqtt](https://github.com/yusijs/homely-mqtt).

## License

[MIT](LICENSE)

[release-badge]: https://img.shields.io/github/v/release/olebor/Homely-HA-Addon
[releases]: https://github.com/olebor/Homely-HA-Addon/releases
[ci-badge]: https://github.com/olebor/Homely-HA-Addon/actions/workflows/ci.yml/badge.svg?branch=main
[ci]: https://github.com/olebor/Homely-HA-Addon/actions/workflows/ci.yml
[aarch64-badge]: https://img.shields.io/badge/aarch64-yes-green
[amd64-badge]: https://img.shields.io/badge/amd64-yes-green
[license-badge]: https://img.shields.io/github/license/olebor/Homely-HA-Addon
[add-repo-badge]: https://my.home-assistant.io/badges/supervisor_add_addon_repository.svg
[add-repo]: https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2Folebor%2FHomely-HA-Addon
[issues]: https://github.com/olebor/Homely-HA-Addon/issues
