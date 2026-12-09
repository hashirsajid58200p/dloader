// @ts-check
// Single source of truth for Dloader product identity, IDs, storage keys, and host constants.
// Renaming the product or changing the extension ID is a one-file change here.

export const PRODUCT_NAME = 'Dloader';
export const PRODUCT_FULL_NAME = 'Dloader — Video Downloader';
export const FIREFOX_EXTENSION_ID = 'dloader@local.extension';
export const NATIVE_HOST_NAME = 'com.dloader.host';
export const COMPANION_DAEMON_URL = 'http://127.0.0.1:47921';

export const STORAGE_KEYS = Object.freeze({
  JOB_INDEX: 'job_index',
  JOB_PREFIX: 'job_',
  HISTORY: 'dloader_history',
  SETTINGS: 'dloader_settings',
  NATIVE_STATUS: 'dloader_native_status',
  DNR_RULES_MAP: 'dloader_dnr_rules',
  DNR_NEXT_ID: 'dloader_dnr_next_id',
  NOTIF_META_MAP: 'dloader_notif_meta',
  ENGINE_HOST_STATE: 'dloader_engine_host',
  TAB_MEDIA_PREFIX: 'tab_media_',
  TAB_META_PREFIX: 'tab_meta_',
  TAB_EXTRACTED_PREFIX: 'tab_extracted_',
  SPLIT_YT_PREFIX: 'split_yt_',
  SPLIT_META_PREFIX: 'split_meta_',
  RECOVERY_BANNER: 'dloader_recovery_banner',
  GLOBAL_SPEED_HISTORY: 'dloader_global_speed_history'
});

/** Sleep/wake / long-gap threshold before re-validating connections (ms). */
export const CLOCK_GAP_MS = 90_000;

export const HOST_URLS = Object.freeze({
  OFFSCREEN: 'offscreen.html',
  MANAGER: 'manager.html',
  ENGINE_WORKER: 'engine.worker.js',
  MEDIABUNNY_WORKER: 'mediabunny.worker.js'
});

export const HOST_HEARTBEAT = Object.freeze({
  INTERVAL_MS: 5000,
  STALE_MS: 15000,
  PING_TIMEOUT_MS: 2500
});

export const LIMITS = Object.freeze({
  MAX_JOBS: 50,
  MAX_HISTORY: 80,
  MAX_NOTIF_META: 50,
  MAX_TAB_MEDIA: 10
});
