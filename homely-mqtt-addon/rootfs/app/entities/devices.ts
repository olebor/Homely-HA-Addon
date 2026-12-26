import { Device } from '../models/home';
import { HomelyDevice } from '../db';
import { reportApiChange } from '../utils/api-changes';
import { errorSummary } from '../utils/logger';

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
      await HomelyDevice.findOrCreate({
        where: { id: device.id },
        defaults: rest,
      });
      stored.push(device);
    } catch (err) {
      reportApiChange(`A device can't be used: ${errorSummary(err)}`);
    }
  }
  return stored;
};
