/* global browser, chrome */
const ext = typeof browser !== 'undefined' ? browser : chrome;

console.log('[Background] Script loaded, ext:', ext ? 'Available' : 'Unavailable');

// Name of the native messaging host (update to match your installed host manifest)
const HOST_NAME = 'com.aidetector.classifier';
const GITHUB_PAGES_ONBOARDING_URL = 'https://luckycowmoo.github.io/Fire-vs-Fire/?onboarding=1';
const RAW_GITHUB_CATALOG_URL = 'https://raw.githubusercontent.com/LuckyCowMoo/Fire-vs-Fire/FVF-clean/native/official_models.json';

// Unique source identifier for this browser profile/session (supports multi-window & future LAN routing)
const SOURCE_ID = 'browser-' + Math.random().toString(16).slice(2, 10) + '-' + Date.now();

// Safe packet chunk size (450 KB) so individual messages stay well under Firefox/Chrome's 1 MB Native Messaging limit
const MAX_PACKET_CHUNK_CHARS = 450 * 1024;

// In-memory replacement image pool cache per library (keyed by libraryId) for instant (<1ms) image swaps
// Format: libraryId -> { images: Array<{ imageKey, dataUrl, width, height, aspect }>, totalCount: number }
const libraryBatchCache = new Map();
const libraryBatchInflight = new Map();
// Per-page used replacement keys ("${pageSessionId}|${libraryId}" -> Set<string>) so no image repeats on one page unless exhausted
const pageUsedImageKeys = new Map();
const MAX_RAM_POOL_IMAGES = 90;
const MAX_CACHED_LIBRARIES = 4;
const MAX_PAGE_USED_SESSIONS = 60;
// Short-lived cancellation map ("${pageId}|${itemId}" -> timestamp) so superseded fetches abort before submit
const supersededItemKeys = new Map();

// Lightweight IPC caches in persistent background page so popup opens are instantaneous
const IPC_CACHE_TTL_MS = 60000;
const IPC_CACHE_REVALIDATE_MS = 15000;
let cachedListModels = { data: null, timestamp: 0, inflight: null };
let cachedImageLibraries = { data: null, timestamp: 0, inflight: null };
let cachedBellowsStatus = { data: null, timestamp: 0, inflight: null };
let cachedBellowsPreflight = { data: null, timestamp: 0, inflight: null };
let cachedOfficialCatalog = { data: null, timestamp: 0, inflight: null };
let lastNativePongAt = 0;
let lastKnownHostVersion = '';

function invalidateModelCaches() {
  cachedListModels.data = null;
  cachedListModels.timestamp = 0;
  cachedOfficialCatalog.data = null;
  cachedOfficialCatalog.timestamp = 0;
}

function invalidateImageLibraryCaches() {
  cachedImageLibraries.data = null;
  cachedImageLibraries.timestamp = 0;
}

function invalidateBellowsStatusCache() {
  cachedBellowsStatus.data = null;
  cachedBellowsStatus.timestamp = 0;
  cachedBellowsPreflight.data = null;
  cachedBellowsPreflight.timestamp = 0;
}

function markSupersededItems(scopeKey, itemIds) {
  if (!Array.isArray(itemIds) || !itemIds.length) return;
  const now = Date.now();
  if (supersededItemKeys.size > 500) {
    const cutoff = now - 60000;
    for (const [k, ts] of supersededItemKeys.entries()) {
      if (ts < cutoff) supersededItemKeys.delete(k);
    }
  }
  const prefix = `${scopeKey || ''}|`;
  itemIds.forEach((id) => {
    if (id) supersededItemKeys.set(`${prefix}${id}`, now);
  });
}

function wasItemSupersededSince(scopeKey, itemId, startedAt) {
  if (!itemId) return false;
  const ts = supersededItemKeys.get(`${scopeKey || ''}|${itemId}`);
  return typeof ts === 'number' && ts >= startedAt;
}

function clearSupersededForPage(pageId) {
  if (!pageId) return;
  const prefix = `${pageId}|`;
  for (const k of Array.from(supersededItemKeys.keys())) {
    if (k.startsWith(prefix)) supersededItemKeys.delete(k);
  }
}

function getPageUsedSet(pageSessionId, libraryId) {
  const key = `${pageSessionId || 'default'}|${libraryId}`;
  let set = pageUsedImageKeys.get(key);
  if (!set) {
    if (pageUsedImageKeys.size >= MAX_PAGE_USED_SESSIONS) {
      const oldestKey = pageUsedImageKeys.keys().next().value;
      if (oldestKey) pageUsedImageKeys.delete(oldestKey);
    }
    set = new Set();
    pageUsedImageKeys.set(key, set);
  }
  return set;
}

function clearPageUsedForSession(pageId) {
  if (!pageId) return;
  const prefix = `${pageId}|`;
  for (const k of Array.from(pageUsedImageKeys.keys())) {
    if (k.startsWith(prefix)) pageUsedImageKeys.delete(k);
  }
}

function clearLibraryReplacementCaches(libraryId) {
  if (!libraryId) return;
  libraryBatchCache.delete(libraryId);
  const suffix = `|${libraryId}`;
  for (const k of Array.from(pageUsedImageKeys.keys())) {
    if (k.endsWith(suffix)) pageUsedImageKeys.delete(k);
  }
}

function normalizeAspect(aspectRatio) {
  const val = Number(aspectRatio);
  return Number.isFinite(val) && val >= 0.1 && val <= 10.0 ? val : 1.0;
}

function pickClosestUnusedFromPool(available, aspectRatio, seed) {
  if (!Array.isArray(available) || available.length === 0) return null;
  const logTarget = Math.log(normalizeAspect(aspectRatio));
  const ranked = available
    .map((item) => ({
      item,
      dist: Math.abs(Math.log(Math.max(0.1, Number(item.aspect) || 1.0)) - logTarget)
    }))
    .sort((a, b) => a.dist - b.dist);

  const bestDist = ranked[0].dist;
  // Keep tight aspect-ratio matching: only randomize among very close aspect ties within +0.08 log-ratio
  const tieBand = ranked.filter((r) => r.dist <= bestDist + 0.08).slice(0, 4);
  const candidates = tieBand.length ? tieBand : [ranked[0]];
  let idx = 0;
  if (seed && candidates.length > 1) {
    const str = String(seed);
    let h = 2166136261;
    for (let i = 0; i < str.length; i += 1) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    idx = (h >>> 0) % candidates.length;
  } else if (candidates.length > 1) {
    idx = Math.floor(Math.random() * candidates.length);
  }
  return candidates[idx];
}

function formatReplacementResult(chosen, libraryId) {
  return {
    ok: true,
    libraryId,
    imageKey: chosen.imageKey || '',
    dataUrl: chosen.dataUrl,
    width: chosen.width || 0,
    height: chosen.height || 0,
    aspect: chosen.aspect || 1.0
  };
}

function fetchLibraryBatchIntoCache(libraryId, count = 6, targetAspect = null, excludeKeys = []) {
  if (!libraryId) return Promise.resolve({ addedCount: 0, remainingCount: 0, totalCount: 0, exhausted: true });
  if (libraryBatchInflight.has(libraryId)) {
    return libraryBatchInflight.get(libraryId);
  }
  const msg = { type: 'getReplacementImagesBatch', version: 2, libraryId, count };
  if (Array.isArray(excludeKeys) && excludeKeys.length > 0) {
    msg.excludeKeys = excludeKeys;
  }
  if (typeof targetAspect === 'number' && Number.isFinite(targetAspect)) {
    msg.targetAspect = targetAspect;
  }

  const promise = sendToNative(msg, { timeoutMs: 20000 })
    .then((res) => {
      const entry = libraryBatchCache.get(libraryId) || { images: [], totalCount: 0 };
      let addedCount = 0;
      if (res && res.ok) {
        if (typeof res.totalCount === 'number' && res.totalCount > 0) {
          entry.totalCount = res.totalCount;
        }
        const existingKeys = new Set(entry.images.map((it) => it.imageKey || it.dataUrl));
        const incoming = Array.isArray(res.images) ? res.images : [];
        for (const img of incoming) {
          const k = img && (img.imageKey || img.dataUrl);
          if (img && img.dataUrl && k && !existingKeys.has(k)) {
            existingKeys.add(k);
            entry.images.push(img);
            addedCount += 1;
          }
        }
        // Keep cache bounded by evicting oldest entries only when exceeding MAX_RAM_POOL_IMAGES
        if (entry.images.length > MAX_RAM_POOL_IMAGES) {
          entry.images = entry.images.slice(entry.images.length - MAX_RAM_POOL_IMAGES);
        }
        if (libraryBatchCache.has(libraryId)) {
          libraryBatchCache.delete(libraryId);
        }
        libraryBatchCache.set(libraryId, entry);
        while (libraryBatchCache.size > MAX_CACHED_LIBRARIES) {
          const oldestLib = libraryBatchCache.keys().next().value;
          if (oldestLib && oldestLib !== libraryId) {
            libraryBatchCache.delete(oldestLib);
          } else {
            break;
          }
        }
        return {
          addedCount,
          remainingCount: typeof res.remainingCount === 'number' ? res.remainingCount : 0,
          totalCount: entry.totalCount,
          exhausted: Boolean(res.exhausted)
        };
      }
      return { addedCount: 0, remainingCount: 0, totalCount: entry.totalCount, exhausted: false };
    })
    .catch(() => ({ addedCount: 0, remainingCount: 0, totalCount: 0, exhausted: false }))
    .finally(() => {
      libraryBatchInflight.delete(libraryId);
    });

  libraryBatchInflight.set(libraryId, promise);
  return promise;
}

async function getCachedReplacementImage(libraryId, aspectRatio, seed, pageSessionId) {
  if (!libraryId) {
    return { ok: false, error: 'Missing libraryId' };
  }
  const usedSet = getPageUsedSet(pageSessionId, libraryId);
  const getAvailablePool = () => {
    const entry = libraryBatchCache.get(libraryId);
    const pool = entry ? entry.images : [];
    const totalCount = entry ? entry.totalCount : 0;
    const available = pool.filter((img) => {
      const k = img && (img.imageKey || img.dataUrl);
      return Boolean(k && !usedSet.has(k));
    });
    return { entry, pool, totalCount, available };
  };

  let { pool, totalCount, available } = getAvailablePool();

  // Coalesce concurrent cold-cache requests for a newly selected library into one batch transfer
  if (available.length === 0) {
    const poolKeys = pool.map((img) => img && (img.imageKey || img.dataUrl)).filter(Boolean);
    await fetchLibraryBatchIntoCache(
      libraryId,
      16,
      normalizeAspect(aspectRatio),
      Array.from(new Set([...usedSet, ...poolKeys]))
    ).catch(() => {});
    ({ pool, totalCount, available } = getAvailablePool());
  }

  if (available.length > 0) {
    const match = pickClosestUnusedFromPool(available, aspectRatio, seed);
    const canFindBetterOnDisk =
      match.dist > 0.45 &&
      (totalCount === 0 || (usedSet.size + available.length) < totalCount) &&
      available.length <= 4;
    if (!canFindBetterOnDisk) {
      const chosenKey = match.item.imageKey || match.item.dataUrl;
      usedSet.add(chosenKey);
      if (available.length <= 4 && !libraryBatchInflight.has(libraryId) && (totalCount === 0 || (usedSet.size + available.length - 1) < totalCount)) {
        const poolKeys = pool.map((img) => img && (img.imageKey || img.dataUrl)).filter(Boolean);
        fetchLibraryBatchIntoCache(libraryId, 12, normalizeAspect(aspectRatio), Array.from(new Set([...usedSet, ...poolKeys]))).catch(() => {});
      }
      return formatReplacementResult(match.item, libraryId);
    }
  }

  // Stream a single best-fit replacement image immediately instead of blocking on a 10-image batch transfer
  const singleRes = await sendToNative(
    {
      type: 'getReplacementImage',
      version: 2,
      libraryId,
      aspectRatio,
      seed,
      pageSessionId,
      excludeKeys: Array.from(usedSet)
    },
    { timeoutMs: 15000 }
  );
  if (singleRes && singleRes.ok && (singleRes.imageKey || singleRes.dataUrl)) {
    if (singleRes.exhausted) usedSet.clear();
    usedSet.add(singleRes.imageKey || singleRes.dataUrl);
    return singleRes;
  }

  if (available.length > 0) {
    const match = pickClosestUnusedFromPool(available, aspectRatio, seed);
    usedSet.add(match.item.imageKey || match.item.dataUrl);
    return formatReplacementResult(match.item, libraryId);
  }
  return singleRes;
}

// Exact count of items remaining to be classified (queued + in-flight) reported by Native Host
let activeClassifyCount = 0;

function setBadgeLoading(activeCount) {
  const badgeApi = ext.browserAction || ext.action;
  if (!badgeApi) return;

  try {
    if (typeof badgeApi.setBadgeText === 'function') {
      const text = activeCount > 999 ? '999+' : (activeCount > 0 ? String(activeCount) : '');
      badgeApi.setBadgeText({ text });
    }
    if (typeof badgeApi.setBadgeBackgroundColor === 'function') {
      badgeApi.setBadgeBackgroundColor({ color: activeCount > 0 ? '#18A34A' : '#C02B2B' });
    }
  } catch (e) {
    console.warn('[Badge] Failed to update badge state:', e);
  }
}

function updateToolbarState() {
  const isLoading = activeClassifyCount > 0;
  setIconLoading(isLoading);
  setBadgeLoading(activeClassifyCount);
}

function setExactRemainingItemCount(remainingCount) {
  const count = Math.max(0, Number(remainingCount) || 0);
  if (count !== activeClassifyCount) {
    activeClassifyCount = count;
    updateToolbarState();
  }
}

function beginClassificationActivity(itemCount = 1) {
  activeClassifyCount += Math.max(1, Number(itemCount) || 1);
  updateToolbarState();
}

function endClassificationActivity(itemCount = 1) {
  activeClassifyCount = Math.max(0, activeClassifyCount - Math.max(1, Number(itemCount) || 1));
  updateToolbarState();
}

let lastAppliedIconLoading = null;

function setIconLoading(isLoading) {
  const next = Boolean(isLoading);
  if (next === lastAppliedIconLoading) return;
  lastAppliedIconLoading = next;

  const prefix = next ? 'icons/icon-loading-' : 'icons/icon-';
  const iconPaths = {
    16: ext.runtime.getURL(`${prefix}16.png`),
    32: ext.runtime.getURL(`${prefix}32.png`),
    48: ext.runtime.getURL(`${prefix}48.png`),
    128: ext.runtime.getURL(`${prefix}128.png`)
  };
  const iconApi = ext.action || ext.browserAction;
  if (!iconApi || typeof iconApi.setIcon !== 'function') return;

  try {
    const p = iconApi.setIcon({ path: iconPaths }, () => {
      if (ext.runtime.lastError) {
        lastAppliedIconLoading = null;
        console.warn('[Icon] setIcon notice:', ext.runtime.lastError.message || ext.runtime.lastError);
      }
    });
    if (p && typeof p.catch === 'function') {
      p.catch(() => {
        lastAppliedIconLoading = null;
      });
    }
  } catch (e) {
    lastAppliedIconLoading = null;
    console.error('[Icon] Exception:', e.message, e.stack);
  }
}

const ENABLE_FAKE_NATIVE = false;

function makeRequestId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return 'req-' + Math.random().toString(16).slice(2) + Date.now();
}

updateToolbarState();

let nativePort = null;
let nativeKeepaliveTimer = null;

function stopNativeKeepalive() {
  if (nativeKeepaliveTimer) {
    clearInterval(nativeKeepaliveTimer);
    nativeKeepaliveTimer = null;
  }
}

function startNativeKeepalive() {
  stopNativeKeepalive();
  nativeKeepaliveTimer = setInterval(() => {
    if (!nativePort) {
      stopNativeKeepalive();
      return;
    }
    try {
      nativePort.postMessage({
        version: 2,
        type: 'ping',
        requestId: 'keepalive-' + Date.now()
      });
    } catch (_) {
      stopNativeKeepalive();
    }
  }, 20000);
}
const pendingNativeRequests = new Map();

// Track current URL per tabId so we can detect top-level page navigations and drop stale queued items
const tabLastUrl = new Map();

// Host-to-browser chunked response reassembly (for full-res images / gallery pages > 650 KB)
const incomingResponsePackets = new Map();
const RESPONSE_PACKET_TTL_MS = 60000;

function cleanupExpiredResponsePackets() {
  const now = Date.now();
  for (const [groupId, entry] of incomingResponsePackets.entries()) {
    if (now - entry.createdAt > RESPONSE_PACKET_TTL_MS) {
      incomingResponsePackets.delete(groupId);
    }
  }
}

function reassembleNativeResponsePacket(pkt) {
  cleanupExpiredResponsePackets();
  const groupId = pkt && pkt.packetGroupId;
  const totalPackets = Math.max(1, Number(pkt && pkt.totalPackets) || 1);
  const pktIndex = Number(pkt && pkt.packetIndex);
  const chunk = typeof pkt?.dataChunk === 'string' ? pkt.dataChunk : '';
  if (!groupId || !Number.isInteger(pktIndex) || pktIndex < 0 || pktIndex >= totalPackets) {
    return null;
  }

  let entry = incomingResponsePackets.get(groupId);
  if (!entry) {
    entry = {
      totalPackets,
      chunks: new Array(totalPackets),
      receivedCount: 0,
      createdAt: Date.now()
    };
    incomingResponsePackets.set(groupId, entry);
  }

  if (entry.chunks[pktIndex] === undefined) {
    entry.chunks[pktIndex] = chunk;
    entry.receivedCount += 1;
  }

  if (entry.receivedCount < entry.totalPackets) {
    return null;
  }

  incomingResponsePackets.delete(groupId);
  try {
    return JSON.parse(entry.chunks.join(''));
  } catch (err) {
    console.error('[Native] Failed parsing reassembled response packet:', err);
    return null;
  }
}

