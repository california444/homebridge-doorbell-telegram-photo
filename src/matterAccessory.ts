import type { Logging, MatterAccessory, MatterAPI } from 'homebridge';
import type { PhotoSender } from './photoSender.js';
import { PLATFORM_NAME, PLUGIN_NAME, RESET_DELAY } from './settings.js';

/**
 * Shows the switch of one camera with Matter.
 * Every Matter call is caught: a rejection nobody handles would end Homebridge.
 */
export class DoorbellMatterAccessory {

  constructor(
    private readonly matter: MatterAPI,
    private readonly log: Logging,
    private readonly uuid: string,
    private readonly name: string,
    private readonly sender: PhotoSender,
  ) {}

  /** Has to be called at every start, Homebridge can not cache the handlers. */
  async register(): Promise<void> {
    try {
      await this.matter.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [this.getAccessory()]);
    } catch (error) {
      this.log.error(`Matter: could not register ${this.name}: ${error instanceof Error ? error.message : error}`);
      return;
    }
    // A cached accessory keeps its old state, which is on if Homebridge was stopped right after a ring.
    await this.switchOff();
  }

  private getAccessory(): MatterAccessory {
    return {
      UUID: this.uuid,
      displayName: this.name,
      // An outlet, because Matter defines a switch as a controller and not as something that can be switched.
      deviceType: this.matter.deviceTypes.OnOffOutlet,
      manufacturer: 'California444',
      model: 'Telegram Photo Doorbell',
      serialNumber: this.uuid.replaceAll('-', ''), // Matter allows 32 characters
      context: {},
      clusters: { onOff: { onOff: false } },
      handlers: {
        onOff: {
          on: async () => this.ring(),
        },
      },
    };
  }

  private ring() {
    setTimeout(() => void this.switchOff(), RESET_DELAY);
    void this.sender.send();
  }

  private async switchOff(): Promise<void> {
    try {
      await this.matter.updateAccessoryState(this.uuid, 'onOff', { onOff: false });
    } catch (error) {
      this.log.error(`Matter: could not switch off ${this.name}: ${error instanceof Error ? error.message : error}`);
    }
  }
}
