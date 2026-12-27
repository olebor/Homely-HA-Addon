# Changelog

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