function handleNativePortMessage(response) {
  const resType = response && response.type;
  if (resType === 'nativeResponsePacket') {
    const fullResponse = reassembleNativeResponsePacket(response);
    if (fullResponse) {
      handleNativePortMessage(fullResponse);
    }
    return;
  }

  if (response && typeof response === 'object') {
    lastNativePongAt = Date.now();
    if (typeof response.version === 'string' && response.version) {
      lastKnownHostVersion = response.version;
    }
  }

  const reqId = response && response.requestId;

  // Real-time queue status updates (exact item count remaining)
  if (resType === 'queueStatus') {
    if (typeof response.remainingCount === 'number') {
      setExactRemainingItemCount(response.remainingCount);
    }
    return;
  }

  // Real-time single-item classification result
  if (resType === 'classifyItemResult') {
    if (typeof response.remainingCount === 'number') {
      setExactRemainingItemCount(response.remainingCount);
    } else {
      endClassificationActivity(1);
    }

    const targetTabId = response.tabId;
    if (masterEnabled && targetTabId != null && ext.tabs && ext.tabs.sendMessage) {
      ext.tabs.sendMessage(targetTabId, {
        type: 'CLASSIFY_ITEM_RESULT',
        payload: response
      }).catch(() => {});
    }
    return;
  }

  // Real-time replacement image streamed directly behind a positive `classifyItemResult`
  if (resType === 'classifyReplacementImage') {
    if (response.ok && response.libraryId && (response.imageKey || response.dataUrl)) {
      const sessionKey = response.pageId || (response.tabId != null ? `tab-${response.tabId}` : 'default');
      getPageUsedSet(sessionKey, response.libraryId).add(response.imageKey || response.dataUrl);
    }
    const targetTabId = response.tabId;
    if (masterEnabled && targetTabId != null && ext.tabs && ext.tabs.sendMessage) {
      ext.tabs.sendMessage(targetTabId, {
        type: 'CLASSIFY_REPLACEMENT_IMAGE',
        payload: response
      }).catch(() => {});
    }
    return;
  }

  if (resType === 'jobCancelled') {
    const jobId = response.jobId;
    console.log(`[Native] Job ${jobId} cancellation confirmed`);
    if (jobId === 'ALL') {
      setExactRemainingItemCount(0);
    }
    return;
  }

  if (resType === 'downloadProgress' || resType === 'imageLibraryProgress') {
    const reqEntry = reqId ? pendingNativeRequests.get(reqId) : null;
    if (reqEntry && typeof reqEntry.onProgress === 'function') {
      reqEntry.onProgress(response);
    }
    return;
  }
  if (resType === 'bellowsProgress') {
    invalidateBellowsStatusCache();
    try {
      ext.runtime.sendMessage({ type: 'BELLOWS_PROGRESS', payload: response }).catch(() => {});
      if (ext.tabs && ext.tabs.query) {
        ext.tabs.query({}, (tabs) => {
          (tabs || []).forEach((t) => {
            if (t && t.id != null) ext.tabs.sendMessage(t.id, { type: 'BELLOWS_PROGRESS', payload: response }).catch(() => {});
          });
        });
      }
    } catch (_) {}
    return;
  }

  if (reqId && String(reqId).startsWith('keepalive-')) {
    return;
  }

  let matchedReqId = reqId;
  if (!matchedReqId || !pendingNativeRequests.has(matchedReqId)) {
    if (response && (response.type === 'pong' || response.ok)) {
      for (const [id] of pendingNativeRequests.entries()) {
        if (id.startsWith('req-ping-') || pendingNativeRequests.size === 1) {
          matchedReqId = id;
          break;
        }
      }
    }
  }
  if (!matchedReqId || !pendingNativeRequests.has(matchedReqId)) {
    if (response && response.type === 'pong') return;
    console.warn('[Native] Unmatched response:', response);
    return;
  }
  const { resolve, timeoutId } = pendingNativeRequests.get(matchedReqId);
  if (timeoutId) clearTimeout(timeoutId);
  pendingNativeRequests.delete(matchedReqId);
  resolve(response);
}

function ensureNativePort() {
  if (nativePort) return nativePort;

  const canConnect = ext && ext.runtime && typeof ext.runtime.connectNative === 'function';
  if (!canConnect) {
    return null;
  }

  nativePort = ext.runtime.connectNative(HOST_NAME);
  try {
    if (ext.storage && ext.storage.local) {
      ext.storage.local.set({ fvf_last_host_connected: true }).catch(() => {});
    }
  } catch (_) {}

  nativePort.onMessage.addListener(handleNativePortMessage);

  nativePort.onDisconnect.addListener(() => {
    const err = ext.runtime.lastError;
    console.warn('[Native] Port disconnected', err);
    stopNativeKeepalive();
    nativePort = null;
    lastNativePongAt = 0;
    lastKnownHostVersion = '';
    invalidateModelCaches();
    invalidateImageLibraryCaches();
    invalidateBellowsStatusCache();
    incomingResponsePackets.clear();
    try {
      if (ext.storage && ext.storage.local) {
        ext.storage.local.set({ fvf_last_host_connected: false }).catch(() => {});
      }
    } catch (_) {}

    for (const [reqId, { reject, timeoutId }] of pendingNativeRequests) {
      if (timeoutId) clearTimeout(timeoutId);
      reject(new Error(err?.message || 'Native host disconnected'));
      pendingNativeRequests.delete(reqId);
    }

    setExactRemainingItemCount(0);
  });

  // Start MV3 Service Worker keepalive heartbeat and sync active tab context
  startNativeKeepalive();
  syncActiveTabContext();

  return nativePort;
}

async function restartNativeHost() {
  incomingResponsePackets.clear();
  for (const [reqId, { reject, timeoutId }] of pendingNativeRequests) {
    if (timeoutId) clearTimeout(timeoutId);
    reject(new Error('Native host restarting'));
    pendingNativeRequests.delete(reqId);
  }
  setExactRemainingItemCount(0);

  stopNativeKeepalive();
  lastNativePongAt = 0;
  lastKnownHostVersion = '';
  invalidateModelCaches();
  invalidateImageLibraryCaches();
  invalidateBellowsStatusCache();
  if (nativePort) {
    try {
      nativePort.disconnect();
    } catch (_) {}
    nativePort = null;
  }

  await new Promise((resolve) => setTimeout(resolve, 250));
  return sendToNative({ type: 'ping', version: 2 }, { timeoutMs: 4000 });
}

function sendToNative(message, options = {}) {
  if (ENABLE_FAKE_NATIVE) {
    return Promise.resolve({
      version: 2,
      type: 'listModels',
      classifiers: []
    });
  }

  const timeoutMs = options.timeoutMs || 60000;
  const onProgress = options.onProgress || null;

  const port = ensureNativePort();
  if (port) {
    return new Promise((resolve, reject) => {
      const requestId = message.requestId || makeRequestId();
      message.requestId = requestId;

      const timeoutId = setTimeout(() => {
        if (pendingNativeRequests.has(requestId)) {
          pendingNativeRequests.delete(requestId);
          reject(new Error('Native host timeout'));
        }
      }, timeoutMs);

      pendingNativeRequests.set(requestId, { resolve, reject, timeoutId, onProgress });
      port.postMessage(message);
    });
  }

  const canSend = ext && ext.runtime && typeof ext.runtime.sendNativeMessage === 'function';
  if (!canSend) {
    return Promise.reject(new Error('Native messaging API unavailable: ext.runtime.connectNative/sendNativeMessage not available.'));
  }

  return new Promise((resolve, reject) => {
    ext.runtime.sendNativeMessage(HOST_NAME, message, (response) => {
      const err = ext.runtime.lastError;
      if (err) {
        reject(new Error(`Native host error: ${err.message || JSON.stringify(err)}`));
        return;
      }
      resolve(response);
    });
  });
}

function sendToNativeFireAndForget(message) {
  const port = ensureNativePort();
  if (port) {
    try {
      port.postMessage(message);
      return true;
    } catch (err) {
      console.warn('[Native] port.postMessage failed; resetting port:', err);
      nativePort = null;
    }
  }

  const canSend = ext && ext.runtime && typeof ext.runtime.sendNativeMessage === 'function';
  if (!canSend) return false;

  ext.runtime.sendNativeMessage(HOST_NAME, message, () => {
    const err = ext.runtime.lastError;
    if (err) {
      console.warn('[Native] sendNativeMessage error:', err);
    }
  });
  return true;
}

// ============================================================================
// CORS-Safe Background Image Capture (Zero Native Host Internet Fetching)
// ============================================================================

async function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
    reader.onerror = () => reject(reader.error || new Error('FileReader failed'));
    reader.readAsDataURL(blob);
  });
}

const MAX_CONCURRENT_IMAGE_FETCHES = 6;
let activeImageFetchCount = 0;
let imageFetchSeq = 0;
const imageFetchWaitQueue = [];
const hoveredItemByTab = new Map(); // tabId -> { pageId, itemId }
const boostedItemsByTab = new Map(); // tabId -> Set<itemId>
const transparentImageUrlCache = new Map(); // imageUrl -> boolean

function recordTransparentImageUrl(imageUrl, hasAlpha) {
  if (!imageUrl) return;
  if (transparentImageUrlCache.size > 1000) {
    const oldest = transparentImageUrlCache.keys().next().value;
    if (oldest !== undefined) transparentImageUrlCache.delete(oldest);
  }
  transparentImageUrlCache.set(imageUrl, Boolean(hasAlpha));
}

function detectBitmapPerimeterTransparency(bitmap) {
  if (!bitmap || !bitmap.width || !bitmap.height) return false;
  try {
    const sampleSize = 16;
    let ctx = null;
    let cleanup = null;
    if (typeof OffscreenCanvas !== 'undefined') {
      const off = new OffscreenCanvas(sampleSize, sampleSize);
      ctx = off.getContext('2d', { willReadFrequently: true });
      cleanup = () => { off.width = 0; off.height = 0; };
    } else if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      const c = document.createElement('canvas');
      c.width = sampleSize;
      c.height = sampleSize;
      ctx = c.getContext('2d', { willReadFrequently: true });
      cleanup = () => { c.width = 0; c.height = 0; };
    }
    if (!ctx) return false;
    ctx.clearRect(0, 0, sampleSize, sampleSize);
    ctx.drawImage(bitmap, 0, 0, sampleSize, sampleSize);
    const data = ctx.getImageData(0, 0, sampleSize, sampleSize).data;
    cleanup();
    for (let y = 0; y < sampleSize; y += 1) {
      for (let x = 0; x < sampleSize; x += 1) {
        if (x === 0 || y === 0 || x === sampleSize - 1 || y === sampleSize - 1) {
          const alpha = data[(y * sampleSize + x) * 4 + 3];
          if (alpha < 245) return true;
        }
      }
    }
  } catch (_) {}
  return false;
}

function isTabCurrentlyActive(tabId, windowId) {
  if (tabId == null) return true;
  if (windowId != null && lastSyncedActiveTabByWindow.has(windowId)) {
    return lastSyncedActiveTabByWindow.get(windowId) === tabId;
  }
  if (lastSyncedGlobalTabKey) {
    return lastSyncedGlobalTabKey.endsWith(`:${tabId}`);
  }
  return true;
}

function computeImageFetchPriority(meta) {
  if (!meta) return 2;
  const active = isTabCurrentlyActive(meta.tabId, meta.windowId);
  if (!active) return 3;
  if (meta.tabId != null) {
    const hover = hoveredItemByTab.get(meta.tabId);
    if (hover && hover.itemId && hover.itemId === meta.itemId && (!hover.pageId || !meta.pageId || hover.pageId === meta.pageId)) {
      return 0;
    }
    const boosted = boostedItemsByTab.get(meta.tabId);
    if (meta.inViewport || (boosted && boosted.has(meta.itemId))) {
      return 1;
    }
  } else if (meta.inViewport) {
    return 1;
  }
  return 2;
}

function dropPendingImageFetches({ tabId = null, pageId = null, itemIds = null } = {}) {
  const idSet = Array.isArray(itemIds) && itemIds.length > 0 ? new Set(itemIds) : null;
  for (let i = imageFetchWaitQueue.length - 1; i >= 0; i--) {
    const entry = imageFetchWaitQueue[i];
    const meta = entry && entry.meta;
    if (!meta) continue;
    const matchPage = Boolean(pageId && meta.pageId === pageId);
    const matchTab = Boolean(tabId != null && meta.tabId === tabId && !pageId);
    if (!matchPage && !matchTab) continue;
    if (idSet && !idSet.has(meta.itemId)) continue;
    imageFetchWaitQueue.splice(i, 1);
    try { entry.cancelTask(); } catch (_) {}
  }
  if (tabId != null && !idSet && !pageId) {
    hoveredItemByTab.delete(tabId);
    boostedItemsByTab.delete(tabId);
  }
}

function popNextImageFetchEntry() {
  if (imageFetchWaitQueue.length === 0) return null;
  let bestIdx = 0;
  let bestPrio = computeImageFetchPriority(imageFetchWaitQueue[0].meta);
  let bestSeq = imageFetchWaitQueue[0].seq;
  for (let i = 1; i < imageFetchWaitQueue.length; i++) {
    const candidate = imageFetchWaitQueue[i];
    const prio = computeImageFetchPriority(candidate.meta);
    if (prio < bestPrio || (prio === bestPrio && candidate.seq < bestSeq)) {
      bestIdx = i;
      bestPrio = prio;
      bestSeq = candidate.seq;
    }
  }
  const [chosen] = imageFetchWaitQueue.splice(bestIdx, 1);
  return chosen || null;
}

function runWithImageFetchSlot(fn, meta = null) {
  return new Promise((resolve, reject) => {
    const startTask = () => {
      if (meta && meta.cancelScopeKey && meta.itemId && wasItemSupersededSince(meta.cancelScopeKey, meta.itemId, meta.requestStartedAt || 0)) {
        resolve(null);
        const next = popNextImageFetchEntry();
        if (next) next.startTask();
        return;
      }
      activeImageFetchCount += 1;
      Promise.resolve()
        .then(fn)
        .then(resolve, reject)
        .finally(() => {
          activeImageFetchCount = Math.max(0, activeImageFetchCount - 1);
          const next = popNextImageFetchEntry();
          if (next) next.startTask();
        });
    };
    const cancelTask = () => resolve(null);
    if (activeImageFetchCount < MAX_CONCURRENT_IMAGE_FETCHES) {
      startTask();
    } else {
      imageFetchWaitQueue.push({ startTask, cancelTask, meta, seq: ++imageFetchSeq });
    }
  });
}

/**
 * Fetches an image URL inside the privileged background context (where `<all_urls>`
 * host permissions bypass page CORS restrictions) and downscales/compresses it to
 * a compact JPEG data URL so the Native Host never needs internet access.
 */
async function fetchCrossOriginImageAsBase64(imageUrl, maxDim = 768, quality = 1.0, timeoutMs = 8000, priorityMeta = null) {
  if (!imageUrl || typeof imageUrl !== 'string') return null;
  if (imageUrl.startsWith('data:')) return imageUrl;
  if (!imageUrl.startsWith('http://') && !imageUrl.startsWith('https://')) return null;

  return runWithImageFetchSlot(async () => {
    const clampedQuality = Math.max(0.2, Math.min(1.0, typeof quality === 'number' ? quality : 1.0));

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
      let response;
      try {
        response = await fetch(imageUrl, {
          signal: controller.signal,
          credentials: 'omit',
          headers: { Accept: 'image/*,*/*;q=0.8' }
        });
      } finally {
        clearTimeout(timeoutId);
      }

    if (!response || !response.ok) return null;
    const blob = await response.blob();
    if (!blob || blob.size === 0) return null;

    const contentType = (blob.type || response.headers?.get?.('content-type') || '').toLowerCase();
    if (
      contentType.startsWith('text/') ||
      contentType.includes('html') ||
      contentType.includes('json') ||
      contentType.includes('xml') ||
      contentType.includes('svg') ||
      (contentType && !contentType.startsWith('image/') && !contentType.startsWith('application/octet-stream'))
    ) {
      return null;
    }

    // Preserve untouched original bytes when within maxDim; otherwise downscale cleanly
    if (typeof createImageBitmap === 'function') {
      try {
        const bitmap = await createImageBitmap(blob);
        let w = bitmap.width || 0;
        let h = bitmap.height || 0;
        if (w >= 32 && h >= 32) {
          const mime = (blob.type || '').toLowerCase();
          if (mime && mime !== 'image/jpeg' && mime !== 'image/jpg') {
            recordTransparentImageUrl(imageUrl, detectBitmapPerimeterTransparency(bitmap));
          } else {
            recordTransparentImageUrl(imageUrl, false);
          }
          const isDirectFormat = mime === 'image/jpeg' || mime === 'image/jpg' || mime === 'image/png' || mime === 'image/webp';
          if (w <= maxDim && h <= maxDim && clampedQuality >= 0.99 && isDirectFormat && blob.size <= 1572864) {
            bitmap.close?.();
            return await blobToDataUrl(blob);
          }
          if (w > maxDim || h > maxDim) {
            if (w >= h) {
              h = Math.round((h * maxDim) / w);
              w = maxDim;
            } else {
              w = Math.round((w * maxDim) / h);
              h = maxDim;
            }
          }
          if (typeof OffscreenCanvas !== 'undefined') {
            const offCanvas = new OffscreenCanvas(Math.max(1, w), Math.max(1, h));
            const ctx = offCanvas.getContext('2d');
            ctx.drawImage(bitmap, 0, 0, w, h);
            bitmap.close?.();
            const outBlob = await offCanvas.convertToBlob({
              type: 'image/jpeg',
              quality: clampedQuality
            });
            offCanvas.width = 0;
            offCanvas.height = 0;
            return await blobToDataUrl(outBlob);
          } else if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, w);
            canvas.height = Math.max(1, h);
            const ctx = canvas.getContext('2d');
            ctx.drawImage(bitmap, 0, 0, w, h);
            bitmap.close?.();
            const dataUrl = canvas.toDataURL('image/jpeg', clampedQuality);
            canvas.width = 0;
            canvas.height = 0;
            return dataUrl;
          }
        }
        bitmap.close?.();
      } catch (_) {
        // Non-decodable payload (e.g. corrupt/non-image response): allow caller fallback
        return null;
      }
    }

      return await blobToDataUrl(blob);
    } catch (err) {
      console.warn('[Background] CORS image fetch fallback failed for:', imageUrl.substring(0, 80), err?.message || err);
      return null;
    }
  }, priorityMeta);
}

