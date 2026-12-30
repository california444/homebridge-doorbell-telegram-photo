import { jest } from '@jest/globals';
import type { API, Logging, MatterAccessory, PlatformConfig } from 'homebridge';
import { PhotoSender } from '../src/photoSender.js';
import { DoorbellTelegramPhoto } from '../src/platform.js';
import { RESET_DELAY } from '../src/settings.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

const camera = (name: string) => ({ name, hostName: 'http://camera', botId: '1:x', chatIds: ['1'] });
const uuidOf = (name: string) => `uuid-1:x${name}`;

/** Behaves like `api.matter` of Homebridge: a restored accessory keeps its cached state. */
class FakeMatter {
  readonly deviceTypes = { OnOffOutlet: 'OnOffOutlet' };
  readonly accessories = new Map<string, any>();
  readonly cachedState = new Map<string, any>();
  registerError?: Error;
  updateError?: Error;

  registerPlatformAccessories = jest.fn(async (_plugin: string, _platform: string, accessories: any[]) => {
    if (this.registerError) {
      throw this.registerError;
    }
    for (const accessory of accessories) {
      const clusters = this.cachedState.get(accessory.UUID) ?? structuredClone(accessory.clusters);
      this.accessories.set(accessory.UUID, { ...accessory, clusters });
    }
  });

  unregisterPlatformAccessories = jest.fn(async (_plugin: string, _platform: string, accessories: any[]) => {
    accessories.forEach(({ UUID }) => this.accessories.delete(UUID));
  });

  updateAccessoryState = jest.fn(async (uuid: string, cluster: string, attributes: any) => {
    if (this.updateError) {
      throw this.updateError;
    }
    Object.assign(this.accessories.get(uuid).clusters[cluster], attributes);
  });

  isOn(uuid: string) {
    return this.accessories.get(uuid).clusters.onOff.onOff;
  }

  /** A controller sends a command, a command without handler only changes the state. */
  async command(uuid: string, command: 'on' | 'off') {
    const { clusters, handlers } = this.accessories.get(uuid);
    await handlers.onOff[command]?.();
    clusters.onOff.onOff = command === 'on';
  }
}

/** Starts the platform and returns the HomeKit handlers by accessory name. */
function start(devices: object[], matter?: FakeMatter, cached: Partial<MatterAccessory>[] = []) {
  const log = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const homekit = new Map<string, { set: (value: boolean) => void; update: jest.Mock }>();
  let launched: () => void = () => {};

  class FakePlatformAccessory {
    context = {};
    constructor(public displayName: string, public UUID: string) {}

    getService(service: string) {
      const update = jest.fn();
      const characteristic: any = {
        onSet: (set: (value: boolean) => void) => {
          homekit.set(this.displayName, { set, update });
          return characteristic;
        },
        onGet: () => characteristic,
      };
      const fake: any = { service, setCharacteristic: () => fake, getCharacteristic: () => characteristic, updateCharacteristic: update };
      return fake;
    }
  }

  const api = {
    hap: {
      Service: { AccessoryInformation: 'AccessoryInformation', Switch: 'Switch' },
      Characteristic: { Manufacturer: 'Manufacturer', Model: 'Model', Name: 'Name', On: 'On' },
      uuid: { generate: (data: string) => 'uuid-' + data },
    },
    on: (_event: string, callback: () => void) => {
      launched = callback;
    },
    platformAccessory: FakePlatformAccessory,
    registerPlatformAccessories: jest.fn(),
    unregisterPlatformAccessories: jest.fn(),
    matter,
  };
  const config = { platform: 'DoorbellTelegramPhoto', devices } as PlatformConfig;
  const platform = new DoorbellTelegramPhoto(log as unknown as Logging, config, api as unknown as API);
  cached.forEach(accessory => platform.configureMatterAccessory(accessory as MatterAccessory));
  launched();
  return { log, homekit, api };
}

