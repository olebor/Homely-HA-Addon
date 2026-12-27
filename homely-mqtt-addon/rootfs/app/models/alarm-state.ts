/**
 * Alarm states known to be used by Homely.
 *
 * ARMED_STAY and ARM_STAY_PENDING have been seen from Homely when arming partly.
 * The other ARM_*_PENDING states are what other integrations list. ARMED_PARTLY
 * and the other spellings of the pending states haven't been ruled out.
 */
export type AlarmState =
  | 'DISARMED'
  | 'ARMED_AWAY'
  | 'ARMED_NIGHT'
  | 'ARMED_PARTLY'
  | 'ARMED_STAY'
  | 'BREACHED'
  | 'ALARM_PENDING'
  | 'ARM_PENDING'
  | 'ARM_STAY_PENDING'
  | 'ARM_NIGHT_PENDING'
  | 'ARM_AWAY_PENDING'
  | 'ALARM_STAY_PENDING'
  | 'ARMED_NIGHT_PENDING'
  | 'ARMED_AWAY_PENDING';

/**
 * Valid alarm states for Home Assistant
 */
export type HomeAssistantAlarmState =
  | 'disarmed'
  | 'armed_home'
  | 'armed_away'
  | 'armed_night'
  | 'armed_vacation'
  | 'armed_custom_bypass'
  | 'pending'
  | 'triggered'
  | 'arming'
  | 'disarming';

/**
 * Map Homely alarm states to Home Assistant alarm states.
 *
 * In Home Assistant `arming` is the exit delay after arming, and `pending` is
 * the delay before a triggered alarm goes off.
 */
export const HomelyAlarmStateToHomeAssistant: Record<
  AlarmState,
  HomeAssistantAlarmState
> = {
  DISARMED: 'disarmed',
  ARMED_AWAY: 'armed_away',
  ARMED_NIGHT: 'armed_night',
  ARMED_PARTLY: 'armed_home',
  ARMED_STAY: 'armed_home',
  BREACHED: 'triggered',
  ALARM_PENDING: 'pending',
  ARM_PENDING: 'arming',
  ARM_STAY_PENDING: 'arming',
  ARM_NIGHT_PENDING: 'arming',
  ARM_AWAY_PENDING: 'arming',
  ALARM_STAY_PENDING: 'arming',
  ARMED_NIGHT_PENDING: 'arming',
  ARMED_AWAY_PENDING: 'arming',
};

/**
 * Translate a raw value from Homely, or return undefined if it isn't known.
 */
export function toHomeAssistantAlarmState(
  raw: unknown
): HomeAssistantAlarmState | undefined {
  return typeof raw === 'string' &&
    Object.prototype.hasOwnProperty.call(HomelyAlarmStateToHomeAssistant, raw)
    ? HomelyAlarmStateToHomeAssistant[raw as AlarmState]
    : undefined;
}