// ============================================================================
// Single-Item Packet Streaming & Browser Context Priority Sync
// ============================================================================

const lastSyncedActiveTabByWindow = new Map();
let lastSyncedGlobalTabKey = '';

function notifyActiveTabContextIfChanged(tabId, windowId, force = false) {
  if (tabId == null || windowId == null) return;
  const key = `${windowId}:${tabId}`;
  if (!force && lastSyncedGlobalTabKey === key && lastSyncedActiveTabByWindow.get(windowId) === tabId) {
    return;
  }
  lastSyncedActiveTabByWindow.set(windowId, tabId);
  lastSyncedGlobalTabKey = key;
  sendToNativeFireAndForget({
    version: 2,
    type: 'updateTabContext',
    sourceId: SOURCE_ID,
    activeTabId: tabId,
    windowId: windowId,
    timestamp: Date.now()
  });
}

async function handleClassifySingleItem(message, sender) {
  const requestStartedAt = Date.now();
  const tabId = sender && sender.tab ? sender.tab.id : (message.tabId ?? null);
  const windowId = sender && sender.tab ? sender.tab.windowId : (message.windowId ?? null);
  const pageId = message.pageId || null;
  const cancelScopeKey = pageId || (tabId != null ? `tab-${tabId}` : '');

  if (sender && sender.tab && sender.tab.active && tabId != null && windowId != null) {
    notifyActiveTabContextIfChanged(tabId, windowId, false);
  }
  const itemId = message.itemId || message.id;
  const modality = message.modality || 'image';
  const inViewport = Boolean(message.inViewport);
  const modelConfig = message.model || {};

  if (!itemId) {
    return { ok: false, error: 'Missing itemId' };
  }

  if (!masterEnabled) {
    return { ok: false, error: 'disabled_by_master_switch' };
  }

  if (await isPowerPolicyPaused()) {
    return { ok: false, error: 'paused_by_power_policy' };
  }

  let dataPayload = message.data || message.text || '';

  // Capture image via background privileges (CORS bypass or Investigator high-res upgrade)
  if (modality === 'image' && (!dataPayload || !dataPayload.startsWith('data:'))) {
    const candidateUrl = message.src || message.url || itemId;
    const quality = typeof message.captureQuality === 'number' ? message.captureQuality : 1.0;
    const primaryTimeout = message.isInvestigatorUpgrade ? 4500 : 8000;
    const fetchMeta = { tabId, windowId, pageId, itemId, inViewport, cancelScopeKey, requestStartedAt };
    let fetchedDataUrl = await fetchCrossOriginImageAsBase64(candidateUrl, 768, quality, primaryTimeout, fetchMeta);

    // If an Investigator high-res URL 404s or times out, fall back to original thumbnail seamlessly
    if (!fetchedDataUrl && message.isInvestigatorUpgrade) {
      if (message.fallbackData && typeof message.fallbackData === 'string' && message.fallbackData.startsWith('data:')) {
        fetchedDataUrl = message.fallbackData;
      } else if (message.fallbackSrc && message.fallbackSrc !== candidateUrl) {
        fetchedDataUrl = await fetchCrossOriginImageAsBase64(message.fallbackSrc, 768, quality, 8000, fetchMeta);
      }
    }

    if (!fetchedDataUrl) {
      return { ok: false, error: 'cors_image_capture_failed' };
    }
    dataPayload = fetchedDataUrl;
  }

  if (!dataPayload) {
    return { ok: false, error: 'Empty item payload' };
  }

  if (wasItemSupersededSince(cancelScopeKey, itemId, requestStartedAt)) {
    return { ok: false, error: 'cancelled_superseded' };
  }

  // Split large single items into safe packet chunks under the 1 MB Native Messaging limit
  const totalLength = dataPayload.length;
  const totalPackets = Math.max(1, Math.ceil(totalLength / MAX_PACKET_CHUNK_CHARS));
  const packetGroupId = `${SOURCE_ID}:${pageId || tabId || '0'}:${itemId}:${Date.now()}`;

  // Optimistically increment badge counter until Native Host replies with authoritative `queueStatus`
  beginClassificationActivity(1);

  for (let pktIdx = 0; pktIdx < totalPackets; pktIdx++) {
    const start = pktIdx * MAX_PACKET_CHUNK_CHARS;
    const chunk = dataPayload.slice(start, start + MAX_PACKET_CHUNK_CHARS);
    const packetMsg = {
      version: 2,
      type: 'submitItemPacket',
      packetGroupId,
      packetIndex: pktIdx,
      totalPackets,
      sourceId: SOURCE_ID,
      windowId,
      tabId,
      pageId,
      itemId,
      modality,
      inViewport,
      dataChunk: chunk,
      timestamp: Date.now()
    };
    // Attach full model/ensemble configuration and layout aspect ratio on the first packet
    if (pktIdx === 0) {
      packetMsg.model = modelConfig;
      if (typeof message.aspectRatio === 'number' && Number.isFinite(message.aspectRatio)) {
        packetMsg.aspectRatio = message.aspectRatio;
      }
    }
    const sent = sendToNativeFireAndForget(packetMsg);
    if (!sent) {
      endClassificationActivity(1);
      return { ok: false, error: 'Native port unavailable' };
    }
  }

  return {
    ok: true,
    itemId,
    totalPackets,
    transparentBg: Boolean(transparentImageUrlCache.get(message.src || message.url || itemId))
  };
}

async function syncActiveTabContext() {
  if (!ext.tabs || !ext.tabs.query) return;
  try {
    let activeTabs = await ext.tabs.query({ active: true, lastFocusedWindow: true });
    if (!activeTabs || activeTabs.length === 0) {
      activeTabs = await ext.tabs.query({ active: true });
    }
    if (activeTabs && activeTabs.length > 0) {
      const t = activeTabs[0];
      if (t && t.id != null) {
        notifyActiveTabContextIfChanged(t.id, t.windowId, false);
      }
    }
  } catch (_) {}
}

const tabDelayedScanTimers = new Map();

// Listen for tab switching, window focus changes, tab closures, and top-level URL navigations
if (ext.tabs) {
  if (ext.tabs.onActivated) {
    ext.tabs.onActivated.addListener((activeInfo) => {
      if (!activeInfo || activeInfo.tabId == null) return;
      notifyActiveTabContextIfChanged(activeInfo.tabId, activeInfo.windowId, true);
      if (masterEnabled && ext.tabs && ext.tabs.sendMessage) {
        ext.tabs.sendMessage(activeInfo.tabId, { type: 'TRIGGER_DOM_SCAN' }).catch(() => {});
      }
    });
  }

  if (ext.tabs.onCreated) {
    ext.tabs.onCreated.addListener((tab) => {
      if (tab && tab.active) {
        setTimeout(syncActiveTabContext, 150);
      }
    });
  }

  if (ext.tabs.onRemoved) {
    ext.tabs.onRemoved.addListener((tabId) => {
      if (bellowsCollectorTabs.delete(tabId)) {
        persistBellowsCollectorTabs();
      }
      if (tabDelayedScanTimers.has(tabId)) {
        clearTimeout(tabDelayedScanTimers.get(tabId));
        tabDelayedScanTimers.delete(tabId);
      }
      tabLastUrl.delete(tabId);
      dropPendingImageFetches({ tabId });
      sendToNativeFireAndForget({
        version: 2,
        type: 'dropContext',
        sourceId: SOURCE_ID,
        tabId,
        timestamp: Date.now()
      });
    });
  }

  if (ext.tabs.onUpdated) {
    ext.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
      if (changeInfo.url) {
        tabLastUrl.set(tabId, changeInfo.url);
      } else if (tab && tab.url && !tabLastUrl.has(tabId)) {
        tabLastUrl.set(tabId, tab.url);
      }
      // Note: Do NOT send tab-wide dropContext without pageId here!
      // On initial page load (with redirects/query changes) or YouTube SPA pushState navigations,
      // tabs.onUpdated fires after content.js has already queued images for the new page,
      // which previously wiped out the new page's pending queue in echo_host_V2.py.
      // Specific pageId drops are handled cleanly by content.js on pagehide/resetState.

      if (changeInfo.status === 'complete' || changeInfo.url) {
        if (tab && tab.active) {
          syncActiveTabContext();
        }
        if (masterEnabled && ext.tabs && ext.tabs.sendMessage) {
          ext.tabs.sendMessage(tabId, { type: 'TRIGGER_DOM_SCAN' }).catch(() => {});
          if (tabDelayedScanTimers.has(tabId)) {
            clearTimeout(tabDelayedScanTimers.get(tabId));
          }
          const timerId = setTimeout(() => {
            tabDelayedScanTimers.delete(tabId);
            if (masterEnabled) {
              ext.tabs.sendMessage(tabId, { type: 'TRIGGER_DOM_SCAN' }).catch(() => {});
            }
          }, 700);
          tabDelayedScanTimers.set(tabId, timerId);
        }
      }
    });
  }
}

if (ext.windows) {
  if (ext.windows.onCreated) {
    ext.windows.onCreated.addListener(() => {
      setTimeout(syncActiveTabContext, 200);
    });
  }

  if (ext.windows.onFocusChanged) {
    ext.windows.onFocusChanged.addListener((windowId) => {
      if (windowId === ext.windows.WINDOW_ID_NONE || windowId < 0) return;
      if (ext.tabs && ext.tabs.query) {
        ext.tabs.query({ active: true, windowId })
          .then((tabs) => {
            if (tabs && tabs.length > 0 && tabs[0].id != null) {
              notifyActiveTabContextIfChanged(tabs[0].id, windowId, true);
            }
          })
          .catch(() => {});
      }
    });
  }
}

let masterEnabled = true;

function cancelAllNativeWork(options = {}) {
  const unloadModels = Boolean(options && options.unloadModels);
  sendToNativeFireAndForget({
    version: 2,
    type: 'cancelJob',
    jobId: 'ALL',
    unloadModels,
    timestamp: Date.now()
  });
  setExactRemainingItemCount(0);
}

const POPUP_SETTINGS_KEYS = [
  'enabled',
  'altTextOnly',
  'ignoreSmallImages',
  'investigator',
  'minImageDimension',
  'pauseOnBattery',
  'pauseBelowThreshold',
  'batteryThreshold',
  'pauseOnVramPressure',
  'classificationDelay',
  'imageCaptureQuality',
  'verboseLogs',
  'lazyLoad',
  'disableUpdateNotifications',
  'cornerDockedBadge',
  'enableManualBlurContextMenu',
  'orangeCategoryHighlights',
  'disableOptionParticles',
  'minTextLength',
  'classifierTimings',
  'ensembleConfigsV2'
];
const POPUP_LOCAL_KEYS = POPUP_SETTINGS_KEYS.concat([
  'communityReportingEnabled',
  'communityHfToken',
  'communityHfUsername',
  'fvf_last_host_connected'
]);
const POPUP_KEY_SET = new Set(POPUP_LOCAL_KEYS);

let powerSettings = {
  pauseOnBattery: false,
  pauseBelowThreshold: false,
  batteryThreshold: 0,
  pauseOnVramPressure: false
};

let popupSettingsCache = {};
let popupSettingsCacheLoaded = false;

const popupSettingsReadyPromise = Promise.all([
  ext.storage?.sync?.get ? ext.storage.sync.get(POPUP_SETTINGS_KEYS).catch(() => ({})) : Promise.resolve({}),
  ext.storage?.local?.get ? ext.storage.local.get(POPUP_LOCAL_KEYS).catch(() => ({})) : Promise.resolve({})
]).then(([syncRes, localRes]) => {
  const safeSync = syncRes && typeof syncRes === 'object' ? syncRes : {};
  const safeLocal = localRes && typeof localRes === 'object' ? localRes : {};
  const merged = { ...safeSync, ...safeLocal };
  if (!Array.isArray(merged.ensembleConfigsV2) || !merged.ensembleConfigsV2.length) {
    if (Array.isArray(safeLocal.ensembleConfigsV2) && safeLocal.ensembleConfigsV2.length) {
      merged.ensembleConfigsV2 = safeLocal.ensembleConfigsV2;
    } else if (Array.isArray(safeSync.ensembleConfigsV2) && safeSync.ensembleConfigsV2.length) {
      merged.ensembleConfigsV2 = safeSync.ensembleConfigsV2;
    }
  }
  popupSettingsCache = merged;
  popupSettingsCacheLoaded = true;

  if (typeof merged.enabled === 'boolean') {
    masterEnabled = merged.enabled;
  }
  if (!masterEnabled) {
    cancelAllNativeWork();
  }
  if (typeof merged.pauseOnBattery === 'boolean') powerSettings.pauseOnBattery = merged.pauseOnBattery;
  if (typeof merged.pauseBelowThreshold === 'boolean') powerSettings.pauseBelowThreshold = merged.pauseBelowThreshold;
  if (typeof merged.batteryThreshold === 'number') powerSettings.batteryThreshold = merged.batteryThreshold;
  if (typeof merged.pauseOnVramPressure === 'boolean') powerSettings.pauseOnVramPressure = merged.pauseOnVramPressure;
}).catch(() => {
  popupSettingsCacheLoaded = true;
});

ext.storage.onChanged.addListener((changes, area) => {
  if (changes && typeof changes === 'object') {
    for (const key of Object.keys(changes)) {
      if (!POPUP_KEY_SET.has(key)) continue;
      const val = changes[key] ? changes[key].newValue : undefined;
      if (val === undefined) {
        delete popupSettingsCache[key];
      } else {
        popupSettingsCache[key] = val;
      }
    }
  }
  if (changes.enabled) {
    masterEnabled = Boolean(changes.enabled.newValue);
    if (!masterEnabled) {
      cancelAllNativeWork({ unloadModels: true });
    }
  }
  if (changes.enableManualBlurContextMenu) {
    syncBlurContextMenu().catch(() => {});
  }
  if (area === 'local') {
    if (changes.pauseOnBattery) powerSettings.pauseOnBattery = Boolean(changes.pauseOnBattery.newValue);
    if (changes.pauseBelowThreshold) powerSettings.pauseBelowThreshold = Boolean(changes.pauseBelowThreshold.newValue);
    if (changes.batteryThreshold) powerSettings.batteryThreshold = Number(changes.batteryThreshold.newValue);
    if (changes.pauseOnVramPressure) powerSettings.pauseOnVramPressure = Boolean(changes.pauseOnVramPressure.newValue);
    if (changes.communityReportingEnabled || changes.communityHfUsername) {
      syncCommunityReportContextMenu().catch(() => {});
    }
  }
});

function hasActivePowerPolicy() {
  return Boolean(
    powerSettings.pauseOnBattery ||
    (powerSettings.pauseBelowThreshold && powerSettings.batteryThreshold > 0) ||
    powerSettings.pauseOnVramPressure
  );
}

function computeIsPowerPausedSync() {
  const power = cachedPowerStatus;
  return Boolean(
    (powerSettings.pauseOnBattery && !power.is_plugged_in) ||
    (powerSettings.pauseBelowThreshold && powerSettings.batteryThreshold > 0 && typeof power.battery_percent === 'number' && power.battery_percent <= powerSettings.batteryThreshold) ||
    (powerSettings.pauseOnVramPressure && Boolean(power.vram_pressure))
  );
}

globalThis.__fvfGetPopupBootstrap = function () {
  const now = Date.now();
  return {
    ok: true,
    settingsLoaded: popupSettingsCacheLoaded,
    settings: popupSettingsCache,
    hostConnected: Boolean((nativePort && lastNativePongAt > 0) || popupSettingsCache.fvf_last_host_connected),
    hostFresh: Boolean(nativePort && lastNativePongAt && (now - lastNativePongAt) < 15000),
    hostVersion: lastKnownHostVersion || '',
    activity: {
      ok: true,
      masterEnabled,
      isLoading: activeClassifyCount > 0,
      activeCount: activeClassifyCount,
      isPaused: computeIsPowerPausedSync(),
      power: cachedPowerStatus
    },
    modelsPayload: (cachedListModels.data && (now - cachedListModels.timestamp) < IPC_CACHE_TTL_MS) ? cachedListModels.data : null,
    librariesPayload: (cachedImageLibraries.data && (now - cachedImageLibraries.timestamp) < IPC_CACHE_TTL_MS) ? cachedImageLibraries.data : null,
    bellowsPayload: (cachedBellowsStatus.data && (now - cachedBellowsStatus.timestamp) < 15000) ? cachedBellowsStatus.data : null
  };
};

let cachedPowerStatus = {
  ok: true,
  is_plugged_in: true,
  has_battery: false,
  battery_percent: 100,
  charging: false,
  vram_pressure: false,
  pressure_reason: '',
  timestamp: 0
};

let lastVramAutoUnloadedAt = 0;

async function getSystemPowerStatus() {
  const now = Date.now();
  if (now - cachedPowerStatus.timestamp < 3000) {
    return cachedPowerStatus;
  }

  let batterySnap = null;
  if (typeof navigator !== 'undefined' && typeof navigator.getBattery === 'function') {
    try {
      const b = await navigator.getBattery();
      batterySnap = {
        ok: true,
        is_plugged_in: Boolean(b.charging),
        has_battery: true,
        battery_percent: Math.round(b.level * 100),
        charging: Boolean(b.charging),
        vram_pressure: false,
        pressure_reason: '',
        source: 'browser_api',
        timestamp: now
      };
    } catch (_) {}
  }

  if (batterySnap && !powerSettings.pauseOnVramPressure) {
    cachedPowerStatus = batterySnap;
    return cachedPowerStatus;
  }

  // Native Host check (provides power on desktop/Firefox AND external VRAM/memory pressure)
  try {
    const res = await sendToNative({
      type: 'getPowerStatus',
      version: 2,
      checkVram: Boolean(powerSettings.pauseOnVramPressure),
      requestId: makeRequestId()
    }, { timeoutMs: 3000 });
    if (res && res.ok) {
      const vramPressure = Boolean(res.vram_pressure);
      if (vramPressure && powerSettings.pauseOnVramPressure && (now - lastVramAutoUnloadedAt) > 10000) {
        lastVramAutoUnloadedAt = now;
        cancelAllNativeWork({ unloadModels: true });
      }
      cachedPowerStatus = {
        ok: true,
        is_plugged_in: batterySnap ? batterySnap.is_plugged_in : (res.is_plugged_in !== false),
        has_battery: batterySnap ? batterySnap.has_battery : Boolean(res.has_battery),
        battery_percent: batterySnap ? batterySnap.battery_percent : (typeof res.battery_percent === 'number' ? res.battery_percent : 100),
        charging: batterySnap ? batterySnap.charging : Boolean(res.charging),
        vram_pressure: vramPressure,
        pressure_reason: res.pressure_reason || '',
        source: batterySnap ? `${batterySnap.source}+${res.source || 'native_host'}` : (res.source || 'native_host'),
        timestamp: now
      };
      return cachedPowerStatus;
    }
  } catch (_) {}

  if (batterySnap) {
    cachedPowerStatus = batterySnap;
  }
  return cachedPowerStatus;
}

