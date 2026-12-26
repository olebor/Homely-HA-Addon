/**
 * Alarm states known to be used by Homely.
 *
 * ARMED_PARTLY is what Homely's API documentation lists for "partly armed".
 * ARMED_STAY is what other integrations report for the same mode. Both are kept
 * because neither has been ruled out.
 */
export type AlarmState =
  | 'DISARMED'
  | 'ARMED_AWAY'
  | 'ARMED_NIGHT'
  | 'ARMED_PARTLY'
  | 'ARMED_STAY'
  | 'BREACHED'
  | 'ALARM_PENDING'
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
