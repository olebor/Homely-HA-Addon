# Homely to MQTT Add-on for Home Assistant 🏠 📡

This Home Assistant add-on allows you to integrate your Homely devices with Home Assistant through MQTT, without needing to modify your Home Assistant OS installation or create separate Docker containers.

## Features

- Automatic discovery and creation of Homely devices in Home Assistant
- Real-time state updates through WebSocket connection
- Warns in the log when Homely sends something the add-on doesn't know
- Easy configuration through the Home Assistant UI
- Supports various Homely devices including:
  - Sensors
  - Alarms (status only)
  - Motion detectors
  - Smart locks, e.g. Yale Doorman (status only)
  - Other Zigbee devices supported by the Homely API

## Prerequisites

- Home Assistant OS installed, on a 64-bit system (`amd64` or `aarch64`)
- MQTT Add-on installed and configured in Home Assistant
- Valid Homely account credentials
- Homely Hub connected and operational

## Installation

1. Add this repository to your Home Assistant Add-on Store:

   ```
    https://github.com/olebor/Homely-HA-Addon
   ```

2. Install the "Homely MQTT Bridge" add-on from the Add-on Store

3. Configure the add-on (see Configuration section below)

4. Start the add-on

## Configuration

Configure the add-on through the Home Assistant UI by setting the following options:

```yaml
HOMELY_USER: "your.email@example.com"
HOMELY_PASSWORD: "your-homely-password"
MQTT_HOST: "core-mosquitto" # The Mosquitto add-on, a host name, or a url such as mqtts://host:8883. Keep the user and password out of it
MQTT_PORT: 1883 # Not used if MQTT_HOST is a url
MQTT_USER: "mqtt-user"
MQTT_PASSWORD: "mqtt-password"
```

## Supported Devices

This add-on supports all devices that are accessible through the Homely API. However, please note the following limitations:

- The integration is read-only (you cannot control devices through Home Assistant)
- Some devices may not be available through the API, including:
  - Alarm Panel
  - Other vendor-specific devices

## Device Discovery

Devices are automatically discovered and created in Home Assistant using MQTT discovery. Each device will appear with appropriate entities based on its capabilities.

## Troubleshooting

### Common Issues

1. Add-on won't start:

   - Verify your Homely credentials
   - Check MQTT connection details
   - Review the add-on logs

2. Devices not appearing:
   - Ensure devices are properly paired with your Homely Hub
   - Check MQTT topics in Home Assistant
   - Verify MQTT discovery is enabled in Home Assistant

### Logs

To view detailed logs:

1. Go to the add-on page in Home Assistant
2. Click on the "Log" tab
3. Look for any error messages or warnings

### The alarm panel is unavailable

The alarm panel is shown as unavailable when the add-on can't tell the current alarm state, so that an old "disarmed" never looks current. This happens when:

- the add-on is stopped or has just started
- the add-on has lost its connection to the MQTT broker
- three polls of Homely in a row have failed (about 15 minutes)
- Homely sends an alarm state the add-on doesn't know

### Messages marked `[API change]`

These mean that Homely sent something the add-on doesn't know, such as a new alarm state or a new kind of sensor. Each one is logged about once a day, and again after a restart. They contain the names of API fields and states, types, and the name of an unknown alarm state, but no other values, user names, ids or codes, so you can paste them into a [GitHub issue](https://github.com/olebor/Homely-HA-Addon/issues). Other log lines have not been cleaned in the same way.

## Contributing

This project is open source! Feel free to contribute by:

- Reporting bugs
- Suggesting features
- Submitting pull requests

## Credits

- This is a fork from [haugeSander/Homely-HA-Addon](https://github.com/haugeSander/Homely-HA-Addon)
- This add-on is based on the [homely-mqtt](https://github.com/yusijs/homely-mqtt/tree/main) project, adapted to work as a Home Assistant add-on.

## License

This project is licensed under the MIT License - see the LICENSE file for details.

## Disclaimer

This is a community project and is not affiliated with Homely or Home Assistant. Use at your own risk.
