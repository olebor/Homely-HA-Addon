import { Sensor } from '../model';
import { Feature } from '../../models/feature';

// No unit: some locks seem to send seconds, others only 0 or 1. And no state class:
// it is a setting, and statistics would break if a unit is added later.
const sensor: Sensor<Feature<'lock', 'autorelocktime'>> = {
  path: 'lock.states.autorelocktime.value',
  format: 'number',
  type: 'sensor',
  name: 'auto_relock_time',
  entityCategory: 'diagnostic',
  unknownWithoutValue: true,
};

export { sensor };
