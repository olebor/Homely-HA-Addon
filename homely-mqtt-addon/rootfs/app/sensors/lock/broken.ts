import { Sensor } from '../model';
import { Feature } from '../../models/feature';

// Homely spells it with a capital B
const sensor: Sensor<Feature<'report', 'Broken'>> = {
  path: 'report.states.Broken.value',
  format: 'boolean',
  type: 'binary_sensor',
  name: 'broken',
  deviceClass: 'problem',
  unknownWithoutValue: true,
};

export { sensor };
