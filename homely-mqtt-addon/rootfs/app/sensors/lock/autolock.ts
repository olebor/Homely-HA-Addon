import { Sensor } from '../model';
import { Feature } from '../../models/feature';

const sensor: Sensor<Feature<'report', 'autolock'>> = {
  path: 'report.states.autolock.value',
  format: 'boolean',
  type: 'binary_sensor',
  name: 'auto_lock',
  entityCategory: 'diagnostic',
  unknownWithoutValue: true,
};

export { sensor };
