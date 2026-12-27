import { Sensor } from '../model';
import { Feature } from '../../models/feature';

const sensor: Sensor<Feature<'report', 'doorclosed'>> = {
  path: 'report.states.doorclosed.value',
  format: 'boolean',
  type: 'binary_sensor',
  name: 'door',
  deviceClass: 'door',
  inverted: true,
  unknownWithoutValue: true,
};

export { sensor };
