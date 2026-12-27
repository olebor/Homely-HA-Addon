import { Sensor } from '../model';
import { Feature } from '../../models/feature';

// A step, not a percentage. The scale isn't documented.
const sensor: Sensor<Feature<'lock', 'soundvolume'>> = {
  path: 'lock.states.soundvolume.value',
  format: 'number',
  type: 'sensor',
  name: 'sound_volume',
  entityCategory: 'diagnostic',
  unknownWithoutValue: true,
};

export { sensor };
