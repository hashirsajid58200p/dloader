// @ts-check
// Crash-safe chrome.declarativeNetRequest session rule manager for Referer / Origin headers.
// All rule ownership and ID allocation is persisted in chrome.storage.session under a mutex,
// so Service Worker restarts never collide with active rules or leak cleanup tracking.
//
// Firefox: DNR modifyHeaders often does not apply to moz-extension Worker-initiated fetches
// (initiator host-permission check). A webRequestBlocking injector mirrors the same domain
// → header map so YouTube/googlevideo probes get Referer/Origin reliably.

import { STORAGE_KEYS } from '../shared/constants.js';
import { withStorageLock } from '../shared/storage.js';

const RULE_ID_MIN = 10000;
const RULE_ID_MAX = 999999;

const IS_FIREFOX = typeof __IS_FIREFOX__ !== 'undefined'
  ? __IS_FIREFOX__
  : (typeof chrome !== 'undefined' && typeof chrome.offscreen === 'undefined');

/**
 * Only CDN / media hosts should get Referer injection. Never attach rules to youtube.com itself —
 * that breaks Innertube / player API calls from the extension background.
 * @param {string} host
 */
function isMediaCdnHost(host) {
  const h = String(host || '').toLowerCase();
  if (!h) return false;
  if (!(typeof __STORE_BUILD__ !== 'undefined' && __STORE_BUILD__)) {
    if (h === 'youtube.com' || h === 'www.youtube.com' || h === 'm.youtube.com' || h === 'youtu.be') {
      return false;
    }
    if (h.endsWith('.youtube.com') && !h.includes('googlevideo')) return false;
  }
  return true;
}

/**
 * Live hostname → { referer?, origin? } used by the Firefox webRequestBlocking injector.
 * Kept in sync with registerHeaderRules / clearHeaderRules / clearAllSessionRules.
 * @type {Map<string, { referer: string, origin: string }>}
 */
const domainHeaderMap = new Map();

/** @type {boolean} */
let firefoxInjectorInstalled = false;

/**
 * Allocate a rule ID guaranteed not to collide with any currently active session rule.
 * Must be called inside `withStorageLock('dnr', ...)`.
 * @returns {Promise<number>}
 */
async function allocSafeRuleId() {
  const [stored, existingRules] = await Promise.all([
    chrome.storage.session.get(STORAGE_KEYS.DNR_NEXT_ID),
    chrome.declarativeNetRequest.getSessionRules().catch(() => [])
  ]);

  const usedIds = new Set(existingRules.map((r) => r.id));
  let candidate = Number(stored[STORAGE_KEYS.DNR_NEXT_ID]) || RULE_ID_MIN;
  if (candidate < RULE_ID_MIN || candidate >= RULE_ID_MAX) {
    candidate = RULE_ID_MIN;
  }

  let tries = 0;
  while (usedIds.has(candidate) && tries < 10000) {
    candidate = candidate >= RULE_ID_MAX ? RULE_ID_MIN : candidate + 1;
    tries++;
  }

  const nextId = candidate >= RULE_ID_MAX ? RULE_ID_MIN : candidate + 1;
  await chrome.storage.session.set({ [STORAGE_KEYS.DNR_NEXT_ID]: nextId });
  return candidate;
}

/**
 * Read persisted jobId -> ruleIds map.
 * @returns {Promise<Record<string, number[]>>}
 */
async function getRulesMap() {
  const res = await chrome.storage.session.get(STORAGE_KEYS.DNR_RULES_MAP);
  const raw = res[STORAGE_KEYS.DNR_RULES_MAP];
  return raw && typeof raw === 'object' ? { ...raw } : {};
}

/**
 * @param {string[]} domains
 * @param {{ referer: string, origin: string }} headers
 */
function upsertDomainHeaders(domains, headers) {
  for (const host of domains) {
    const prev = domainHeaderMap.get(host) || { referer: '', origin: '' };
    domainHeaderMap.set(host, {
      referer: headers.referer || prev.referer,
      origin: headers.origin || prev.origin
    });
  }
}

/**
 * Rebuild domainHeaderMap from active chrome.storage.session job records when possible.
 * Best-effort: keeps injector useful after SW/event-page restart mid-download.
 */
async function hydrateDomainHeadersFromJobs() {
  try {
    const all = await chrome.storage.local.get(null);
    const index = all[STORAGE_KEYS.JOB_INDEX];
    if (!Array.isArray(index)) return;
    for (const jobId of index) {
      const job = all[`${STORAGE_KEYS.JOB_PREFIX}${jobId}`];
      if (!job || typeof job !== 'object') continue;
      if (job.status !== 'downloading' && job.status !== 'muxing' && job.status !== 'waiting_network') {
        continue;
      }
      const headers = job.headers || {};
      const referer = headers.referer || headers.Referer || '';
      const origin = headers.origin || headers.Origin || '';
      if (!referer && !origin) continue;
      const urls = [job.format?.url, job.format?.audioUrl].filter(Boolean);
      /** @type {string[]} */
      const domains = [];
      for (const raw of urls) {
        try {
          const host = new URL(String(raw)).hostname;
          if (host && isMediaCdnHost(host)) domains.push(host);
        } catch {
          // ignore
        }
      }
      if (domains.length) upsertDomainHeaders(domains, { referer, origin });
    }
  } catch {
    // ignore
  }
}

/**
 * Install a Firefox-only blocking header injector for extension-initiated (tabId < 0) fetches.
 * Chrome keeps using DNR; Firefox gets both DNR (best-effort) + webRequestBlocking.
 */
