import type { CharacteristicValue, PlatformAccessory, Service } from 'homebridge';
import type { DoorbellTelegramPhoto } from './platform.js';
import type { PhotoSender } from './photoSender.js';
import { RESET_DELAY } from './settings.js';

/**
 * Platform Accessory
 * An instance of this class is created for each accessory your platform registers
 * Each accessory may expose multiple services of different service types.
 */
export class DoorbellTelegramPhotoAccessory {

  private readonly service: Service;

  constructor(
    private readonly platform: DoorbellTelegramPhoto,
    accessory: PlatformAccessory,
    private readonly name: string,
    private readonly sender: PhotoSender,
  ) {
    accessory.getService(this.platform.Service.AccessoryInformation)!
      .setCharacteristic(this.platform.Characteristic.Manufacturer, 'California444')
      .setCharacteristic(this.platform.Characteristic.Model, 'Telegram Photo Doorbell');

    this.service = accessory.getService(this.platform.Service.Switch) || accessory.addService(this.platform.Service.Switch);
    this.service.setCharacteristic(this.platform.Characteristic.Name, this.name);
    this.service.getCharacteristic(this.platform.Characteristic.On)
      .onSet(this.setOn.bind(this))
      .onGet(() => false);
  }

  setOn(value: CharacteristicValue) {
    if (!value) {
      return; // switching off must not send a picture
    }
    setTimeout(() => {
      this.service.updateCharacteristic(this.platform.Characteristic.On, false);
    }, RESET_DELAY);
    void this.sender.send();
  }
}
