// tests/isolated/api/device-api-router-config.test.mjs
import { describe, test, expect, vi } from 'vitest';
import { createDeviceApiRouter, createDeviceFleetControlService } from '../../../__backend/src/5_composition/modules/deviceApi.mjs';
import express from 'express';
import request from 'supertest';

const logger = { info: () => {}, debug: () => {}, warn: () => {}, error: () => {} };

describe('createDeviceRouter - configService forwarding', () => {
  test('/config endpoint returns device config from configService', async () => {
    const mockDeviceConfig = {
      devices: {
        'office-tv': {
          type: 'linux-pc',
          modules: {
            'piano-visualizer': {
              on_open: 'script.office_tv_hdmi_3'
            }
          }
        }
      }
    };

    const mockConfigService = {
      getHouseholdDevices: vi.fn().mockReturnValue(mockDeviceConfig)
    };

    const mockDeviceService = {
      listDevices: () => [],
      get: () => null
    };

    // This mirrors what createDeviceApiRouter should pass through:
    // configService must be forwarded from the bootstrap layer to the router
    const router = createDeviceApiRouter({
      deviceServices: { deviceService: mockDeviceService },
      configService: mockConfigService,
      logger,
    });

    const app = express();
    app.use('/device', router);

    const res = await request(app).get('/device/config');
    expect(res.status).toBe(200);
    expect(res.body.devices['office-tv'].modules['piano-visualizer'].on_open)
      .toBe('script.office_tv_hdmi_3');
  });

  test('/config endpoint fails when configService is not provided (the bug)', async () => {
    const mockDeviceService = {
      listDevices: () => [],
      get: () => null
    };

    // Simulate the bug: createDeviceApiRouter did NOT pass configService
    const router = createDeviceApiRouter({
      deviceServices: { deviceService: mockDeviceService },
      // configService intentionally omitted to demonstrate the bug
      logger,
    });

    const app = express();
    app.use('/device', router);

    const res = await request(app).get('/device/config');
    // Without configService, this should error (500)
    expect(res.status).toBe(500);
  });
});

describe('createDeviceApiRouter - one fleet service', () => {
  test('serves the fleet service it is given instead of building a second one', async () => {
    const mockDeviceService = { listDevices: () => [], get: () => null };
    const fleetService = createDeviceFleetControlService({
      deviceServices: { deviceService: mockDeviceService },
      configService: { getHouseholdDevices: () => ({ devices: { shared: { type: 'linux-pc' } } }) },
      callControl: { hasActive: () => false, forceEnd: async () => {} },
      logger,
    });
    const configuration = vi.spyOn(fleetService, 'configuration');
    const router = createDeviceApiRouter({
      deviceServices: { deviceService: mockDeviceService },
      fleetService,
      logger,
    });
    const app = express();
    app.use('/device', router);
    const res = await request(app).get('/device/config');
    expect(res.status).toBe(200);
    expect(res.body.devices.shared.type).toBe('linux-pc');
    expect(configuration).toHaveBeenCalled();
  });
});