export function ensureFirefoxHeaderInjector() {
  if (!IS_FIREFOX || firefoxInjectorInstalled) return;
  if (!chrome.webRequest?.onBeforeSendHeaders) return;

  /**
   * @param {{ url: string, tabId: number, requestHeaders?: Array<{ name: string, value?: string }> }} details
   */
  const listener = (details) => {
    // Extension Worker / background fetches are not tied to a tab.
    if (details.tabId >= 0) return {};
    let host = '';
    try {
      host = new URL(details.url).hostname;
    } catch {
      return {};
    }
    const mapped = domainHeaderMap.get(host);
    if (!mapped || (!mapped.referer && !mapped.origin)) return {};

    const headers = (details.requestHeaders || []).slice();
    const setOrReplace = (/** @type {string} */ name, /** @type {string} */ value) => {
      if (!value) return;
      const lower = name.toLowerCase();
      const idx = headers.findIndex((h) => String(h.name || '').toLowerCase() === lower);
      if (idx >= 0) headers[idx] = { name, value };
      else headers.push({ name, value });
    };
    setOrReplace('Referer', mapped.referer);
    setOrReplace('Origin', mapped.origin);
    return { requestHeaders: headers };
  };

  try {
    chrome.webRequest.onBeforeSendHeaders.addListener(
      listener,
      { urls: ['<all_urls>'] },
      ['blocking', 'requestHeaders']
    );
    firefoxInjectorInstalled = true;
    // Drop any stale youtube.com entries from earlier builds that poisoned Innertube.
    for (const host of [...domainHeaderMap.keys()]) {
      if (!isMediaCdnHost(host)) domainHeaderMap.delete(host);
    }
    hydrateDomainHeadersFromJobs().catch(() => {});
  } catch (err) {
    console.warn('Dloader Firefox header injector failed to install:', err);
  }
}

/**
 * Register a temporary session rule injecting Referer & Origin for requests
 * matching target domains when downloading from the extension/worker context.
 * @param {string} jobId
 * @param {string[]} urls
 * @param {Record<string, string>} [headers]
 * @returns {Promise<number[]>}
 */
export async function registerHeaderRules(jobId, urls, headers = {}) {
  ensureFirefoxHeaderInjector();

  const referer = headers.referer || headers.Referer || '';
  const origin = headers.origin || headers.Origin || '';
  if (!referer && !origin) return [];

  /** @type {Set<string>} */
  const domains = new Set();
  for (const raw of urls) {
    if (!raw) continue;
    try {
      const host = new URL(raw).hostname;
      if (host && isMediaCdnHost(host)) domains.add(host);
    } catch {
      // ignore invalid url
    }
  }
  if (domains.size === 0) return [];

  upsertDomainHeaders(Array.from(domains), { referer, origin });

  /** @type {Array<{ header: string, operation: string, value: string }>} */
  const requestHeaders = [];
  if (referer) {
    requestHeaders.push({ header: 'Referer', operation: 'set', value: referer });
  }
  if (origin) {
    requestHeaders.push({ header: 'Origin', operation: 'set', value: origin });
  }

  return withStorageLock('dnr', async () => {
    const ruleId = await allocSafeRuleId();
    const rule = {
      id: ruleId,
      priority: 10,
      action: {
        type: 'modifyHeaders',
        requestHeaders
      },
      condition: {
        requestDomains: Array.from(domains),
        // Include types Firefox/Chrome assign to Worker fetch(); omit nothing critical.
        resourceTypes: ['xmlhttprequest', 'media', 'other', 'image', 'script', 'object']
      }
    };

    try {
      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: [ruleId],
        addRules: [rule]
      });
      const map = await getRulesMap();
      const prev = Array.isArray(map[jobId]) ? map[jobId] : [];
      map[jobId] = [...prev, ruleId];
      await chrome.storage.session.set({ [STORAGE_KEYS.DNR_RULES_MAP]: map });
      return [ruleId];
    } catch (err) {
      console.warn('Dloader DNR rule registration failed:', err);
      // Firefox injector still has domainHeaderMap entries even if DNR fails.
      return [];
    }
  });
}

/**
 * Remove all session rules associated with a given jobId (survives SW restarts).
 * @param {string} jobId
 * @returns {Promise<void>}
 */
export async function clearHeaderRules(jobId) {
  if (!jobId) return;
  await withStorageLock('dnr', async () => {
    const map = await getRulesMap();
    const ids = Array.isArray(map[jobId]) ? map[jobId] : [];
    if (ids.length === 0) return;
    delete map[jobId];
    await chrome.storage.session.set({ [STORAGE_KEYS.DNR_RULES_MAP]: map });
    try {
      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: ids
      });
    } catch (err) {
      console.warn('Dloader DNR rule cleanup failed:', err);
    }
  });
  // Rebuild domain map from remaining active jobs so sibling downloads keep headers.
  domainHeaderMap.clear();
  await hydrateDomainHeadersFromJobs();
}

/**
 * Clear all session rules and reset persisted DNR ownership map.
 * @returns {Promise<void>}
 */
export async function clearAllSessionRules() {
  domainHeaderMap.clear();
  await withStorageLock('dnr', async () => {
    try {
      const existing = await chrome.declarativeNetRequest.getSessionRules();
      const ids = existing.map((r) => r.id);
      if (ids.length > 0) {
        await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: ids });
      }
      await chrome.storage.session.set({
        [STORAGE_KEYS.DNR_RULES_MAP]: {},
        [STORAGE_KEYS.DNR_NEXT_ID]: RULE_ID_MIN
      });
    } catch {
      // ignore
    }
  });
}
