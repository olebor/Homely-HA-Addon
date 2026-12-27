# Homely MQTT Bridge

This add-on reads your Homely alarm and sensors from the Homely cloud and publishes them to MQTT. Home Assistant then creates the devices and entities on its own, through MQTT discovery.

The add-on can only read. Homely's API can't arm or disarm the alarm, or control devices.

This is a community project. It isn't made or supported by Homely or by Home Assistant.

## Before you start

- **A 64-bit system**: `amd64`, or `aarch64` such as a Raspberry Pi 3 or newer with 64-bit Home Assistant OS.
- **An MQTT broker.** The easiest choice is the **Mosquitto broker** add-on.
- **The MQTT integration** in Home Assistant, with discovery on and the discovery prefix left at `homeassistant`. These are the defaults.
- **A Homely account** that is an owner or admin of the location. This is the same login you use in the Homely app.

## Configuration

| Option | Description |
| --- | --- |
| `HOMELY_USER` | The e-mail address you log in to the Homely app with. |
| `HOMELY_PASSWORD` | Your Homely password. |
| `MQTT_HOST` | `core-mosquitto` for the Mosquitto add-on, or the host name of another broker. It can also be a url such as `mqtts://broker.example.com:8883`. Put the user name and password in their own options, not in the url. |
| `MQTT_PORT` | The broker's port, usually `1883`. Not used when `MQTT_HOST` is a url. |
| `MQTT_USER` | The user name for the broker. With the Mosquitto add-on, this can be a Home Assistant user, or a login from the Mosquitto add-on's configuration. |
| `MQTT_PASSWORD` | The password for the broker. |

The add-on stops at once, with a message in the log, if `HOMELY_USER`, `HOMELY_PASSWORD` or `MQTT_HOST` is empty.

## What you get

Every Homely device with at least one supported sensor becomes a device in Home Assistant, with the name it has in Homely. The location you set for it in Homely is suggested as its area. Each Homely gateway gets an alarm panel.

| Homely data | Entity in Home Assistant |
| --- | --- |
| Alarm state | Alarm panel. See *The alarm panel* below. |
| Door and window sensors | Binary sensor (door) |
| Motion sensors | Binary sensor (motion) |
| Smoke alarm | Binary sensor (smoke) |
| Flood alarm | Binary sensor (moisture) |
| Tamper | Binary sensor (tamper) |
| Temperature | Sensor, in °C |
| Lock, such as Yale Doorman | Binary sensor (lock), shown as Locked or Unlocked |
| Last lock event | Diagnostic sensor |
| Door position from a lock | Binary sensor (door), shown as Open or Closed |
| Broken lock | Binary sensor (problem) |
| Lock settings and error code | Diagnostic binary sensor for auto lock, and sensors for the auto relock time, sound volume and error code. The time and volume are shown as Homely sends them, because it doesn't document their unit or scale. |
| HAN plug | Sensors for consumption, production and demand. Not tested yet. |
| Battery | Diagnostic binary sensors for low battery and defect battery, and a sensor for the voltage |
| Signal | Diagnostic sensors for the signal strength (dBm) and the network address |

Which of the lock's entities you get depends on what Homely sends for your lock. The door position, broken, settings and error code become unknown if Homely stops sending them. They are known from a Yale Doorman V2N and not tested on other locks, so check that the door entity follows your door before you rely on it.

While the add-on is stopped or can't reach Homely, all entities except the alarm panel keep their last state, including the lock and its door.

Thermostats are not supported yet. A device that only has unsupported data, such as a thermostat, doesn't show up.

Changes arrive live over Homely's websocket. The add-on also asks Homely for everything about once an hour, and each time it connects to Homely or the broker. While the websocket is down, it asks about every 5 minutes. It doesn't ask much more often, because Homely limits it.

Only these polls tell whether a device is online, so it can take an hour before a device that has lost contact turns unavailable.

## The alarm panel

| Homely state | Alarm panel |
| --- | --- |
| Disarmed | `disarmed` |
| Armed away | `armed_away` |
| Armed night | `armed_night` |
| Armed partly | `armed_home` |
| Being armed, during the exit delay | `arming` |
| Alarm about to go off, during the entry delay | `pending` |
| Alarm going off | `triggered` |

The panel can't arm or disarm the alarm. Actions that try to arm it fail. Disarming does nothing.

### When the alarm panel is unavailable

The alarm panel turns unavailable when the add-on can't tell the current alarm state, so an old "disarmed" doesn't keep looking current. This happens when:

- the add-on is stopped, or has just started and not yet heard from Homely
- the add-on has lost its connection to the MQTT broker
- the live connection to Homely has been down for 15 minutes, and no poll has succeeded in that time. Until then, the panel keeps showing the last state it got.
- the live connection is up, but nothing has arrived over it for 2 hours, and no poll has succeeded in that time
- neither a poll nor a live update has told the alarm state for 24 hours
- Homely sends an alarm state the add-on doesn't know

Automations that react to the alarm should also handle `unavailable`. To know whether the alarm state is known, use the alarm panel's availability.

The retained MQTT topic `homely/notice` says `Homely is offline` when the add-on is stopped, starting or has lost the broker, and `Homely is online` once it has received an alarm state from Homely. It doesn't tell whether that state is known.

## Troubleshooting

**The add-on stops right after it starts.** Look in the **Log** tab. A message like "The option HOMELY_USER is empty" tells you which option to set.

**The log says the login failed.** Check that you can log in to the Homely app with the same e-mail and password. If you corrected them in the options, restart the add-on: it only reads the options when it starts. Otherwise it tries again about every 5 minutes.

**No devices show up.**

- Check the log for MQTT connection errors, and check `MQTT_HOST`, `MQTT_USER` and `MQTT_PASSWORD`.
- Check that the MQTT integration is set up, and that discovery is on with the prefix `homeassistant`.
- Check that your Homely account is an owner or admin of the location.

**A device or a sensor is missing.** The add-on only shows what Homely's API sends, and some devices aren't in it. Others only have data the add-on doesn't support yet, such as thermostats. If the log has `[API change]` lines, the add-on got data it doesn't know yet.

### Lines marked `[API change]`

They mean that Homely sent something the add-on doesn't know, such as a new alarm state or a new kind of sensor. Each one is logged about once a day, and again after a restart. They contain the names of API fields and states, types, and the name of an unknown alarm state, but no other values, user names, ids or codes. You can paste them into a [GitHub issue](https://github.com/olebor/Homely-HA-Addon/issues). Other log lines have not been cleaned in the same way, so check them for private details before you share them.

## Support

- [Report a bug or ask a question](https://github.com/olebor/Homely-HA-Addon/issues)
- [Changelog](https://github.com/olebor/Homely-HA-Addon/blob/main/homely-mqtt-addon/CHANGELOG.md)
- [Source code](https://github.com/olebor/Homely-HA-Addon)
