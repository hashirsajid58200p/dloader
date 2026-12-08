// @ts-check
// Crash-safe chrome.declarativeNetRequest session rule manager for Referer / Origin headers.
// All rule ownership and ID allocation is persisted in chrome.storage.session under a mutex,
// so Service Worker restarts never collide with active rules or leak cleanup tracking.

import { STORAGE_KEYS } from '../shared/constants.js';
import { withStorageLock } from '../shared/storage.js';

const RULE_ID_MIN = 10000;
const RULE_ID_MAX = 999999;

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
 * Register a temporary session rule injecting Referer & Origin for requests
 * matching target domains when downloading from the extension/worker context.
 * @param {string} jobId
 * @param {string[]} urls
 * @param {Record<string, string>} [headers]
 * @returns {Promise<number[]>}
 */
export async function registerHeaderRules(jobId, urls, headers = {}) {
  const referer = headers.referer || headers.Referer || '';
  const origin = headers.origin || headers.Origin || '';
  if (!referer && !origin) return [];

  /** @type {Set<string>} */
  const domains = new Set();
  for (const raw of urls) {
    if (!raw) continue;
    try {
      const host = new URL(raw).hostname;
      if (host) domains.add(host);
    } catch {
      // ignore invalid url
    }
  }
  if (domains.size === 0) return [];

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
        resourceTypes: ['xmlhttprequest', 'media', 'other']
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
}

/**
 * Clear all session rules and reset persisted DNR ownership map.
 * @returns {Promise<void>}
 */
export async function clearAllSessionRules() {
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