async function isPowerPolicyPaused() {
  if (!powerSettings.pauseOnBattery && !powerSettings.pauseBelowThreshold && !powerSettings.pauseOnVramPressure) {
    return false;
  }
  const power = await getSystemPowerStatus();
  if (powerSettings.pauseOnBattery && !power.is_plugged_in) {
    return true;
  }
  if (powerSettings.pauseBelowThreshold && powerSettings.batteryThreshold > 0 && typeof power.battery_percent === 'number' && power.battery_percent <= powerSettings.batteryThreshold) {
    return true;
  }
  if (powerSettings.pauseOnVramPressure && power.vram_pressure) {
    return true;
  }
  return false;
}

async function openOnboardingExperience(targetScreen = 1) {
  const localOnboardingUrl = ext.runtime.getURL(`docs/index.html?screen=${targetScreen}`);
  if (ext.tabs && ext.tabs.create) {
    ext.tabs.create({ url: localOnboardingUrl });
  }
}

const bellowsCollectorTabs = new Map();
const BELLOWS_COLLECTOR_TABS_KEY = 'fvfBellowsCollectorTabsV1';

function persistBellowsCollectorTabs() {
  try {
    if (ext.storage && ext.storage.local && ext.storage.local.set) {
      Promise.resolve(
        ext.storage.local.set({ [BELLOWS_COLLECTOR_TABS_KEY]: Array.from(bellowsCollectorTabs.entries()) })
      ).catch(() => {});
    }
  } catch (_) {}
}

const collectorTabsReady = (async () => {
  try {
    if (ext.storage && ext.storage.local && ext.storage.local.get) {
      const res = await ext.storage.local.get([BELLOWS_COLLECTOR_TABS_KEY]);
      const entries = res && Array.isArray(res[BELLOWS_COLLECTOR_TABS_KEY]) ? res[BELLOWS_COLLECTOR_TABS_KEY] : [];
      for (const [tid, st] of entries) {
        if (tid != null && st && !bellowsCollectorTabs.has(Number(tid))) {
          bellowsCollectorTabs.set(Number(tid), st);
        }
      }
    }
  } catch (_) {}
})();
async function openBellowsWorkspace(opts = {}) {
  const qs = [];
  if (opts.modality) qs.push(`modality=${encodeURIComponent(opts.modality)}`);
  if (opts.resume) qs.push('resume=1');
  if (opts.jobId) qs.push(`jobId=${encodeURIComponent(opts.jobId)}`);
  const url = ext.runtime.getURL(`docs/bellows.html${qs.length ? '?' + qs.join('&') : ''}`);
  if (ext.tabs && ext.tabs.query && ext.tabs.update && ext.tabs.create) {
    const basePrefix = ext.runtime.getURL('docs/bellows.html');
    const existing = await ext.tabs.query({ url: `${basePrefix}*` }).catch(() => []);
    if (existing && existing.length > 0 && existing[0].id != null) {
      await ext.tabs.update(existing[0].id, { active: true, ...(opts.modality || opts.resume ? { url } : {}) });
      return;
    }
    await ext.tabs.create({ url });
  }
}
async function fetchFallbackCatalog() {
  const urls = [
    'https://raw.githubusercontent.com/LuckyCowMoo/Fire-vs-Fire/FVF-clean/native/official_models.json',
    'https://raw.githubusercontent.com/LuckyCowMoo/Fire-vs-Fire/main/native/official_models.json'
  ];
  for (const url of urls) {
    try {
      const resp = await fetch(`${url}?_t=${Date.now()}`, { cache: 'no-store' });
      if (resp && resp.ok) {
        return await resp.json();
      }
    } catch (_) {}
  }

  try {
    const localUrl = ext.runtime.getURL('docs/official_models.json');
    const resp = await fetch(`${localUrl}?_t=${Date.now()}`);
    if (resp && resp.ok) {
      return await resp.json();
    }
  } catch (_) {}

  return { catalog_version: 2, repository: 'LuckyCowMoo/Fire-vs-Fire', models: [] };
}

async function buildAndSaveAutoCategories(downloadedModelIds = [], customThreshold = 0.75) {
  const storageArea = ext.storage && (ext.storage.sync || ext.storage.local);

  // Rule 1: ONLY if there are no categories at all!
  const existingData = await new Promise((resolve) => {
    if (storageArea && storageArea.get) {
      storageArea.get(['ensembleConfigsV2'], (res) => resolve(res || {}));
    } else {
      resolve({});
    }
  });

  const existingCategories = existingData && existingData.ensembleConfigsV2;
  if (Array.isArray(existingCategories) && existingCategories.length > 0) {
    console.log('[AutoSetupCategories] Categories already configured (' + existingCategories.length + '). Skipping auto-setup.');
    return existingCategories;
  }

  // Fetch official catalog to inspect models and modalities
  let catalog = null;
  try {
    const catResp = await sendToNative({ type: 'getOfficialCatalog', version: 2, force: true }, { timeoutMs: 5000 });
    if (catResp && catResp.catalog && Array.isArray(catResp.catalog.models)) {
      catalog = catResp.catalog;
    }
  } catch (_) {}

  if (!catalog) {
    catalog = await fetchFallbackCatalog();
  }
  const models = Array.isArray(catalog.models) ? catalog.models : [];

  // Determine which models are ACTUALLY installed / downloaded
  const installedSet = new Set(Array.isArray(downloadedModelIds) ? downloadedModelIds : []);
  try {
    const catResp = await sendToNative({ type: 'getOfficialCatalog', version: 2, force: true }, { timeoutMs: 5000 });
    if (catResp && Array.isArray(catResp.installedModels)) {
      catResp.installedModels.forEach((id) => installedSet.add(id));
    }
  } catch (_) {}

  // If no models are actually installed, create NO categories
  if (installedSet.size === 0) {
    console.log('[AutoSetupCategories] No models installed on disk. Zero categories created.');
    return [];
  }

  // Base threshold is 75% (0.75) or higher
  const threshold = typeof customThreshold === 'number'
    ? Math.max(0.05, Math.min(0.99, customThreshold))
    : 0.75;
  const resolveModelThreshold = (m) => {
    const raw = m && (typeof m.suggested_threshold === 'number' ? m.suggested_threshold : m.default_threshold);
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw <= 1) {
      return Math.round(raw * 100) / 100;
    }
    return threshold;
  };

  const modalities = ['image', 'text', 'audio', 'video'];
  const newEnsembles = [];

  // Freshness comparator to select the NEWEST FvF model for a modality
  const compareModelFreshness = (a, b) => {
    const vA = String(a.version || '0').replace(/[^0-9.]/g, '').split('.').map(Number);
    const vB = String(b.version || '0').replace(/[^0-9.]/g, '').split('.').map(Number);
    for (let i = 0; i < Math.max(vA.length, vB.length); i++) {
      const numA = vA[i] || 0;
      const numB = vB[i] || 0;
      if (numA !== numB) return numB - numA;
    }
    const matchA = (a.id || '').match(/\d+/);
    const matchB = (b.id || '').match(/\d+/);
    const numA = matchA ? parseInt(matchA[0], 10) : 0;
    const numB = matchB ? parseInt(matchB[0], 10) : 0;
    return numB - numA;
  };

  const defaultModalityColors = {
    image: '#FF2E54',
    text: '#38BDF8',
    video: '#A855F7',
    audio: '#10B981'
  };

  for (const mod of modalities) {
    // Pick at most 1 category per modality (prefer newest AI detector, fallback to non-AI model)
    const installedForMod = models.filter((m) => (m.modality || 'image') === mod && installedSet.has(m.id));
    if (installedForMod.length === 0) {
      continue;
    }

    const installedAi = installedForMod.filter((m) => m.is_ai_detector !== false);
    const pool = installedAi.length > 0 ? installedAi : installedForMod;
    pool.sort(compareModelFreshness);
    const chosenModel = pool[0];

    const borderColor = defaultModalityColors[mod] || chosenModel.default_color || '#FF2E54';
    const ensemble = {
      id: `auto_${mod}_${chosenModel.id}`,
      name: chosenModel.label || (mod === 'text' ? 'AI text' : (chosenModel.category_name || 'AI generated')),
      modality: mod,
      enabled: true,
      threshold: resolveModelThreshold(chosenModel),
      priority: 5,
      classifiers: [chosenModel.id],
      weights: [1],
      styles: mod === 'text'
        ? {
            text: {
              applyBlur: true,
              blurMode: 'hover',
              blurAmount: 2,
              applyStrikethrough: true,
              strikethroughMode: 'hover',
              strikethroughColor: borderColor,
              applyUnderline: false,
              underlineMode: 'off',
              underlineColor: borderColor,
              applyHighlight: false,
              highlightMode: 'off',
              highlightColor: '#fff3a1'
            }
          }
        : {
            image: {
              applyBlur: true,
              blurAmount: 3,
              blurMode: 'hover',
              applyBorder: false,
              borderMultiplier: 1,
              borderColor,
              borderMode: 'off',
              applyBadge: true,
              badgeMode: 'always'
            }
          }
    };
    newEnsembles.push(ensemble);
  }

  if (newEnsembles.length === 0) {
    return [];
  }

  const storagePayload = {
    enabled: true,
    imageAiThreshold: threshold,
    textAiThreshold: threshold,
    ensembleConfigsV2: newEnsembles,
    onboardingCompleted: true,
    onboardingCompletedAt: Date.now()
  };

  if (storageArea && storageArea.set) {
    await storageArea.set(storagePayload);
  }
  if (ext.storage && ext.storage.local && ext.storage.local !== storageArea) {
    try {
      await ext.storage.local.set(storagePayload);
    } catch (_) {}
  }

  if (ext.tabs && ext.tabs.query) {
    try {
      const tabs = await ext.tabs.query({});
      tabs.forEach((tab) => {
        if (tab && tab.id != null) {
          ext.tabs.sendMessage(tab.id, { type: 'RECLASSIFY_ALL' }).catch(() => {});
        }
      });
    } catch (_) {}
  }

  return newEnsembles;
}

ext.runtime.onInstalled.addListener((details) => {
  console.log('Extension installed:', details && details.reason);
  updateToolbarState();
  syncCommunityReportContextMenu().catch(() => {});
  syncBlurContextMenu().catch(() => {});

  if (!details || details.reason === 'install') {
    const storageArea = ext.storage && (ext.storage.sync || ext.storage.local);
    if (storageArea && storageArea.get && storageArea.set) {
      storageArea.get(['altTextOnly', 'ignoreSmallImages', 'investigator', 'imageCaptureQuality', 'minImageDimension', 'minTextLength']).then((existing) => {
        const defaults = {};
        if (typeof existing?.altTextOnly !== 'boolean') defaults.altTextOnly = true;
        if (typeof existing?.ignoreSmallImages !== 'boolean') defaults.ignoreSmallImages = true;
        if (typeof existing?.investigator !== 'boolean') defaults.investigator = true;
        if (typeof existing?.imageCaptureQuality !== 'number') defaults.imageCaptureQuality = 1;
        if (typeof existing?.minImageDimension !== 'number') defaults.minImageDimension = 80;
        if (typeof existing?.minTextLength !== 'number') defaults.minTextLength = 250;
        if (Object.keys(defaults).length > 0) {
          storageArea.set(defaults).catch(() => {});
        }
      }).catch(() => {});
    }
    openOnboardingExperience();
  }
});

if (ext.runtime && ext.runtime.onStartup) {
  ext.runtime.onStartup.addListener(() => {
    syncCommunityReportContextMenu().catch(() => {});
    syncBlurContextMenu().catch(() => {});
  });
}

(async function ensureMaxCaptureQualityAndInvestigatorDefaults() {
  try {
    const storageArea = ext.storage && (ext.storage.sync || ext.storage.local);
    if (!storageArea || !storageArea.get || !storageArea.set) return;
    const res = await storageArea.get(['imageCaptureQualityAutoMaxV1', 'investigator']);
    if (!res || !res.imageCaptureQualityAutoMaxV1) {
      const updates = {
        imageCaptureQuality: 1,
        imageCaptureQualityAutoMaxV1: true
      };
      if (typeof res?.investigator !== 'boolean') {
        updates.investigator = true;
      }
      await storageArea.set(updates);
    }
  } catch (_) {}
})();

if (ext.contextMenus && ext.contextMenus.onClicked) {
  ext.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId === 'report-misclassification' && tab && tab.id != null) {
      ext.tabs.sendMessage(tab.id, {
        type: 'OPEN_COMMUNITY_REPORT_MODAL',
        srcUrl: info.srcUrl || null
      }).catch(() => {});
      return;
    }

    if (info.menuItemId === 'toggle-blur' && tab && tab.id != null) {
      const message = { type: 'TOGGLE_BLUR' };

      if (info.srcUrl) {
        message.srcUrl = info.srcUrl;
      } else if (info.selectionText) {
        message.selectionText = info.selectionText;
      }

      ext.tabs.sendMessage(tab.id, message)
        .then((response) => {
          if (response && ext.contextMenus && ext.contextMenus.update) {
            let title;
            if (response.hasAiTags) {
              const label = response.label || 'tag';
              title = `Remove ${label} tag`;
            } else {
              const modality = response.modality || 'this';
              title = modality === 'text' ? 'Blur this text' : 'Blur this image';
            }
            try {
              const p = ext.contextMenus.update('toggle-blur', { title }, () => { void ext.runtime.lastError; });
              if (p && typeof p.catch === 'function') p.catch(() => {});
            } catch (_) {}
          }
        })
        .catch(() => {});
    }
  });
}

let cachedPlatformOs = '';
if (ext && ext.runtime && typeof ext.runtime.getPlatformInfo === 'function') {
  Promise.resolve(ext.runtime.getPlatformInfo())
    .then((info) => {
      if (info && info.os) cachedPlatformOs = String(info.os).toLowerCase();
    })
    .catch(() => {});
}

const batchReportSessionsByTab = new Map();

function serializeBatchSession(session) {
  if (!session) {
    return { active: false, useWebpageMode: false, sourceTabId: null, items: [] };
  }
  return {
    active: Boolean(session.active),
    useWebpageMode: Boolean(session.useWebpageMode),
    sourceTabId: session.sourceTabId ?? null,
    items: Array.from(session.items.values())
  };
}

if (ext.tabs && ext.tabs.onRemoved) {
  ext.tabs.onRemoved.addListener((tabId) => {
    batchReportSessionsByTab.delete(tabId);
  });
}

if (ext.tabs && ext.tabs.onUpdated) {
  ext.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.status !== 'complete') return;
    const sess = batchReportSessionsByTab.get(tabId);
    if (!sess || !sess.active) return;
    if (tab && tab.url && !/^https?:/i.test(tab.url)) return;
    ext.tabs.sendMessage(tabId, {
      type: 'ACTIVATE_BATCH_REPORT_MODE',
      sourceTabId: sess.sourceTabId ?? null,
      session: serializeBatchSession(sess)
    }).catch(() => {});
  });
}

