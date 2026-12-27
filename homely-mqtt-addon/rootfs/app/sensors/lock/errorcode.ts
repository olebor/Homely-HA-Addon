import { Sensor } from '../model';
import { Feature } from '../../models/feature';

const sensor: Sensor<Feature<'report', 'errorcode'>> = {
  path: 'report.states.errorcode.value',
  format: 'string',
  type: 'sensor',
  name: 'error_code',
  entityCategory: 'diagnostic',
  unknownWithoutValue: true,
};

export { sensor };
