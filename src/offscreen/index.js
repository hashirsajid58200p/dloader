// @ts-check
// Chrome MV3 Offscreen Document Host — supervises the dedicated engine Worker.

import { initEngineHostBridge } from '../engine/host-bridge.js';

initEngineHostBridge({ hostKind: 'offscreen' });