ext.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message && message.type === 'PING') {
    sendResponse({
      ok: true,
      time: Date.now(),
      extensionVersion: ext.runtime.getManifest?.()?.version || '0.1.0',
      platformOs: cachedPlatformOs || undefined
    });
    return false;
  }

  if (message && message.type === 'GET_PLATFORM_INFO') {
    (async () => {
      if (!cachedPlatformOs && ext && ext.runtime && typeof ext.runtime.getPlatformInfo === 'function') {
        const info = await ext.runtime.getPlatformInfo();
        if (info && info.os) cachedPlatformOs = String(info.os).toLowerCase();
      }
      sendResponse({ ok: true, os: cachedPlatformOs || 'unknown' });
    })().catch(() => sendResponse({ ok: true, os: cachedPlatformOs || 'unknown' }));
    return true;
  }

  if (message && message.type === 'GET_POPUP_BOOTSTRAP') {
    if (popupSettingsCacheLoaded) {
      sendResponse(globalThis.__fvfGetPopupBootstrap());
      return false;
    }
    popupSettingsReadyPromise
      .then(() => sendResponse(globalThis.__fvfGetPopupBootstrap()))
      .catch(() => sendResponse(globalThis.__fvfGetPopupBootstrap()));
    return true;
  }

  if (message && message.type === 'OPEN_ONBOARDING') {
    openOnboardingExperience();
    sendResponse({ ok: true });
    return false;
  }

  if (message && message.type === 'OPEN_OPTIONS_FULLPAGE') {
    const optionsUrl = ext.runtime.getURL('options/options.html?fullpage=1');
    if (ext.tabs && ext.tabs.create) {
      ext.tabs.create({ url: optionsUrl });
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message && message.type === 'OPEN_MODELS_HUB') {
    openOnboardingExperience(2);
    sendResponse({ ok: true });
    return false;
  }

  if (message && message.type === 'OPEN_GUIDE_PAGE') {
    openOnboardingExperience(3);
    sendResponse({ ok: true });
    return false;
  }

  // Real-time single-item classification dispatch
  if (message && message.type === 'CLASSIFY_SINGLE_ITEM') {
    handleClassifySingleItem(message, sender)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  // Boost priority of items that scrolled into the user's viewport
  if (message && message.type === 'BOOST_ITEMS') {
    const tabId = sender && sender.tab ? sender.tab.id : (message.tabId ?? null);
    const windowId = sender && sender.tab ? sender.tab.windowId : (message.windowId ?? null);
    const itemIds = Array.isArray(message.itemIds) ? message.itemIds : [];
    if (tabId != null && itemIds.length > 0) {
      let set = boostedItemsByTab.get(tabId);
      if (!set) {
        set = new Set();
        boostedItemsByTab.set(tabId, set);
      }
      for (const id of itemIds) {
        if (id) set.add(id);
      }
    }
    sendToNativeFireAndForget({
      version: 2,
      type: 'boostItems',
      sourceId: SOURCE_ID,
      windowId,
      tabId,
      pageId: message.pageId || null,
      itemIds,
      timestamp: Date.now()
    });
    sendResponse({ ok: true });
    return false;
  }

  // Hover priority (P0): content script reports the pending item under the mouse
  if (message && message.type === 'HOVER_ITEM') {
    const tabId = sender && sender.tab ? sender.tab.id : (message.tabId ?? null);
    const windowId = sender && sender.tab ? sender.tab.windowId : (message.windowId ?? null);
    if (tabId != null) {
      if (message.itemId) {
        hoveredItemByTab.set(tabId, { pageId: message.pageId || null, itemId: message.itemId });
      } else {
        hoveredItemByTab.delete(tabId);
      }
    }
    sendToNativeFireAndForget({
      version: 2,
      type: 'hoverItem',
      sourceId: SOURCE_ID,
      windowId,
      tabId,
      pageId: message.pageId || null,
      itemId: message.itemId || null,
      timestamp: Date.now()
    });
    sendResponse({ ok: true });
    return false;
  }

  // Drop pending items from a page that unloaded or navigated away
  if (message && message.type === 'DROP_PAGE_CONTEXT') {
    if (message.pageId) {
      clearPageUsedForSession(message.pageId);
      clearSupersededForPage(message.pageId);
    }
    const tabId = sender && sender.tab ? sender.tab.id : (message.tabId ?? null);
    dropPendingImageFetches({ tabId, pageId: message.pageId || null });
    sendToNativeFireAndForget({
      version: 2,
      type: 'dropContext',
      sourceId: SOURCE_ID,
      tabId,
      pageId: message.pageId || null,
      timestamp: Date.now()
    });
    sendResponse({ ok: true });
    return false;
  }

  // Cancel specific superseded lower-quality items when higher-quality versions arrive
  if (message && message.type === 'CANCEL_ITEMS') {
    const tabId = sender && sender.tab ? sender.tab.id : (message.tabId ?? null);
    const pageId = message.pageId || null;
    const cancelScopeKey = pageId || (tabId != null ? `tab-${tabId}` : '');
    const itemIds = Array.isArray(message.itemIds) ? message.itemIds.filter(Boolean) : [];
    if (itemIds.length > 0) {
      markSupersededItems(cancelScopeKey, itemIds);
      dropPendingImageFetches({ tabId, pageId, itemIds });
      sendToNativeFireAndForget({
        version: 2,
        type: 'cancelItems',
        sourceId: SOURCE_ID,
        tabId,
        pageId,
        itemIds,
        timestamp: Date.now()
      });
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message && message.type === 'CHECK_NATIVE_UPDATE') {
    const force = message.force !== false;
    sendToNative({ type: 'checkUpdate', version: 2, force }, { timeoutMs: 6000 })
      .then((res) => {
        sendResponse({ ok: true, connected: true, updateInfo: res });
      })
      .catch(async (err) => {
        try {
          const relResp = await fetch('https://api.github.com/repos/LuckyCowMoo/Fire-vs-Fire/releases/latest', {
            cache: 'no-store',
            headers: { Accept: 'application/vnd.github+json' }
          });
          if (relResp && relResp.ok) {
            const rel = await relResp.json();
            const zipAsset = (rel.assets || []).find((a) => /nativehost.*\.zip$/i.test(a.name || '')) || (rel.assets || []).find((a) => a.name === 'FireVsFire-NativeHost.zip');
            sendResponse({
              ok: true,
              connected: false,
              updateInfo: {
                checked: true,
                currentVersion: 'Not connected',
                latestVersion: rel.tag_name || '',
                releaseTag: rel.tag_name || '',
                releaseName: rel.name || rel.tag_name || 'Latest Release',
                updateAvailable: true,
                releaseNotes: rel.body || 'Latest Native Host release on GitHub',
                downloadUrl: (zipAsset && zipAsset.browser_download_url) || rel.html_url || 'https://github.com/LuckyCowMoo/Fire-vs-Fire/releases/latest'
              }
            });
            return;
          }
        } catch (_) {}
        sendResponse({ ok: false, connected: false, error: err.message || String(err) });
      });
    return true;
  }

  if (message && message.type === 'APPLY_NATIVE_UPDATE') {
    invalidateModelCaches();
    sendToNative({ type: 'applyUpdate', version: 2 }, { timeoutMs: 30000 })
      .then(async (res) => {
        let restarted = false;
        if (res && res.ok) {
          try {
            await restartNativeHost();
            restarted = true;
          } catch (_) {}
        }
        invalidateModelCaches();
        sendResponse({ ok: true, result: res, restarted });
      })
      .catch((err) => {
        sendResponse({ ok: false, error: err.message || String(err) });
      });
    return true;
  }

  if (message && message.type === 'CHECK_NATIVE_HOST') {
    if (!message.force && nativePort && lastNativePongAt && (Date.now() - lastNativePongAt) < 10000) {
      sendResponse({
        ok: true,
        connected: true,
        hostResponse: { ok: true, version: lastKnownHostVersion || undefined, cached: true }
      });
      return false;
    }
    const pingReqId = 'req-ping-' + Date.now();
    sendToNative({ type: 'ping', requestId: pingReqId, version: 2 }, { timeoutMs: 4000 })
      .then((res) => {
        const isConn = Boolean(res && res.ok);
        if (isConn) {
          lastNativePongAt = Date.now();
          if (res && typeof res.version === 'string' && res.version) {
            lastKnownHostVersion = res.version;
          }
        }
        try {
          if (ext.storage && ext.storage.local) {
            ext.storage.local.set({ fvf_last_host_connected: isConn }).catch(() => {});
          }
        } catch (_) {}
        sendResponse({ ok: true, connected: isConn, hostResponse: res });
      })
      .catch((err) => {
        try {
          if (ext.storage && ext.storage.local) {
            ext.storage.local.set({ fvf_last_host_connected: false }).catch(() => {});
          }
        } catch (_) {}
        sendResponse({ ok: true, connected: false, error: err.message || String(err) });
      });
    return true;
  }

  if (message && message.type === 'GET_OFFICIAL_CATALOG') {
    const force = Boolean(message.force);
    const fetchCatalogLive = () => {
      if (!force && cachedOfficialCatalog.inflight) {
        return cachedOfficialCatalog.inflight;
      }
      const req = sendToNative({ type: 'getOfficialCatalog', version: 2, force }, { timeoutMs: 8000 })
        .then((res) => {
          const timings = (res && res.classifierTimings && typeof res.classifierTimings === 'object') ? res.classifierTimings : {};
          if (ext.storage && ext.storage.local && Object.keys(timings).length) {
            ext.storage.local.set({ classifierTimings: timings }).catch(() => {});
          }
          const payload = {
            ok: true,
            nativeConnected: true,
            catalog: res.catalog,
            installedModels: res.installedModels || [],
            classifiers: res.classifiers || [],
            classifierTimings: timings
          };
          cachedOfficialCatalog.data = payload;
          cachedOfficialCatalog.timestamp = Date.now();
          return payload;
        })
        .finally(() => {
          if (cachedOfficialCatalog.inflight === req) {
            cachedOfficialCatalog.inflight = null;
          }
        });
      if (!force) {
        cachedOfficialCatalog.inflight = req;
      }
      return req;
    };

    const age = Date.now() - cachedOfficialCatalog.timestamp;
    if (!force && cachedOfficialCatalog.data && age < IPC_CACHE_TTL_MS) {
      if (age > IPC_CACHE_REVALIDATE_MS) {
        fetchCatalogLive().catch(() => {});
      }
      sendResponse(cachedOfficialCatalog.data);
      return false;
    }

    fetchCatalogLive()
      .then((payload) => sendResponse(payload))
      .catch(async (err) => {
        const fallbackCatalog = await fetchFallbackCatalog();
        sendResponse({
          ok: true,
          nativeConnected: false,
          catalog: fallbackCatalog,
          installedModels: [],
          classifiers: [],
          nativeError: err.message || String(err)
        });
      });
    return true;
  }

  if (message && message.type === 'DOWNLOAD_OFFICIAL_MODEL') {
    const modelId = message.modelId;
    const forceDownload = Boolean(message.forceDownload);
    const tabId = sender && sender.tab ? sender.tab.id : null;

    sendToNative(
      {
        type: 'downloadOfficialModel',
        version: 2,
        modelId,
        forceDownload
      },
      {
        timeoutMs: 10 * 60 * 1000,
        onProgress: (progressMsg) => {
          if (tabId != null && ext.tabs && ext.tabs.sendMessage) {
            ext.tabs.sendMessage(tabId, {
              type: 'ONBOARDING_DOWNLOAD_PROGRESS',
              payload: progressMsg
            }).catch(() => {});
          }
          try {
            ext.runtime.sendMessage({
              type: 'ONBOARDING_DOWNLOAD_PROGRESS',
              payload: progressMsg
            }).catch(() => {});
          } catch (_) {}
        }
      }
    )
      .then((res) => {
        invalidateModelCaches();
        sendResponse(res);
      })
      .catch((err) => {
        sendResponse({ ok: false, modelId, error: err.message || String(err) });
      });
    return true;
  }

  if (message && message.type === 'UNINSTALL_OFFICIAL_MODEL') {
    const modelId = message.modelId;
    sendToNative(
      {
        type: 'uninstallOfficialModel',
        version: 2,
        modelId
      },
      { timeoutMs: 30000 }
    )
      .then((res) => {
        invalidateModelCaches();
        if (res && res.ok && modelId && modelId.startsWith('bellows_')) {
          const area = ext.storage && (ext.storage.sync || ext.storage.local);
          if (area && area.get && area.set) {
            area.get(['ensembleConfigsV2'], (st) => {
              const arr = Array.isArray(st?.ensembleConfigsV2) ? st.ensembleConfigsV2 : [];
              const filtered = arr.filter((e) => !(Array.isArray(e.classifiers) && e.classifiers.length === 1 && e.classifiers[0] === modelId));
              if (filtered.length !== arr.length) area.set({ ensembleConfigsV2: filtered });
            });
          }
        }
        if (res && res.ok && Array.isArray(res.installedModels)) {
          buildAndSaveAutoCategories(res.installedModels).catch(() => {});
        }
        sendResponse(res);
      })
      .catch((err) => {
        sendResponse({ ok: false, modelId, error: err.message || String(err) });
      });
    return true;
  }

  if (message && message.type === 'LIST_IMAGE_LIBRARIES') {
    const fetchLibsLive = () => {
      if (cachedImageLibraries.inflight) return cachedImageLibraries.inflight;
      cachedImageLibraries.inflight = sendToNative({ type: 'listImageLibraries', version: 2 }, { timeoutMs: 10000 })
        .then((res) => {
          if (res && res.ok) {
            cachedImageLibraries.data = res;
            cachedImageLibraries.timestamp = Date.now();
          }
          return res;
        })
        .finally(() => {
          cachedImageLibraries.inflight = null;
        });
      return cachedImageLibraries.inflight;
    };

    const age = Date.now() - cachedImageLibraries.timestamp;
    if (!message.force && cachedImageLibraries.data && age < IPC_CACHE_TTL_MS) {
      if (age > IPC_CACHE_REVALIDATE_MS) {
        fetchLibsLive().catch(() => {});
      }
      sendResponse(cachedImageLibraries.data);
      return false;
    }

    fetchLibsLive()
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, libraries: [], error: err.message || String(err) }));
    return true;
  }

  if (message && message.type === 'INSTALL_IMAGE_LIBRARY') {
    const libraryId = message.libraryId;
    clearLibraryReplacementCaches(libraryId);
    invalidateImageLibraryCaches();
    const tabId = sender && sender.tab ? sender.tab.id : null;
    sendToNative(
      { type: 'installImageLibrary', version: 2, libraryId },
      {
        timeoutMs: 5 * 60 * 1000,
        onProgress: (progressMsg) => {
          if (tabId != null && ext.tabs && ext.tabs.sendMessage) {
            ext.tabs.sendMessage(tabId, {
              type: 'IMAGE_LIBRARY_PROGRESS',
              payload: progressMsg
            }).catch(() => {});
          }
          try {
            ext.runtime.sendMessage({
              type: 'IMAGE_LIBRARY_PROGRESS',
              payload: progressMsg
            }).catch(() => {});
          } catch (_) {}
        }
      }
    )
      .then((res) => {
        if (res && res.ok) clearLibraryReplacementCaches(libraryId);
        invalidateImageLibraryCaches();
        sendResponse(res);
      })
      .catch((err) => sendResponse({ ok: false, libraryId, error: err.message || String(err) }));
    return true;
  }

  if (message && message.type === 'UNINSTALL_IMAGE_LIBRARY') {
    const libraryId = message.libraryId;
    clearLibraryReplacementCaches(libraryId);
    invalidateImageLibraryCaches();
    sendToNative({ type: 'uninstallImageLibrary', version: 2, libraryId }, { timeoutMs: 15000 })
      .then((res) => {
        invalidateImageLibraryCaches();
        sendResponse(res);
      })
      .catch((err) => sendResponse({ ok: false, libraryId, error: err.message || String(err) }));
    return true;
  }

  if (message && message.type === 'PICK_IMAGE_LIBRARY_FOLDER') {
    sendToNative({ type: 'pickImageLibraryFolder', version: 2 }, { timeoutMs: 185000 })
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (message && message.type === 'ADD_CUSTOM_IMAGE_LIBRARY') {
    sendToNative(
      { type: 'addCustomImageLibrary', version: 2, path: message.path, name: message.name },
      { timeoutMs: 15000 }
    )
      .then((res) => {
        if (res && res.library && res.library.id) {
          clearLibraryReplacementCaches(res.library.id);
        }
        invalidateImageLibraryCaches();
        sendResponse(res);
      })
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (message && message.type === 'GET_REPLACEMENT_IMAGE') {
    const pageSessionId = message.pageSessionId || (sender && sender.tab ? `tab-${sender.tab.id}` : 'default');
    getCachedReplacementImage(message.libraryId, message.aspectRatio, message.seed, pageSessionId)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (message && message.type === 'GET_IMAGE_LIBRARY_ITEMS') {
    sendToNative(
      {
        type: 'getImageLibraryItems',
        version: 2,
        libraryId: message.libraryId,
        offset: message.offset || 0,
        limit: message.limit || 24,
        filter: message.filter || 'all',
        query: message.query || ''
      },
      { timeoutMs: 25000 }
    )
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, items: [], error: err.message || String(err) }));
    return true;
  }

  if (message && message.type === 'SET_IMAGE_LIBRARY_ITEM_DISABLED') {
    const libraryId = message.libraryId;
    clearLibraryReplacementCaches(libraryId);
    sendToNative(
      {
        type: 'setImageLibraryItemDisabled',
        version: 2,
        libraryId,
        imageKey: message.imageKey,
        disabled: Boolean(message.disabled)
      },
      { timeoutMs: 15000 }
    )
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (message && message.type === 'GET_IMAGE_LIBRARY_ITEM_FULL') {
    sendToNative(
      {
        type: 'getImageLibraryItemFull',
        version: 2,
        libraryId: message.libraryId,
        imageKey: message.imageKey
      },
      { timeoutMs: 25000 }
    )
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (message && message.type === 'GET_DISABLED_IMAGE_LIBRARY_ITEMS') {
    sendToNative(
      {
        type: 'getDisabledImageLibraryItems',
        version: 2,
        libraryId: message.libraryId
      },
      { timeoutMs: 15000 }
    )
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, items: [], error: err.message || String(err) }));
    return true;
  }

  if (message && message.type === 'GET_SYSTEM_STORAGE_INFO') {
    const extensionVersion = ext.runtime.getManifest?.()?.version || '';
    sendToNative({ type: 'getSystemStorageInfo', version: 2 }, { timeoutMs: 20000 })
      .then((res) => sendResponse({ ...(res || { ok: true }), connected: true, extensionVersion }))
      .catch((err) => sendResponse({ ok: true, connected: false, extensionVersion, error: err.message || String(err) }));
    return true;
  }

  if (message && message.type === 'AUTO_SETUP_CATEGORIES') {
    const downloadedModels = Array.isArray(message.downloadedModels) ? message.downloadedModels : [];
    const threshold = typeof message.threshold === 'number' ? message.threshold : 0.75;
    buildAndSaveAutoCategories(downloadedModels, threshold)
      .then((ensembles) => {
        sendResponse({ ok: true, ensembles });
      })
      .catch((err) => {
        sendResponse({ ok: false, error: err.message || String(err) });
      });
    return true;
  }

  if (message && message.type === 'SAVE_ONBOARDING_ENSEMBLES') {
    const ensembles = Array.isArray(message.ensembles) ? message.ensembles : [];
    const storageArea = ext.storage && (ext.storage.sync || ext.storage.local);
    const payload = {
      enabled: true,
      ensembleConfigsV2: ensembles,
      onboardingCompleted: true,
      onboardingCompletedAt: Date.now()
    };
    Promise.resolve(storageArea && storageArea.set ? storageArea.set(payload) : null)
      .then(() => {
        sendResponse({ ok: true, ensembles });
      })
      .catch((err) => {
        sendResponse({ ok: false, error: err.message || String(err) });
      });
    return true;
  }

  if (message && message.type === 'UPDATE_CONTEXT_MENU') {
    if (manualBlurContextMenuEnabled && ext.contextMenus && ext.contextMenus.update) {
      let title;
      if (message.hasAiTags) {
        const label = message.label || 'tag';
        title = `Remove ${label} tag`;
      } else {
        const modality = message.modality || 'image';
        title = modality === 'text' ? 'Blur this text' : 'Blur this image';
      }
      try {
        const p = ext.contextMenus.update('toggle-blur', { title }, () => { void ext.runtime.lastError; });
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch (_) {}
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message && message.type === 'GET_POWER_STATUS') {
    const powerAge = Date.now() - (cachedPowerStatus.timestamp || 0);
    if (!message.force && cachedPowerStatus.timestamp > 0 && powerAge < 5000) {
      sendResponse(cachedPowerStatus);
      if (powerAge >= 3000) {
        getSystemPowerStatus().catch(() => {});
      }
      return false;
    }
    getSystemPowerStatus()
      .then((status) => sendResponse(status))
      .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : String(err) }));
    return true;
  }

  if (message && message.type === 'GET_ACTIVITY_STATUS') {
    const power = cachedPowerStatus;
    const isPaused = computeIsPowerPausedSync();
    sendResponse({
      ok: true,
      masterEnabled,
      isLoading: activeClassifyCount > 0,
      activeCount: activeClassifyCount,
      isPaused,
      power
    });
    if (hasActivePowerPolicy() && Date.now() - (cachedPowerStatus.timestamp || 0) >= 5000) {
      getSystemPowerStatus().catch(() => {});
    }
    return false;
  }

  if (message && message.type === 'LIST_MODELS') {
    const checkUpdates = Boolean(message.checkUpdates);
    const forceUpdateCheck = Boolean(message.forceUpdateCheck);
    const fetchModelsLive = () => {
      if (!forceUpdateCheck && cachedListModels.inflight) {
        return cachedListModels.inflight;
      }
      const req = sendToNative({
        type: 'listModels',
        version: 2,
        checkUpdates,
        forceUpdateCheck
      })
        .then((response) => {
          const rawClassifiers = Array.isArray(response.classifiers) ? response.classifiers : [];
          const models = rawClassifiers.length
            ? rawClassifiers.map((m) => (typeof m === 'string' ? m : m.id)).filter(Boolean)
            : (response.models || response.model_files || []);
          const timings = (response && response.classifierTimings && typeof response.classifierTimings === 'object')
            ? response.classifierTimings
            : null;
          if (timings && ext.storage && ext.storage.local) {
            ext.storage.local.set({ classifierTimings: timings }).catch(() => {});
          }
          const payload = {
            ok: true,
            models,
            raw: response,
            classifierTimings: timings || {},
            updates: response.updates || null
          };
          cachedListModels.data = payload;
          cachedListModels.timestamp = Date.now();
          return payload;
        })
        .finally(() => {
          if (cachedListModels.inflight === req) {
            cachedListModels.inflight = null;
          }
        });
      if (!forceUpdateCheck) {
        cachedListModels.inflight = req;
      }
      return req;
    };

    const age = Date.now() - cachedListModels.timestamp;
    if (!forceUpdateCheck && cachedListModels.data && age < IPC_CACHE_TTL_MS) {
      if (age > IPC_CACHE_REVALIDATE_MS) {
        fetchModelsLive().catch(() => {});
      }
      sendResponse(cachedListModels.data);
      return false;
    }

    fetchModelsLive()
      .then((payload) => sendResponse(payload))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (message && message.type === 'GET_CLASSIFIER_TIMINGS') {
    sendToNative({ type: 'getClassifierTimings', version: 2 }, { timeoutMs: 8000 })
      .then((res) => {
        const timings = (res && res.classifierTimings && typeof res.classifierTimings === 'object')
          ? res.classifierTimings
          : {};
        if (ext.storage && ext.storage.local) {
          ext.storage.local.set({ classifierTimings: timings }).catch(() => {});
        }
        sendResponse({ ok: true, classifierTimings: timings });
      })
      .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : String(err) }));
    return true;
  }

  if (message && message.type === 'BENCHMARK_MODEL') {
    sendToNative({
      type: 'benchmarkClassifier',
      version: 2,
      modelId: message.modelId,
      modality: message.modality || null
    }, { timeoutMs: 120000 })
      .then((res) => {
        const timings = (res && res.classifierTimings && typeof res.classifierTimings === 'object')
          ? res.classifierTimings
          : null;
        if (timings && ext.storage && ext.storage.local) {
          ext.storage.local.set({ classifierTimings: timings }).catch(() => {});
        }
        sendResponse(res || { ok: false, error: 'Empty response from native host' });
      })
      .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : String(err) }));
    return true;
  }

  if (message && message.type === 'OPEN_BELLOWS') {
    openBellowsWorkspace(message).catch(() => {});
    sendResponse({ ok: true });
    return false;
  }
  if (message && message.type === 'BELLOWS_PREFLIGHT') {
    const force = Boolean(message.force);
    const fetchPreflightLive = () => {
      if (!force && cachedBellowsPreflight.inflight) {
        return cachedBellowsPreflight.inflight;
      }
      const req = sendToNative({ type: 'bellowsPreflight', version: 2 }, { timeoutMs: 12000 })
        .then((res) => {
          if (res && res.ok) {
            cachedBellowsPreflight.data = res;
            cachedBellowsPreflight.timestamp = Date.now();
          }
          return res;
        })
        .finally(() => {
          if (cachedBellowsPreflight.inflight === req) {
            cachedBellowsPreflight.inflight = null;
          }
        });
      if (!force) {
        cachedBellowsPreflight.inflight = req;
      }
      return req;
    };

    const age = Date.now() - cachedBellowsPreflight.timestamp;
    if (!force && cachedBellowsPreflight.data && age < 15000) {
      if (age > 5000) {
        fetchPreflightLive().catch(() => {});
      }
      sendResponse(cachedBellowsPreflight.data);
      return false;
    }

    fetchPreflightLive()
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }
  if (message && message.type === 'BELLOWS_CHECK_ETHICS') {
    sendToNative({ type: 'bellowsCheckEthics', version: 2, modality: message.modality, prompt: message.prompt }, { timeoutMs: 240000 })
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }
  if (message && message.type === 'BELLOWS_PREPARE_SESSION') {
    sendToNative({ type: 'bellowsPrepareSession', version: 2, modality: message.modality, prompt: message.prompt, jobId: message.jobId }, { timeoutMs: 300000 })
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }
  if (message && message.type === 'BELLOWS_ADD_SAMPLES') {
    sendToNative({ type: 'bellowsAddSamples', version: 2, jobId: message.jobId, modality: message.modality, kind: message.kind, samples: message.samples }, { timeoutMs: 30000 })
      .then((res) => {
        if (res && res.counts && sender?.tab?.id != null && bellowsCollectorTabs.has(sender.tab.id)) {
          const info = bellowsCollectorTabs.get(sender.tab.id);
          info.counts = res.counts;
          persistBellowsCollectorTabs();
          if (info.sourceTabId != null) ext.tabs.sendMessage(info.sourceTabId, { type: 'BELLOWS_COLLECTOR_COUNTS', payload: { jobId: message.jobId, counts: res.counts } }).catch(() => {});
        }
        sendResponse(res);
      })
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }
  if (message && message.type === 'BELLOWS_REMOVE_SAMPLE') {
    sendToNative({ type: 'bellowsRemoveSample', version: 2, jobId: message.jobId, modality: message.modality, sampleId: message.sampleId }, { timeoutMs: 10000 })
      .then((res) => {
        if (res && res.counts && sender?.tab?.id != null && bellowsCollectorTabs.has(sender.tab.id)) {
          const info = bellowsCollectorTabs.get(sender.tab.id);
          info.counts = res.counts;
          persistBellowsCollectorTabs();
          if (info.sourceTabId != null) ext.tabs.sendMessage(info.sourceTabId, { type: 'BELLOWS_COLLECTOR_COUNTS', payload: { jobId: message.jobId, counts: res.counts } }).catch(() => {});
        }
        sendResponse(res);
      })
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }
  if (message && message.type === 'BELLOWS_CAPTURE_IMAGE_URL') {
    (async () => {
      const resp = await fetch(message.url);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const buf = await resp.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
      const b64 = `data:image/jpeg;base64,${btoa(bin)}`;
      const nativeRes = await sendToNative({ type: 'bellowsAddSamples', version: 2, jobId: message.jobId, modality: 'image', kind: message.kind, samples: [b64] }, { timeoutMs: 20000 });
      if (nativeRes && nativeRes.counts && sender?.tab?.id != null && bellowsCollectorTabs.has(sender.tab.id)) {
        const info = bellowsCollectorTabs.get(sender.tab.id);
        info.counts = nativeRes.counts;
        persistBellowsCollectorTabs();
        if (info.sourceTabId != null) ext.tabs.sendMessage(info.sourceTabId, { type: 'BELLOWS_COLLECTOR_COUNTS', payload: { jobId: message.jobId, counts: nativeRes.counts } }).catch(() => {});
      }
      sendResponse(nativeRes);
    })().catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }
  if (message && message.type === 'BELLOWS_START_COLLECTOR') {
    (async () => {
      await collectorTabsReady;
      const modality = message.modality === 'text' ? 'text' : 'image';
      const q = encodeURIComponent(String(message.prompt || '').trim());
      const sourceEngine = String(message.engine || (modality === 'image' ? 'google_images' : 'reddit'));
      let targetUrl = `https://www.google.com/search?tbm=isch&q=${q}#fvf_bellows_collector=1`;
      if (modality === 'text') {
        if (sourceEngine === 'wikipedia') targetUrl = `https://en.wikipedia.org/w/index.php?search=${q}#fvf_bellows_collector=1`;
        else if (sourceEngine === 'google') targetUrl = `https://www.google.com/search?q=${q}#fvf_bellows_collector=1`;
        else targetUrl = `https://www.reddit.com/search/?q=${q}&type=comment#fvf_bellows_collector=1`;
      }
      const tab = await ext.tabs.create({ url: targetUrl, active: true });
      const state = { jobId: message.jobId, modality, prompt: message.prompt || '', counts: message.counts || { positives: 0, hard_negatives: 0, base_negatives: 0 }, sourceTabId: sender?.tab?.id ?? null };
      bellowsCollectorTabs.set(tab.id, state);
      persistBellowsCollectorTabs();
      setTimeout(() => {
        ext.tabs.sendMessage(tab.id, { type: 'BELLOWS_ACTIVATE_COLLECTOR', ...state }).catch(() => {});
      }, 1500);
      sendResponse({ ok: true, tabId: tab.id });
    })().catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }
  if (message && message.type === 'BELLOWS_QUERY_COLLECTOR_TAB') {
    collectorTabsReady.then(() => {
      const tid = sender?.tab?.id;
      const state = (tid != null && bellowsCollectorTabs.has(tid)) ? bellowsCollectorTabs.get(tid) : null;
      sendResponse(state ? { active: true, ...state } : { active: false });
    }).catch(() => sendResponse({ active: false }));
    return true;
  }
  if (message && message.type === 'BELLOWS_STOP_COLLECTOR') {
    collectorTabsReady.then(() => {
      const tid = sender?.tab?.id;
      const state = (tid != null && bellowsCollectorTabs.has(tid)) ? bellowsCollectorTabs.get(tid) : null;
      if (tid != null) {
        bellowsCollectorTabs.delete(tid);
        persistBellowsCollectorTabs();
        ext.tabs.remove(tid).catch(() => {});
      }
      if (state && state.sourceTabId != null) {
        ext.tabs.update(state.sourceTabId, { active: true }).catch(() => {});
        ext.tabs.sendMessage(state.sourceTabId, { type: 'BELLOWS_COLLECTOR_COUNTS', payload: { jobId: message.jobId, counts: state.counts, closed: true } }).catch(() => {});
      }
      sendResponse({ ok: true });
    }).catch(() => sendResponse({ ok: true }));
    return true;
  }
  if (message && message.type === 'BELLOWS_START_TRAINING') {
    invalidateBellowsStatusCache();
    sendToNative({ ...message, type: 'bellowsStartTraining', version: 2 }, { timeoutMs: 20000 })
      .then((res) => {
        invalidateBellowsStatusCache();
        sendResponse(res);
      })
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }
  if (message && message.type === 'BELLOWS_GET_STATUS') {
    const fetchBellowsLive = () => {
      if (!message.jobId && cachedBellowsStatus.inflight) {
        return cachedBellowsStatus.inflight;
      }
      const req = sendToNative({ type: 'bellowsGetStatus', version: 2, jobId: message.jobId }, { timeoutMs: 8000 })
        .then((res) => {
          if (res && res.status && res.status.state === 'finished') {
            invalidateModelCaches();
          }
          if (!message.jobId && res && res.ok !== false) {
            cachedBellowsStatus.data = res;
            cachedBellowsStatus.timestamp = Date.now();
          }
          return res;
        })
        .finally(() => {
          if (cachedBellowsStatus.inflight === req) {
            cachedBellowsStatus.inflight = null;
          }
        });
      if (!message.jobId) {
        cachedBellowsStatus.inflight = req;
      }
      return req;
    };

    const age = Date.now() - cachedBellowsStatus.timestamp;
    const cachedData = cachedBellowsStatus.data;
    const st = cachedData && cachedData.status;
    const isActivelyTraining = Boolean(
      cachedData && (
        cachedData.active ||
        (st && (st.state === 'running' || st.state === 'exporting' || st.state === 'initializing' || st.state === 'downloading_backbone'))
      )
    );
    if (!message.force && !message.jobId && cachedData && !isActivelyTraining && age < 15000) {
      if (age > 5000) {
        fetchBellowsLive().catch(() => {});
      }
      sendResponse(cachedData);
      return false;
    }

    fetchBellowsLive()
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }
  if (message && message.type === 'BELLOWS_STOP_TRAINING') {
    invalidateBellowsStatusCache();
    sendToNative({ type: 'bellowsStopTraining', version: 2, jobId: message.jobId }, { timeoutMs: 8000 })
      .then((res) => {
        invalidateBellowsStatusCache();
        sendResponse(res);
      })
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }
  if (message && message.type === 'BELLOWS_CLEANUP_STORAGE') {
    invalidateBellowsStatusCache();
    sendToNative({ type: 'bellowsCleanupStorage', version: 2, deleteCache: message.deleteCache !== false, deleteDatasets: message.deleteDatasets !== false }, { timeoutMs: 15000 })
      .then((res) => {
        invalidateBellowsStatusCache();
        sendResponse(res);
      })
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }
  if (message && message.type === 'BELLOWS_FINALIZE_CATEGORY') {
    (async () => {
      await sendToNative({ type: 'listModels', version: 2 }, { timeoutMs: 8000 }).catch(() => {});
      const syncArea = ext.storage && ext.storage.sync;
      const localArea = ext.storage && ext.storage.local;
      const syncData = syncArea && syncArea.get ? await new Promise((r) => syncArea.get(['ensembleConfigsV2'], (d) => r(d || {}))) : {};
      const localData = localArea && localArea.get ? await new Promise((r) => localArea.get(['ensembleConfigsV2'], (d) => r(d || {}))) : {};
      let list = Array.isArray(syncData.ensembleConfigsV2) && syncData.ensembleConfigsV2.length > 0
        ? syncData.ensembleConfigsV2
        : (Array.isArray(localData.ensembleConfigsV2) && localData.ensembleConfigsV2.length > 0 ? localData.ensembleConfigsV2 : []);
      if (list.length === 0) {
        try {
          const built = await buildAndSaveAutoCategories([], 0.75);
          if (Array.isArray(built) && built.length > 0) list = built;
        } catch (_) {}
      }
      const cid = String(message.classifierId || '');
      if (!cid) throw new Error('Missing classifierId');
      const mod = message.modality === 'text' ? 'text' : 'image';
      const thr = typeof message.threshold === 'number' ? Math.round(message.threshold * 100) / 100 : 0.75;
      const color = mod === 'text' ? '#10b981' : '#ff6218';
      const catName = message.label || message.modelName || cid;
      const already = list.find((e) => (Array.isArray(e.classifiers) && e.classifiers.length === 1 && e.classifiers[0] === cid) || e.id === `bellows_${cid}`);
      if (already) {
        already.enabled = true;
        already.name = catName;
        already.threshold = thr;
      } else {
        list.push({
          id: `bellows_${cid}`,
          name: catName,
          modality: mod,
          enabled: true,
          threshold: thr,
          classifiers: [cid],
          weights: [1],
          styles: mod === 'text' ? {
            text: { applyBlur: true, blurMode: 'hover', blurAmount: 2, applyStrikethrough: true, strikethroughMode: 'hover', strikethroughColor: color, applyUnderline: false, underlineMode: 'off', underlineColor: color, applyHighlight: false, highlightMode: 'off', highlightColor: '#bbf7d0' }
          } : {
            image: { applyBlur: true, blurAmount: 3, blurMode: 'hover', applyBorder: false, borderMultiplier: 1, borderColor: color, borderMode: 'off', applyBadge: true, badgeMode: 'always' }
          }
        });
      }
      if (syncArea && syncArea.set) await syncArea.set({ enabled: true, ensembleConfigsV2: list });
      if (localArea && localArea.set) await localArea.set({ enabled: true, ensembleConfigsV2: list });
      if (ext.tabs && ext.tabs.query) {
        ext.tabs.query({}).then((tabs) => {
          for (const t of (tabs || [])) {
            if (t && t.id != null) {
              ext.tabs.sendMessage(t.id, { type: 'RECLASSIFY_ALL' }).catch(() => {});
            }
          }
        }).catch(() => {});
      }
      sendResponse({ ok: true, ensembles: list });
    })().catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }
  if (message && message.type === 'VERIFY_COMMUNITY_HF_TOKEN') {
    verifyCommunityHfToken(message.token)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (message && message.type === 'PREPARE_COMMUNITY_REPORT_IMAGE') {
    (async () => {
      const stored = await ext.storage.local.get(['communityReportingEnabled', 'communityHfToken', 'communityHfUsername']);
      const sanitized = await sanitizeImageForCommunityReport(message.srcUrl, 1024, 0.92);
      sendResponse({
        ok: true,
        modality: 'image',
        ...sanitized,
        hasToken: Boolean(stored?.communityHfToken && stored?.communityHfUsername),
        username: stored?.communityHfUsername || '',
        hfRepoUrl: 'https://huggingface.co/datasets/' + COMMUNITY_REPORTS_HF_REPO
      });
    })().catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (message && message.type === 'PREPARE_COMMUNITY_REPORT_TEXT') {
    (async () => {
      const stored = await ext.storage.local.get(['communityReportingEnabled', 'communityHfToken', 'communityHfUsername']);
      const prepared = await sanitizeTextForCommunityReport(message.text);
      sendResponse({
        ok: true,
        modality: 'text',
        ...prepared,
        hasToken: Boolean(stored?.communityHfToken && stored?.communityHfUsername),
        username: stored?.communityHfUsername || '',
        hfRepoUrl: 'https://huggingface.co/datasets/' + COMMUNITY_REPORTS_HF_REPO
      });
    })().catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (message && message.type === 'SUBMIT_COMMUNITY_REPORT') {
    const tabId = sender?.tab?.id;
    const reportId = message.reportId || '';
    submitCommunityReportToHf(message.report, (percent, stage) => {
      if (tabId != null) {
        ext.tabs.sendMessage(tabId, {
          type: 'COMMUNITY_REPORT_PROGRESS',
          reportId,
          percent,
          stage
        }).catch(() => {});
      }
    })
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (message && message.type === 'SUBMIT_COMMUNITY_REPORT_BATCH') {
    const tabId = sender?.tab?.id;
    const batchId = message.batchId || '';
    const session = tabId != null ? batchReportSessionsByTab.get(tabId) : null;
    const mergedReports = Array.isArray(message.reports)
      ? message.reports.map((rep) => {
          if (!rep || rep.sanitizedDataUrl || !session || !rep.key) return rep;
          const stored = session.items.get(rep.key);
          if (stored && stored.sanitizedDataUrl) {
            return Object.assign({}, rep, {
              sanitizedDataUrl: stored.sanitizedDataUrl,
              width: rep.width || stored.width || 0,
              height: rep.height || stored.height || 0
            });
          }
          return rep;
        })
      : [];

    submitCommunityReportBatchToHf(mergedReports, (percent, stage) => {
      if (tabId != null) {
        ext.tabs.sendMessage(tabId, {
          type: 'COMMUNITY_REPORT_BATCH_PROGRESS',
          batchId,
          percent,
          stage
        }).catch(() => {});
      }
    })
      .then((res) => {
        if (res && res.ok && tabId != null) {
          batchReportSessionsByTab.delete(tabId);
        }
        sendResponse(res);
      })
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (message && message.type === 'GET_BATCH_REPORT_SESSION') {
    const tabId = sender?.tab?.id;
    const sess = tabId != null ? batchReportSessionsByTab.get(tabId) : null;
    if (sess && sess.active) {
      sendResponse({ ok: true, active: true, session: serializeBatchSession(sess) });
    } else {
      sendResponse({ ok: true, active: false, session: null });
    }
    return false;
  }

  if (message && message.type === 'UPSERT_BATCH_REPORT_ITEM') {
    const tabId = sender?.tab?.id;
    const key = typeof message.key === 'string' ? message.key : '';
    const item = message.item && typeof message.item === 'object' ? Object.assign({}, message.item, { key }) : null;
    if (tabId != null && key && item) {
      let sess = batchReportSessionsByTab.get(tabId);
      if (!sess) {
        sess = { active: true, useWebpageMode: false, sourceTabId: null, items: new Map() };
        batchReportSessionsByTab.set(tabId, sess);
      }
      const prev = sess.items.get(key);
      if (prev && prev.sanitizedDataUrl && !item.sanitizedDataUrl) {
        item.sanitizedDataUrl = prev.sanitizedDataUrl;
      }
      sess.items.set(key, item);
      if (item.modality === 'image' && !item.sanitizedDataUrl && item.srcUrl) {
        fetchImageAsSanitizedJpeg(item.srcUrl, 768, 0.85)
          .then((fetched) => {
            if (!fetched || !fetched.sanitizedDataUrl) return;
            const liveSess = batchReportSessionsByTab.get(tabId);
            const liveItem = liveSess && liveSess.items.get(key);
            if (liveItem && !liveItem.sanitizedDataUrl) {
              liveItem.sanitizedDataUrl = fetched.sanitizedDataUrl;
              if (!liveItem.width) liveItem.width = fetched.width;
              if (!liveItem.height) liveItem.height = fetched.height;
            }
          })
          .catch(() => {});
      }
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message && message.type === 'REMOVE_BATCH_REPORT_ITEM') {
    const tabId = sender?.tab?.id;
    const key = typeof message.key === 'string' ? message.key : '';
    if (tabId != null && key) {
      const sess = batchReportSessionsByTab.get(tabId);
      if (sess) sess.items.delete(key);
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message && message.type === 'SET_BATCH_REPORT_USE_WEBPAGE') {
    const tabId = sender?.tab?.id;
    if (tabId != null) {
      const sess = batchReportSessionsByTab.get(tabId);
      if (sess) sess.useWebpageMode = Boolean(message.useWebpageMode);
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message && message.type === 'EXIT_BATCH_REPORT_MODE') {
    const tabId = sender?.tab?.id;
    if (tabId != null) {
      batchReportSessionsByTab.delete(tabId);
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message && message.type === 'CACHE_REPORTED_CLASSIFICATIONS') {
    const items = Array.isArray(message.items) ? message.items : [];
    if (items.length === 0) {
      sendResponse({ ok: true, cached: 0 });
      return false;
    }
    const MAX_CHUNK_BYTES = 450000;
    let chunk = [];
    let chunkBytes = 0;
    const flushChunk = () => {
      if (!chunk.length) return;
      sendToNativeFireAndForget({
        version: 2,
        type: 'cacheReportedClassifications',
        items: chunk,
        timestamp: Date.now()
      });
      chunk = [];
      chunkBytes = 0;
    };
    for (const rawItem of items) {
      if (!rawItem || typeof rawItem !== 'object') continue;
      let item = rawItem;
      let approxBytes = JSON.stringify(item).length;
      if (approxBytes > MAX_CHUNK_BYTES && item.sanitizedDataUrl) {
        item = Object.assign({}, item, { sanitizedDataUrl: '' });
        approxBytes = JSON.stringify(item).length;
      }
      if (chunk.length > 0 && chunkBytes + approxBytes > MAX_CHUNK_BYTES) {
        flushChunk();
      }
      chunk.push(item);
      chunkBytes += approxBytes;
    }
    flushChunk();
    sendResponse({ ok: true, queued: items.length });
    return false;
  }

  if (message && message.type === 'ENTER_BATCH_REPORT_MODE') {
    (async () => {
      let targetTab = null;
      const activeTabs = await ext.tabs.query({ active: true, currentWindow: true }).catch(() => []);
      if (activeTabs[0] && /^https?:\/\//i.test(activeTabs[0].url || '')) {
        targetTab = activeTabs[0];
      } else {
        const httpTabs = await ext.tabs.query({ url: ['http://*/*', 'https://*/*'] }).catch(() => []);
        if (httpTabs.length > 0) {
          httpTabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
          targetTab = httpTabs.find((t) => t.active && !t.discarded) || httpTabs.find((t) => !t.discarded) || httpTabs[0];
        }
      }
      if (!targetTab || targetTab.id == null) {
        sendResponse({ ok: false, error: 'Open a webpage tab first to enter reporting mode.' });
        return;
      }
      if (targetTab.windowId != null && ext.windows && ext.windows.update) {
        await ext.windows.update(targetTab.windowId, { focused: true }).catch(() => {});
      }
      await ext.tabs.update(targetTab.id, { active: true }).catch(() => {});
      const sourceTabId = sender?.tab?.id ?? null;
      let sess = batchReportSessionsByTab.get(targetTab.id);
      if (!sess || !sess.active) {
        sess = { active: true, useWebpageMode: false, sourceTabId, items: new Map() };
        batchReportSessionsByTab.set(targetTab.id, sess);
      } else {
        sess.sourceTabId = sourceTabId ?? sess.sourceTabId;
      }
      const res = await ext.tabs.sendMessage(targetTab.id, {
        type: 'ACTIVATE_BATCH_REPORT_MODE',
        sourceTabId: sess.sourceTabId,
        session: serializeBatchSession(sess)
      }).catch((err) => ({ ok: false, error: err?.message || String(err) }));
      if (!res || res.ok === false) {
        sendResponse({
          ok: false,
          error: (res && res.error) ? res.error : 'Could not reach the webpage tab. Reload that webpage and try again.'
        });
        return;
      }
      sendResponse({ ok: true, tabId: targetTab.id });
    })().catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (message && message.type === 'BATCH_REPORT_FOCUS_SOURCE_TAB') {
    const sourceTabId = message.sourceTabId;
    if (sourceTabId != null) {
      ext.tabs.get(sourceTabId).then((tab) => {
        if (tab && tab.windowId != null && ext.windows && ext.windows.update) {
          ext.windows.update(tab.windowId, { focused: true }).catch(() => {});
        }
        return ext.tabs.update(sourceTabId, { active: true });
      }).catch(() => {});
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message && message.type === 'CANCEL_ALL') {
    cancelAllNativeWork({ unloadModels: Boolean(message.unloadModels) });
    sendResponse({ ok: true });
    return false;
  }

  if (message && message.type === 'OPEN_CLASSIFIERS_FOLDER') {
    sendToNative({ version: 2, type: 'openClassifiersFolder' })
      .then((res) => sendResponse(res || { ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  return false;
});

// ============================================================================
// OPT-IN NON-ANONYMOUS COMMUNITY MISCLASSIFICATION REPORTING (HUGGING FACE PRs)
// ============================================================================

const COMMUNITY_REPORTS_HF_REPO = 'LuckyCow/fvf-community-reports';

const menuSyncChains = new Map();

function syncSerializedContextMenuItem({ id, title, readEnabled, onBeforeApply }) {
  const prev = menuSyncChains.get(id) || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      if (!ext.contextMenus || !ext.contextMenus.create) return;
      let enabled = false;
      try {
        enabled = Boolean(await readEnabled());
      } catch (_) {}
      if (typeof onBeforeApply === 'function') {
        onBeforeApply(enabled);
      }
      await new Promise((resolve) => {
        try {
          const p = ext.contextMenus.remove(id, () => {
            void ext.runtime.lastError;
            resolve();
          });
          if (p && typeof p.then === 'function') p.then(resolve).catch(resolve);
        } catch (_) {
          resolve();
        }
      });
      if (enabled) {
        await new Promise((resolve) => {
          try {
            ext.contextMenus.create(
              { id, title, contexts: ['all'] },
              () => {
                void ext.runtime.lastError;
                resolve();
              }
            );
          } catch (e) {
            console.warn(`[ContextMenu] create(${id}) failed:`, e);
            resolve();
          }
        });
      }
    });
  menuSyncChains.set(id, next);
  return next;
}

function syncCommunityReportContextMenu() {
  return syncSerializedContextMenuItem({
    id: 'report-misclassification',
    title: 'Report incorrect FvF classification',
    readEnabled: async () => {
      const res = await ext.storage.local.get(['communityReportingEnabled']);
      return Boolean(res?.communityReportingEnabled);
    }
  });
}

let manualBlurContextMenuEnabled = false;

function syncBlurContextMenu() {
  return syncSerializedContextMenuItem({
    id: 'toggle-blur',
    title: 'Toggle AI blur',
    readEnabled: async () => {
      const storageArea = ext.storage && (ext.storage.sync || ext.storage.local);
      if (storageArea && storageArea.get) {
        const res = await storageArea.get(['enableManualBlurContextMenu']);
        return Boolean(res?.enableManualBlurContextMenu);
      }
      return false;
    },
    onBeforeApply: (enabled) => {
      manualBlurContextMenuEnabled = enabled;
    }
  });
}

syncCommunityReportContextMenu().catch(() => {});
syncBlurContextMenu().catch(() => {});

function arrayBufferToBase64(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function dataUrlToUint8Array(dataUrl) {
  const commaIdx = dataUrl.indexOf(',');
  const b64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function sha256Hex(uint8Array) {
  const digest = await crypto.subtle.digest('SHA-256', uint8Array);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function sanitizeImageForCommunityReport(srcUrl, maxDim = 1024, quality = 0.92) {
  if (!srcUrl || typeof srcUrl !== 'string') {
    throw new Error('Missing image source URL');
  }
  let blob = null;
  if (srcUrl.startsWith('data:')) {
    const resp = await fetch(srcUrl);
    blob = await resp.blob();
  } else if (srcUrl.startsWith('http://') || srcUrl.startsWith('https://')) {
    const controller = new AbortController();
    const tid = setTimeout(() => controller.abort(), 10000);
    const resp = await fetch(srcUrl, {
      signal: controller.signal,
      credentials: 'omit',
      headers: { Accept: 'image/*,*/*;q=0.8' }
    });
    clearTimeout(tid);
    if (!resp || !resp.ok) {
      throw new Error(`Could not fetch image (HTTP ${resp ? resp.status : 'error'})`);
    }
    blob = await resp.blob();
  } else {
    throw new Error('Unsupported image URL scheme');
  }

  if (!blob || blob.size === 0) {
    throw new Error('Empty image payload');
  }

  let width = 0;
  let height = 0;
  let outBlob = null;

  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob);
    width = bitmap.width || 0;
    height = bitmap.height || 0;
    if (width < 32 || height < 32) {
      bitmap.close?.();
      throw new Error('Image is too small (< 32px) to report');
    }
    if (width > maxDim || height > maxDim) {
      if (width >= height) {
        height = Math.max(1, Math.round((height * maxDim) / width));
        width = maxDim;
      } else {
        width = Math.max(1, Math.round((width * maxDim) / height));
        height = maxDim;
      }
    }
    if (typeof OffscreenCanvas !== 'undefined') {
      const off = new OffscreenCanvas(width, height);
      const ctx = off.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(bitmap, 0, 0, width, height);
      bitmap.close?.();
      outBlob = await off.convertToBlob({ type: 'image/jpeg', quality });
      off.width = 0;
      off.height = 0;
    } else if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(bitmap, 0, 0, width, height);
      bitmap.close?.();
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      canvas.width = 0;
      canvas.height = 0;
      const bytes = dataUrlToUint8Array(dataUrl);
      const hash = await sha256Hex(bytes);
      return {
        sanitizedDataUrl: dataUrl,
        sha256: hash,
        width,
        height,
        byteLength: bytes.byteLength
      };
    } else {
      bitmap.close?.();
      throw new Error('Canvas re-encoding unavailable in this browser context');
    }
  } else {
    throw new Error('createImageBitmap unavailable for EXIF stripping');
  }

  const ab = await outBlob.arrayBuffer();
  const bytes = new Uint8Array(ab);
  const hash = await sha256Hex(bytes);
  const sanitizedDataUrl = `data:image/jpeg;base64,${arrayBufferToBase64(ab)}`;
  return {
    sanitizedDataUrl,
    sha256: hash,
    width,
    height,
    byteLength: bytes.byteLength
  };
}

async function sanitizeTextForCommunityReport(rawText) {
  const clean = String(rawText || '').replace(/\r\n?/g, '\n').trim().slice(0, 50000);
  if (clean.length < 10) {
    throw new Error('Text is too short (< 10 characters) to report');
  }
  const bytes = new TextEncoder().encode(clean);
  const hash = await sha256Hex(bytes);
  return {
    text: clean,
    sha256: hash,
    charLength: clean.length,
    byteLength: bytes.byteLength
  };
}

async function verifyCommunityHfToken(token) {
  const clean = String(token || '').trim();
  const clearVerifiedUser = async (keepToken = true) => {
    try {
      if (keepToken && clean) {
        await ext.storage.local.set({ communityHfToken: clean });
      }
      await ext.storage.local.remove(keepToken && clean ? ['communityHfUsername'] : ['communityHfToken', 'communityHfUsername']);
    } catch (_) {}
  };

  if (!clean || !clean.startsWith('hf_')) {
    await clearVerifiedUser(Boolean(clean));
    return { ok: false, error: 'Token must start with hf_' };
  }
  const resp = await fetch('https://huggingface.co/api/whoami-v2', {
    method: 'GET',
    headers: { Authorization: `Bearer ${clean}` }
  });
  if (!resp.ok) {
    await clearVerifiedUser(true);
    return { ok: false, error: `Hugging Face rejected token (HTTP ${resp.status})` };
  }
  const data = await resp.json();
  const username = data && typeof data.name === 'string' ? data.name.trim() : '';
  if (!username) {
    await clearVerifiedUser(true);
    return { ok: false, error: 'Could not read Hugging Face username from token' };
  }
  const accessToken = data?.auth?.accessToken;
  const role = String(accessToken?.role || data?.scope?.role || '').toLowerCase();
  if (role === 'read') {
    await clearVerifiedUser(true);
    return {
      ok: false,
      error: 'Read-only token (no write permission). Use a Write token or enable "Write access to discussions and pull requests".'
    };
  }
  if ((role === 'finegrained' || role === 'fine-grained') && accessToken?.fineGrained) {
    const fg = accessToken.fineGrained;
    const globalPerms = Array.isArray(fg.global) ? fg.global : [];
    const hasGlobalWrite = globalPerms.includes('discussion.write') || globalPerms.includes('repo.write');
    const scopedList = Array.isArray(fg.scoped) ? fg.scoped : [];
    const hasScopedTarget = scopedList.some((entry) => {
      const entityName = String(entry?.entity?.name || '');
      const perms = Array.isArray(entry?.permissions) ? entry.permissions : [];
      const canWrite = perms.includes('discussion.write') || perms.includes('repo.write');
      return canWrite && (entityName === COMMUNITY_REPORTS_HF_REPO || entityName === 'LuckyCow');
    });
    if (!hasGlobalWrite && !hasScopedTarget) {
      await clearVerifiedUser(true);
      return {
        ok: false,
        error: 'Fine-grained token lacks write permission ("Write access to discussions and pull requests").'
      };
    }
  }

  // Dry-run permission probe against the target dataset PR preupload endpoint (stateless, creates no PR)
  const probeResp = await fetch(
    `https://huggingface.co/api/datasets/${COMMUNITY_REPORTS_HF_REPO}/preupload/main?create_pr=1`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${clean}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        files: [{ path: 'reports/_probe/check.json', size: 2, sample: 'e30=' }]
      })
    }
  );
  if (probeResp.status === 401 || probeResp.status === 403) {
    await clearVerifiedUser(true);
    return {
      ok: false,
      error: 'This token does not have write/PR permission. Use a Write token or enable "Write access to discussions and pull requests".'
    };
  }

  await ext.storage.local.set({
    communityHfToken: clean,
    communityHfUsername: username
  });
  return { ok: true, username, permission: role || 'write' };
}

async function fetchImageAsSanitizedJpeg(srcUrl, maxDim = 1024, quality = 0.92) {
  const url = String(srcUrl || '').trim();
  if (!url) return null;
  try {
    const resp = await fetch(url);
    if (!resp.ok) return null;
    const blob = await resp.blob();
    if (!blob || !blob.size) return null;
    const bmp = await createImageBitmap(blob);
    try {
      const origW = bmp.width || 0;
      const origH = bmp.height || 0;
      if (origW < 1 || origH < 1) return null;
      const scale = Math.min(1, maxDim / Math.max(origW, origH));
      const w = Math.max(1, Math.round(origW * scale));
      const h = Math.max(1, Math.round(origH * scale));
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(bmp, 0, 0, w, h);
      const jpegBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
      const buf = new Uint8Array(await jpegBlob.arrayBuffer());
      return {
        sanitizedDataUrl: `data:image/jpeg;base64,${arrayBufferToBase64(buf)}`,
        width: origW,
        height: origH
      };
    } finally {
      if (typeof bmp.close === 'function') bmp.close();
    }
  } catch (_) {
    return null;
  }
}

async function prepareCommunityReportArtifact(reportInput, username, { maxDim = 1024, quality = 0.92 } = {}) {
  const modality = reportInput?.modality === 'text' ? 'text' : 'image';
  const safeUser = username.replace(/[^a-zA-Z0-9._-]/g, '_');
  const reportedLabel = Number(reportInput?.reportedLabel) === 1 ? 1 : 0;
  const verdict = reportedLabel === 1 ? 'false_negative' : 'false_positive';

  let payloadPath = '';
  let payloadBytes = null;
  let sha256 = '';
  let shortId = '';
  let reportObj = null;

  if (modality === 'text') {
    const cleanText = String(reportInput?.text || '').replace(/\r\n?/g, '\n').trim().slice(0, 50000);
    if (cleanText.length < 10) {
      return { ok: false, error: 'Reported text is too short (< 10 characters).' };
    }
    payloadBytes = new TextEncoder().encode(cleanText);
    sha256 = await sha256Hex(payloadBytes);
    shortId = sha256.slice(0, 16);
    payloadPath = `reports/${safeUser}/${shortId}/text.txt`;
    reportObj = {
      modality: 'text',
      sha256,
      reporter_hf_user: username,
      reported_label: reportedLabel,
      verdict,
      model_id: String(reportInput?.modelId || 'unknown'),
      model_score: typeof reportInput?.modelScore === 'number' ? Number(reportInput.modelScore.toFixed(4)) : null,
      char_length: cleanText.length,
      byte_length: payloadBytes.byteLength
    };
  } else {
    let sanitizedDataUrl = String(reportInput?.sanitizedDataUrl || '');
    let imgWidth = Number(reportInput?.width || 0);
    let imgHeight = Number(reportInput?.height || 0);
    if (!sanitizedDataUrl.startsWith('data:image/jpeg;base64,') && reportInput?.srcUrl) {
      const fetched = await fetchImageAsSanitizedJpeg(reportInput.srcUrl, maxDim, quality);
      if (fetched && fetched.sanitizedDataUrl) {
        sanitizedDataUrl = fetched.sanitizedDataUrl;
        if (!imgWidth) imgWidth = fetched.width;
        if (!imgHeight) imgHeight = fetched.height;
      }
    }
    if (!sanitizedDataUrl.startsWith('data:image/jpeg;base64,')) {
      return { ok: false, error: 'Missing sanitized JPEG preview bytes.' };
    }

    payloadBytes = dataUrlToUint8Array(sanitizedDataUrl);
    sha256 = await sha256Hex(payloadBytes);
    shortId = sha256.slice(0, 16);
    payloadPath = `reports/${safeUser}/${shortId}/image.jpg`;
    reportObj = {
      modality: 'image',
      sha256,
      reporter_hf_user: username,
      reported_label: reportedLabel,
      verdict,
      model_id: String(reportInput?.modelId || 'unknown'),
      model_score: typeof reportInput?.modelScore === 'number' ? Number(reportInput.modelScore.toFixed(4)) : null,
      width: imgWidth,
      height: imgHeight,
      byte_length: payloadBytes.byteLength
    };
  }

  const basePath = `reports/${safeUser}/${shortId}`;
  const jsonPath = `${basePath}/report.json`;
  const jsonStr = JSON.stringify(reportObj, null, 2);
  const jsonBytes = new TextEncoder().encode(jsonStr);

  return {
    ok: true,
    modality,
    reportedLabel,
    verdict,
    sha256,
    shortId,
    payloadPath,
    payloadBytes,
    jsonPath,
    jsonBytes,
    reportObj
  };
}

async function hfFetchWithRetry(url, init, stepLabel, { retries = 2, timeoutMs = 45000 } = {}) {
  let hostLabel = 'huggingface.co';
  try {
    hostLabel = new URL(url).host || hostLabel;
  } catch (_) {}

  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const reqInit = controller ? Object.assign({}, init, { signal: controller.signal }) : init;
      const resp = await fetch(url, reqInit);
      if (timer) clearTimeout(timer);
      if (!resp.ok && (resp.status >= 500 || resp.status === 429) && attempt < retries) {
        await new Promise((r) => setTimeout(r, 450 * (attempt + 1)));
        continue;
      }
      return { ok: true, resp };
    } catch (err) {
      if (timer) clearTimeout(timer);
      lastErr = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 450 * (attempt + 1)));
        continue;
      }
    }
  }
  const msg = lastErr?.name === 'AbortError'
    ? `Timed out after ${Math.round(timeoutMs / 1000)}s`
    : (lastErr?.message || String(lastErr || 'Network error'));
  return {
    ok: false,
    networkError: true,
    error: `Hugging Face ${stepLabel} network error (${hostLabel}): ${msg}`
  };
}

async function commitCommunityArtifactsToHf(artifacts, token, headerSummary, headerDescription, onProgress) {
  onProgress?.(15, 'Preparing Hugging Face pull request…');

  const fileEntries = [];
  for (const art of artifacts) {
    fileEntries.push({ path: art.payloadPath, bytes: art.payloadBytes, sha256: art.sha256 });
    fileEntries.push({ path: art.jsonPath, bytes: art.jsonBytes, sha256: null });
  }

  const preAttempt = await hfFetchWithRetry(
    `https://huggingface.co/api/datasets/${COMMUNITY_REPORTS_HF_REPO}/preupload/main?create_pr=1`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        files: fileEntries.map((entry) => ({
          path: entry.path,
          size: entry.bytes.byteLength,
          sample: arrayBufferToBase64(entry.bytes.slice(0, 512))
        }))
      })
    },
    'preupload'
  );
  if (!preAttempt.ok) return preAttempt;
  const preResp = preAttempt.resp;
  if (!preResp.ok) {
    const errBody = await preResp.text().catch(() => '');
    return {
      ok: false,
      error: `Hugging Face preupload failed (HTTP ${preResp.status}). Ensure ${COMMUNITY_REPORTS_HF_REPO} exists and token has write access. ${errBody.slice(0, 140)}`
    };
  }
  const preJson = await preResp.json();
  const modeByPath = new Map();
  for (const f of (preJson?.files || [])) {
    if (f?.path) modeByPath.set(f.path, f.uploadMode || 'regular');
  }

  onProgress?.(35, artifacts.length > 1 ? `Uploading ${artifacts.length} reports to Hugging Face…` : 'Uploading report to Hugging Face…');

  const lfsEntries = [];
  for (const entry of fileEntries) {
    if (modeByPath.get(entry.path) === 'lfs') {
      if (!entry.sha256) {
        entry.sha256 = await sha256Hex(entry.bytes);
      }
      lfsEntries.push(entry);
    }
  }

  if (lfsEntries.length > 0) {
    const uniqueLfsByOid = new Map();
    for (const entry of lfsEntries) {
      if (!uniqueLfsByOid.has(entry.sha256)) {
        uniqueLfsByOid.set(entry.sha256, entry);
      }
    }
    const lfsUniqueList = Array.from(uniqueLfsByOid.values());
    const lfsBatchAttempt = await hfFetchWithRetry(
      `https://huggingface.co/datasets/${COMMUNITY_REPORTS_HF_REPO}.git/info/lfs/objects/batch`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.git-lfs+json',
          'Content-Type': 'application/vnd.git-lfs+json'
        },
        body: JSON.stringify({
          operation: 'upload',
          transfers: ['basic'],
          objects: lfsUniqueList.map((e) => ({ oid: e.sha256, size: e.bytes.byteLength })),
          hash_algo: 'sha256'
        })
      },
      'LFS batch'
    );
    if (!lfsBatchAttempt.ok) return lfsBatchAttempt;
    const lfsResp = lfsBatchAttempt.resp;
    if (!lfsResp.ok) {
      return { ok: false, error: `Hugging Face LFS batch failed (HTTP ${lfsResp.status})` };
    }
    const lfsData = await lfsResp.json();
    const lfsObjects = Array.isArray(lfsData?.objects) ? lfsData.objects : [];
    for (let i = 0; i < lfsUniqueList.length; i++) {
      const entry = lfsUniqueList[i];
      const obj = lfsObjects.find((o) => o && o.oid === entry.sha256) || lfsObjects[i];
      if (obj?.error) {
        const code = obj.error.code || 'error';
        const msg = obj.error.message || 'Check Hugging Face token permissions.';
        return { ok: false, error: `Hugging Face LFS rejected upload (${code}): ${msg}` };
      }
      if (obj?.actions?.upload?.href) {
        const putAttempt = await hfFetchWithRetry(
          obj.actions.upload.href,
          {
            method: 'PUT',
            headers: obj.actions.upload.header || {},
            body: entry.bytes
          },
          `LFS upload (${i + 1}/${lfsUniqueList.length})`,
          { timeoutMs: 60000 }
        );
        if (!putAttempt.ok) return putAttempt;
        const putResp = putAttempt.resp;
        if (!putResp.ok) {
          return { ok: false, error: `Hugging Face LFS upload failed (HTTP ${putResp.status})` };
        }
        if (obj.actions.verify?.href) {
          const verifyHeaders = Object.assign({ 'Content-Type': 'application/vnd.git-lfs+json' }, obj.actions.verify.header || {});
          if (obj.actions.verify.href.startsWith('https://huggingface.co/') && !verifyHeaders.Authorization) {
            verifyHeaders.Authorization = `Bearer ${token}`;
          }
          const verifyAttempt = await hfFetchWithRetry(
            obj.actions.verify.href,
            {
              method: 'POST',
              headers: verifyHeaders,
              body: JSON.stringify({ oid: entry.sha256, size: entry.bytes.byteLength })
            },
            `LFS verify (${i + 1}/${lfsUniqueList.length})`
          );
          if (!verifyAttempt.ok) return verifyAttempt;
          const verifyResp = verifyAttempt.resp;
          if (!verifyResp.ok) {
            return { ok: false, error: `Hugging Face LFS verify failed (HTTP ${verifyResp.status})` };
          }
        }
      }
      const uploadPct = 35 + Math.round(((i + 1) / lfsUniqueList.length) * 40);
      onProgress?.(uploadPct, artifacts.length > 1 ? `Uploaded ${i + 1}/${lfsUniqueList.length} media files…` : 'Uploaded media file…');
    }
  }

  onProgress?.(80, 'Creating Hugging Face pull request…');

  const opLines = fileEntries.map((entry) => {
    if (modeByPath.get(entry.path) === 'lfs') {
      return JSON.stringify({
        key: 'lfsFile',
        value: { path: entry.path, algo: 'sha256', oid: entry.sha256, size: entry.bytes.byteLength }
      });
    }
    return JSON.stringify({
      key: 'file',
      value: { path: entry.path, content: arrayBufferToBase64(entry.bytes), encoding: 'base64' }
    });
  });

  // Chunk large commit payloads (~2.2 MB per request) onto the same PR so large batches never hit proxy size limits
  const MAX_COMMIT_BYTES = 2200000;
  const commitChunks = [];
  let currentChunk = [];
  let currentBytes = 0;
  for (const line of opLines) {
    const lineBytes = line.length + 1;
    if (currentChunk.length > 0 && currentBytes + lineBytes > MAX_COMMIT_BYTES) {
      commitChunks.push(currentChunk);
      currentChunk = [];
      currentBytes = 0;
    }
    currentChunk.push(line);
    currentBytes += lineBytes;
  }
  if (currentChunk.length > 0) {
    commitChunks.push(currentChunk);
  }

  let prUrl = `https://huggingface.co/datasets/${COMMUNITY_REPORTS_HF_REPO}/discussions`;
  let prBranchRef = null;
  for (let cIdx = 0; cIdx < commitChunks.length; cIdx++) {
    const chunkLines = commitChunks[cIdx];
    const isFirst = cIdx === 0;
    const chunkSummary = commitChunks.length > 1
      ? `${headerSummary} (part ${cIdx + 1}/${commitChunks.length})`
      : headerSummary;
    const headerLine = JSON.stringify({
      key: 'header',
      value: {
        summary: chunkSummary,
        description: headerDescription
      }
    });
    const commitUrl = isFirst
      ? `https://huggingface.co/api/datasets/${COMMUNITY_REPORTS_HF_REPO}/commit/main?create_pr=1`
      : `https://huggingface.co/api/datasets/${COMMUNITY_REPORTS_HF_REPO}/commit/${encodeURIComponent(prBranchRef)}`;

    const commitAttempt = await hfFetchWithRetry(
      commitUrl,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/x-ndjson'
        },
        body: [headerLine, ...chunkLines].join('\n')
      },
      `commit PR (${cIdx + 1}/${commitChunks.length})`,
      { timeoutMs: 60000 }
    );
    if (!commitAttempt.ok) return commitAttempt;
    const commitResp = commitAttempt.resp;
    if (!commitResp.ok) {
      const errText = await commitResp.text().catch(() => '');
      return { ok: false, error: `Hugging Face commit PR failed (HTTP ${commitResp.status}): ${errText.slice(0, 180)}` };
    }
    const commitJson = await commitResp.json().catch(() => ({}));
    if (isFirst) {
      prUrl = commitJson?.pullRequestUrl || commitJson?.commitUrl || prUrl;
      const prMatch = String(prUrl).match(/\/discussions\/(\d+)/);
      if (prMatch) {
        prBranchRef = `refs/pr/${prMatch[1]}`;
      } else if (commitChunks.length > 1) {
        return { ok: false, error: 'Hugging Face created PR without a pull request number for remaining batch chunks.' };
      }
    }
    if (commitChunks.length > 1) {
      const pct = 80 + Math.round(((cIdx + 1) / commitChunks.length) * 19);
      onProgress?.(pct, `Committed batch part ${cIdx + 1}/${commitChunks.length}…`);
    }
  }

  onProgress?.(100, 'Submitted');
  return {
    ok: true,
    prUrl,
    sha256: artifacts[0]?.sha256 || '',
    count: artifacts.length
  };
}

