// Dynamic chrome.declarativeNetRequest session rule manager for protected Referer / Origin headers

let nextRuleId = 10000;
const activeJobRules = new Map(); // jobId -> number[]

function allocRuleId() {
  nextRuleId = nextRuleId >= 999999 ? 10000 : nextRuleId + 1;
  return nextRuleId;
}

/**
 * Register a temporary session rule injecting Referer & Origin for requests
 * matching target domains when downloading from the extension/offscreen context.
 */
export async function registerHeaderRules(jobId, urls, headers = {}) {
  const referer = headers.referer || headers.Referer || '';
  const origin = headers.origin || headers.Origin || '';
  if (!referer && !origin) return [];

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

  const requestHeaders = [];
  if (referer) {
    requestHeaders.push({ header: 'Referer', operation: 'set', value: referer });
  }
  if (origin) {
    requestHeaders.push({ header: 'Origin', operation: 'set', value: origin });
  }

  const ruleId = allocRuleId();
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
    const prev = activeJobRules.get(jobId) || [];
    activeJobRules.set(jobId, [...prev, ruleId]);
    return [ruleId];
  } catch (err) {
    console.warn('Dloader DNR rule registration failed:', err);
    return [];
  }
}

export async function clearHeaderRules(jobId) {
  const ids = activeJobRules.get(jobId);
  if (!ids || ids.length === 0) return;
  activeJobRules.delete(jobId);
  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: ids
    });
  } catch (err) {
    console.warn('Dloader DNR rule cleanup failed:', err);
  }
}

export async function clearAllSessionRules() {
  try {
    const existing = await chrome.declarativeNetRequest.getSessionRules();
    const ids = existing.map((r) => r.id);
    if (ids.length > 0) {
      await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: ids });
    }
    activeJobRules.clear();
  } catch {
    // ignore
  }
}