describe('switch', () => {
  let send: any;

  beforeEach(() => {
    jest.useFakeTimers();
    // a picture that never arrives, nothing may wait for it
    send = jest.spyOn(PhotoSender.prototype, 'send').mockReturnValue(new Promise(() => {}));
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('HomeKit', () => {
    test('works without Matter', async () => {
      const { homekit, log } = start([camera('Door')]);
      homekit.get('Door')!.set(true);
      expect(send).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(RESET_DELAY);
      expect(homekit.get('Door')!.update).toHaveBeenCalledWith('On', false);
      expect(log.error).not.toHaveBeenCalled();
    });

    test('sends nothing when switched off', () => {
      const { homekit } = start([camera('Door')]);
      homekit.get('Door')!.set(false);
      expect(send).not.toHaveBeenCalled();
    });
  });

  describe('Matter', () => {
    const uuid = uuidOf('Door');

    test('registers one outlet per camera', async () => {
      const matter = new FakeMatter();
      start([camera('Door'), camera('Garden')], matter);
      await jest.advanceTimersByTimeAsync(0);
      expect([...matter.accessories.keys()]).toEqual([uuid, uuidOf('Garden')]);
      expect(matter.accessories.get(uuid)).toMatchObject({ displayName: 'Door', deviceType: 'OnOffOutlet' });
      expect(matter.isOn(uuid)).toBe(false);
    });

    test('sends one picture and goes back to off', async () => {
      const matter = new FakeMatter();
      start([camera('Door')], matter);
      await jest.advanceTimersByTimeAsync(0);
      await matter.command(uuid, 'on');
      expect(send).toHaveBeenCalledTimes(1);
      expect(matter.isOn(uuid)).toBe(true);
      await jest.advanceTimersByTimeAsync(RESET_DELAY);
      expect(matter.isOn(uuid)).toBe(false);
      expect(send).toHaveBeenCalledTimes(1);
    });

    test('sends nothing when switched off', async () => {
      const matter = new FakeMatter();
      start([camera('Door')], matter);
      await jest.advanceTimersByTimeAsync(0);
      await matter.command(uuid, 'off');
      expect(send).not.toHaveBeenCalled();
    });

    test('switches off a cached accessory that was still on', async () => {
      const matter = new FakeMatter();
      matter.cachedState.set(uuid, { onOff: { onOff: true } });
      start([camera('Door')], matter, [{ UUID: uuid, displayName: 'Door' }]);
      await jest.advanceTimersByTimeAsync(0);
      expect(matter.isOn(uuid)).toBe(false);
      expect(send).not.toHaveBeenCalled();
    });

    test('removes only cameras that are no longer configured', async () => {
      const matter = new FakeMatter();
      const old = { UUID: uuidOf('Old'), displayName: 'Old' };
      start([camera('Door')], matter, [{ UUID: uuid, displayName: 'Door' }, old]);
      await jest.advanceTimersByTimeAsync(0);
      expect(matter.unregisterPlatformAccessories).toHaveBeenCalledTimes(1);
      expect(matter.unregisterPlatformAccessories.mock.calls[0][2]).toEqual([old]);
      expect(matter.accessories.has(uuid)).toBe(true);
    });

    test('only logs errors, HomeKit keeps working', async () => {
      const matter = new FakeMatter();
      matter.registerError = new Error('server not started');
      const { log, homekit } = start([camera('Door')], matter);
      await jest.advanceTimersByTimeAsync(0);
      expect(log.error).toHaveBeenCalledWith(expect.stringContaining('server not started'));
      homekit.get('Door')!.set(true);
      expect(send).toHaveBeenCalledTimes(1);
    });

    test('only logs an error of the reset', async () => {
      const matter = new FakeMatter();
      const { log } = start([camera('Door')], matter);
      await jest.advanceTimersByTimeAsync(0);
      matter.updateError = new Error('not possible');
      await matter.command(uuid, 'on');
      await jest.advanceTimersByTimeAsync(RESET_DELAY);
      expect(log.error).toHaveBeenCalledWith(expect.stringContaining('not possible'));
    });
  });
});