async function submitCommunityReportToHf(reportInput, onProgress) {
  const stored = await ext.storage.local.get(['communityReportingEnabled', 'communityHfToken', 'communityHfUsername']);
  if (!stored?.communityReportingEnabled) {
    return { ok: false, error: 'Opt-in community reporting is disabled in Options.' };
  }
  const token = String(stored?.communityHfToken || '').trim();
  const username = String(stored?.communityHfUsername || '').trim();
  if (!token || !username) {
    return { ok: false, error: 'Verify your Hugging Face token in Options first.' };
  }

  const art = await prepareCommunityReportArtifact(reportInput, username);
  if (!art.ok) return art;

  const headerSummary = `Community ${art.modality} report (${art.verdict}) by @${username} [${art.shortId}]`;
  const headerDescription = `Modality: ${art.modality} | Verdict: ${art.verdict} | Model ID: ${art.reportObj.model_id} (${art.reportObj.model_score ?? 'n/a'})`;
  return commitCommunityArtifactsToHf([art], token, headerSummary, headerDescription, onProgress);
}

async function submitCommunityReportBatchToHf(reportsInput, onProgress) {
  const stored = await ext.storage.local.get(['communityHfToken', 'communityHfUsername']);
  const token = String(stored?.communityHfToken || '').trim();
  const username = String(stored?.communityHfUsername || '').trim();
  if (!token || !username) {
    return { ok: false, error: 'Verify your Hugging Face token in Options -> Misclassification reporting first.' };
  }
  if (!Array.isArray(reportsInput) || reportsInput.length === 0) {
    return { ok: false, error: 'No marked elements to submit.' };
  }

  onProgress?.(5, 'Preparing marked elements…');
  const isLargeBatch = reportsInput.length > 5;
  const imgOpts = isLargeBatch ? { maxDim: 768, quality: 0.85 } : { maxDim: 1024, quality: 0.92 };
  const dedupedByShortId = new Map();
  let skippedCount = 0;
  for (const item of reportsInput) {
    const art = await prepareCommunityReportArtifact(item, username, imgOpts);
    if (!art.ok) {
      skippedCount += 1;
      continue;
    }
    dedupedByShortId.set(art.shortId, art);
  }
  const artifacts = Array.from(dedupedByShortId.values());
  if (artifacts.length === 0) {
    return { ok: false, error: 'None of the marked elements could be prepared for submission.' };
  }

  const aiCount = artifacts.filter((a) => a.reportedLabel === 1).length;
  const authenticCount = artifacts.length - aiCount;
  const headerSummary = `Community batch report (${artifacts.length} items: ${aiCount} AI, ${authenticCount} Authentic) by @${username}`;
  const headerDescription = `Single-commit batch submission of ${artifacts.length} marked elements (${aiCount} AI, ${authenticCount} Authentic${skippedCount ? `, ${skippedCount} skipped` : ''}).`;
  return commitCommunityArtifactsToHf(artifacts, token, headerSummary, headerDescription, onProgress);
}
