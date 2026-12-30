import type { API, Characteristic, DynamicPlatformPlugin, Logging, MatterAccessory, PlatformAccessory, PlatformConfig, Service } from 'homebridge';
import { DoorbellMatterAccessory } from './matterAccessory.js';
import { PhotoSender } from './photoSender.js';
import type { Device } from './photoSender.js';
import { DoorbellTelegramPhotoAccessory } from './platformAccessory.js';
import { PLATFORM_NAME, PLUGIN_NAME } from './settings.js';

/**
 * HomebridgePlatform
 * This class is the main constructor for your plugin, this is where you should
 * parse the user config and discover/register accessories with Homebridge.
 */
export class DoorbellTelegramPhoto implements DynamicPlatformPlugin {
  public readonly Service: typeof Service;
  public readonly Characteristic: typeof Characteristic;

  // this is used to track restored cached accessories
  public readonly accessories: Map<string, PlatformAccessory> = new Map();
  public readonly discoveredCacheUUIDs: string[] = [];
  // Matter accessories of the last run
  private readonly cachedMatterAccessories: Map<string, MatterAccessory> = new Map();

  constructor(
    public readonly log: Logging,
    public readonly config: PlatformConfig,
    public readonly api: API,
  ) {
    this.Service = api.hap.Service;
    this.Characteristic = api.hap.Characteristic;

    if(!config.devices) {
      this.log.error('Please fix your config for this plugin. No devices list was found.');
      return;
    }

    this.log.debug('Finished initializing platform:', PLATFORM_NAME);
    this.api.on('didFinishLaunching', () => {
      log.debug('Executed didFinishLaunching callback');
      this.discoverDevices();
    });
  }

  /**
   * This function is invoked when homebridge restores cached accessories from disk at startup.
   * It should be used to set up event handlers for characteristics and update respective values.
   */
  configureAccessory(accessory: PlatformAccessory) {
    this.log.info('Loading accessory from cache:', accessory.displayName);

    // add the restored accessory to the accessories cache, so we can track if it has already been registered
    this.accessories.set(accessory.UUID, accessory);
  }

  /**
   * The same for Matter accessories. Only called if Matter is enabled for the bridge.
   */
  configureMatterAccessory(accessory: MatterAccessory) {
    this.log.info('Loading Matter accessory from cache:', accessory.displayName);
    this.cachedMatterAccessories.set(accessory.UUID, accessory);
  }

  discoverDevices() {
    this.config.devices.forEach((device: Device) => {

      const uuid = this.api.hap.uuid.generate(device.botId+device.name);
      const sender = new PhotoSender(this.log, this.config, device);
      const existingAccessory = this.accessories.get(uuid);

      if (existingAccessory) {
        this.log.info('Restoring existing accessory from cache:', existingAccessory.displayName);
        new DoorbellTelegramPhotoAccessory(this, existingAccessory, device.name, sender);

        // it is possible to remove platform accessories at any time using `api.unregisterPlatformAccessories`, e.g.:
        // remove platform accessories when no longer present
        // this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [existingAccessory]);
        // this.log.info('Removing existing accessory from cache:', existingAccessory.displayName);
      } else {
        // the accessory does not yet exist, so we need to create it
        this.log.info('Adding new accessory:', device.name);
        const accessory = new this.api.platformAccessory(device.name, uuid);
        accessory.context.device = device;
        new DoorbellTelegramPhotoAccessory(this, accessory, device.name, sender);
        this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
      }

      if (this.api.matter) {
        void new DoorbellMatterAccessory(this.api.matter, this.log, uuid, device.name, sender).register();
      }

      // push into discoveredCacheUUIDs
      this.discoveredCacheUUIDs.push(uuid);

    });

    // you can also deal with accessories from the cache which are no longer present by removing them from Homebridge
    // for example, if your plugin logs into a cloud account to retrieve a device list, and a user has previously removed a device
    // from this cloud account, then this device will no longer be present in the device list but will still be in the Homebridge cache
    for (const [uuid, accessory] of this.accessories) {
      if (!this.discoveredCacheUUIDs.includes(uuid)) {
        this.log.info('Removing existing accessory from cache:', accessory.displayName);
        this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
      }
    }

    void this.removeStaleMatterAccessories();
  }

  private async removeStaleMatterAccessories(): Promise<void> {
    const stale = [...this.cachedMatterAccessories.values()].filter(({ UUID }) => !this.discoveredCacheUUIDs.includes(UUID));
    if (!this.api.matter || stale.length === 0) {
      return;
    }
    this.log.info('Removing existing Matter accessories from cache:', stale.map(({ displayName }) => displayName).join(', '));
    try {
      await this.api.matter.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, stale);
    } catch (error) {
      this.log.error('Matter: could not remove accessories: ' + (error instanceof Error ? error.message : error));
    }
  }
}
