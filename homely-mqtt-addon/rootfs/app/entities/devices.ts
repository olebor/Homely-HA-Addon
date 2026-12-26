import { ValidationError } from 'sequelize';
import { Device } from '../models/home';
import { HomelyDevice } from '../db';
import { reportApiChange } from '../utils/api-changes';
import { errorSummary, logger } from '../utils/logger';

/**
 * Create (new) devices in the database
 * @param devices
 * @returns the devices that could be stored
 */
export const createDevices = async (devices: Array<Device>) => {
  const stored: Array<Device> = [];
  for (const device of devices) {
    const { online, features, ...rest } = device;
    try {
      // Not findOrCreate: it uses transactions, which lock the database for
      // another location
      if (!(await HomelyDevice.findByPk(device.id))) {
        await HomelyDevice.create(rest);
      }
      stored.push(device);
    } catch (err) {
      const message = `A device can't be used: ${errorSummary(err)}`;
      if (err instanceof ValidationError) reportApiChange(message);
      else logger.error(message);
    }
  }
  return stored;
};
