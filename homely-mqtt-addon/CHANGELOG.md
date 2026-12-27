# Changelog

## 2.2.1

Entities, topics, ids and options are unchanged.

### Changes you may notice

- The packages the add-on runs on are updated, which fixes known vulnerabilities in them.
- The add-on recovers from more problems with the MQTT broker, and notices a dead connection to it sooner.
- If you have put a login in the url in `MQTT_HOST`, a password there can now contain a colon, written as `%3A`.

### Only if your user name for MQTT has a colon in it

A login in `MQTT_HOST` written as `vhost:user%3Apassword`, with a plain colon first and `%3A` before the password, no longer works. Put the user name and password in `MQTT_USER` and `MQTT_PASSWORD` instead, or write `vhost%3Auser:password`. Other ways to write the login work as before.

## 2.2.0

Entities, topics, ids and options are unchanged.

Homely now limits how often the add-on can ask for the status of everything, and wants it to use live updates instead. In June 2026 many users of another integration were blocked for weeks, while live updates kept working.

### Changes you may notice

- The add-on asks Homely for everything about once an hour instead of every 5 minutes. Live updates still arrive at once. While the live connection is down, it still asks about every 5 minutes, and waits longer each time Homely refuses.
- It can take up to an hour before a device that has lost contact turns unavailable. It took up to 5 minutes before.
- The times vary, so that not every installation asks Homely at the same moment.
- The alarm panel no longer turns unavailable just because Homely refuses these requests. It does when the live connection has also been down for 15 minutes, has been silent for 2 hours, or hasn't told the alarm state for 24 hours.

### Fixed

- Live alarm updates now also start when Homely refuses the first request after a restart. The alarm panel is unavailable until the alarm state changes or a request succeeds.
- An alarm change in one location can no longer show up on the panel of another.

## 2.1.0

More information from locks. Existing entities, topics, ids and options are unchanged.

### New entities

You get these for a lock if Homely sends them. Which ones differ between locks.

- **Door**: whether the door is open or closed
- **Broken**: on when the lock reports a problem
- Diagnostics: **Auto lock**, **Auto relock time**, **Sound volume** and **Error code**. The relock time and the volume are shown as Homely sends them, without a unit, because Homely doesn't document what the numbers mean.

These entities become **unknown** if Homely stops sending a value, so that an old "closed" doesn't look current.

If you go back to an older version, these entities stay in Home Assistant and keep showing their last state, because the older version doesn't update them. Don't rely on them there.

The fields are known from a Yale Doorman V2N and haven't been tested on other locks. Before you use **Door** in an automation, open and close the door and check that it follows. If it doesn't, please open an issue.

### Fewer log lines

- No more daily `[API change]` lines about lock fields that the add-on knows but doesn't use, or about tamper and code fields that Homely normally sends empty.

## 2.0.1

Entities, topics, ids and options are unchanged.

- The add-on's **Documentation** tab in Home Assistant now has the full documentation: configuration, entities, alarm states and troubleshooting.
- The options on the **Configuration** tab have readable names and a short description.
- A clearer description in the add-on store.

## 2.0.0

Entities, topics, ids and options are unchanged, and the add-on works as before.

### 32-bit systems are no longer supported

The add-on now needs a 64-bit system: `amd64`, or `aarch64` such as a Raspberry Pi 3 or newer with 64-bit Home Assistant OS. Home Assistant itself has stopped supporting 32-bit systems (`armhf`, `armv7` and `i386`).

If you are on a 32-bit system:

- The version you have keeps running. Home Assistant may offer this update, but it can't be installed. Trying to install it does no harm.
- Don't uninstall the add-on: it can't be installed again. Keep a backup that includes it.
- To get updates again, move Home Assistant to a 64-bit system. If the add-on is listed as installed there after you restore a backup, install this update. Otherwise install it from the store and enter its options again.

### Packaging

- Node.js 24 and Alpine Linux 3.24, which get security updates. Node.js 18 no longer does.

## 1.3.1

### Fixed

- The alarm panel shows **arming** while the alarm is being armed. It was **unavailable** until the alarm was armed, because Homely calls these states something else than the add-on expected. This is confirmed for "partly armed"; the names for the other modes come from other Homely integrations.

## 1.3.0

Entities, topics, ids and options are unchanged.

### Changes you may notice

- The alarm panel is now **unavailable** when the current alarm state isn't known: while the add-on is stopped or starting, after three failed polls in a row, and when Homely sends an unknown alarm state. Before, it kept showing the last state, such as "disarmed". This takes effect when this version has reached Homely for the first time. Check automations that react to the alarm panel becoming available or unavailable.
- While the system is being armed, the alarm panel shows **arming** instead of **pending**. Automations that wait for `pending` in that case need to be changed. `pending` is still used for a pending alarm.
- The alarm panel no longer has arm buttons. They never did anything, because Homely can only be read. Actions that try to arm it now fail instead of being ignored; disarming is still ignored. This takes effect when Home Assistant has been restarted.
- The topic `homely/notice` is now retained, and says that the add-on is online when the alarm state is known, not as soon as it starts.

### Fixed

- The alarm panel follows "partly armed" when Homely calls it `ARMED_STAY`.
- Smoke, flood, battery and energy changes arrive at once. They used to wait for the next poll, up to 5 minutes.
- A poll can no longer replace a newer live update with an older state.
- One device with unexpected data no longer stops the update of everything else.
- An unexpected live event or message no longer stops the add-on.
- A rejected login when the add-on starts is tried again after about 5 minutes, instead of stopping the add-on.
- Setting the system clock back no longer stops the polling.
- The alarm panel of a replaced gateway becomes unavailable.
- Alarm states from while the MQTT broker was away are no longer sent afterwards.
- The live connection is always restored, also after a login error, and with a growing delay.
- Requests to Homely that never finish are cancelled after 30 seconds.
- `MQTT_HOST` can be a url, such as `mqtts://host:8883`.

### Logging

- New: lines marked `[API change]` tell when Homely sends an alarm state, event, kind of sensor, field or type the add-on doesn't know.
- New: MQTT connection problems, and changes of the alarm state.
- Access tokens, user names, the text of lock events and whole messages are no longer logged.
- One line for each poll instead of one for each sensor.

### Packaging

- A smaller image that starts faster and has fixed dependency versions.
