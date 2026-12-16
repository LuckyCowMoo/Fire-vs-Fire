// Cross-browser extension API abstraction (Chrome/Firefox compatibility)
if (window.__AI_DETECTOR_BOOTSTRAPPED__) {
  console.warn('[AI Detector] Content script already initialized; skipping duplicate init');
} else {
  window.__AI_DETECTOR_BOOTSTRAPPED__ = true;

const ext = typeof browser !== 'undefined' ? browser : chrome;
const VE = globalThis.FVFVisualEffects;
const ENS = globalThis.FVFEnsembles;
const TU = globalThis.FVFTextUtils;

if (typeof window !== 'undefined' && window.location && typeof window.location.hash === 'string' && window.location.hash.includes('fvf_bellows_collector=1')) {
  window.__FVF_BELLOWS_COLLECTOR_ACTIVE = true;
}

// ============================================================================
// FvF BELLOWS — INTERACTIVE DATASET GATHERING MODE (GREEN EMBERS + 1-CLICK)
// ============================================================================
const bellowsCollector = {
  active: false,
  paused: false,
  boxMode: false,
  jobId: null,
  modality: 'image',
  prompt: '',
  counts: { positives: 0, hard_negatives: 0, base_negatives: 0 },
  elToRecord: new WeakMap(),
  trackedEls: new Set(),
  overlayRefs: new Map(),
  hudEl: null,
  emberCanvas: null,
  emberRaf: null,
  frameEl: null,
  marqueeEl: null,
  dragStart: null
};

function isBellowsCollectorActive() {
  return Boolean(window.__FVF_BELLOWS_COLLECTOR_ACTIVE || bellowsCollector.active);
}

// ============================================================================
// BATCH MISCLASSIFICATION REPORTING MODE
// ============================================================================
const batchReportMode = {
  active: false,
  submitting: false,
  useWebpageMode: false,
  sourceTabId: null,
  itemsByKey: new Map(),
  elToKey: new WeakMap(),
  keyToEl: new Map(),
  overlayRefs: new Map(),
  hoverOutlineEls: [],
  lastHoverCandidates: [],
  frozenAmbiguousHover: false,
  pickerBackdropEl: null,
  listBackdropEl: null,
  listModalEl: null,
  listPinned: false,
  listHoverTimer: null,
  listFilterLabel: null,
  dockEl: null,
  webpageBoxEl: null,
  webpageBtnEl: null,
  hudEl: null,
  aiCountEl: null,
  authenticCountEl: null,
  countersEl: null,
  submitBtnEl: null,
  closeBtnEl: null,
  frameEl: null,
  emberCanvas: null,
  emberRaf: null,
  fxLayerEl: null,
  suppressNextContextUntil: 0,
  hoverRaf: null,
  repositionRaf: null,
  rebindTimer: null,
  rebindObserver: null,
  cleanupFns: []
};

let activeBatchProgressHandler = null;

function isBatchReportModeActive() {
  return Boolean(batchReportMode.active);
}

// Unique page context identifier for this page instance (used by Native Host to drop stale items on navigation)
let currentPageId = 'page-' + Math.random().toString(16).slice(2, 10) + '-' + Date.now();

/**
 * USER SETTINGS - Loaded from extension storage
 * These values are synced from the options page
 */
let settings = {
  enabled: true,                  // Master toggle for the extension
  altTextOnly: true,              // If true, only process images with alt text (default: true)
  ignoreSmallImages: true,        // Skip physically small images such as avatars and UI icons
  investigator: true,             // Automatically locate higher-res candidates for small/compressed thumbnails
  blurAmount: 3,                  // Blur radius (px) for flagged images
  borderMultiplier: 1,            // Multiplier for border width calculation
  borderColor: '#ff0064',       // Color for image borders and text strikethrough (red)
  miniBatchSize: 16,              // Legacy setting
  classificationDelay: 10,        // Minimal micro-task yield (ms)
  imageCaptureQuality: 1,         // JPEG quality (0.2-1) for image capture
  textBlurAmount: 2,              // Blur radius (px) for flagged text
  textStrikethroughEnabled: true, // Whether to apply strikethrough on AI text
  imageAiThreshold: 0.75,          // Threshold (0-1) for flagging images as AI (0.5 = 50%)
  minImageDimension: 80,          // Minimum natural and rendered pixel size (px) for images
  textAiThreshold: 0.75,           // Threshold (0-1) for flagging text as AI
  minTextLength: 250,             // Minimum character length for text to be classified
  verboseLogs: false,             // Show detailed logging for processing details
  lazyLoad: false,                // Unload models after use (true) or keep in memory (false)
  cornerDockedBadge: true,        // Dock AI badges flush to top-right corner with curved fillets
  disableOptionParticles: false,  // Honor user particle preference
  ensembles: null                 // Ensemble configs (loaded from storage)
};

/**
 * PAGE TRACKING - Accumulating data and tracking
 */
let cachedImages = [];           // Legacy compatibility array
let cachedTextSections = [];     // Legacy compatibility array
let elementMap = new Map();      // Maps itemId to DOM elements
let elementToItemId = new WeakMap(); // Reverse lookup: DOM element -> itemId
let imageBySrcIndex = new Map(); // Reverse lookup: image src/currentSrc -> Set<HTMLImageElement>
let elementIndexedSrcs = new WeakMap(); // Tracks indexed src keys per element for O(1) cleanup
let pendingUnloadedImages = new Map(); // imgEl -> { onImageReady, attempts }
let pendingUnloadedImagesTimer = null;
let lastFullDomScanAt = 0;
let hoverHandlerAttached = false; // Tracks whether a global hover handler is active already
let currentHoverEl = null;       // Tracks the current hovered AI-detected element
let hoverRafPending = false;     // Throttle pointermove/scroll hover updates to one per frame
let lastPointerState = null;     // Last observed { clientX, clientY, target }
let lastHitTestCoords = null;    // Last evaluated { clientX, clientY, target }
let hoverDirty = false;          // Re-hit-test after scroll even if cursor is stationary
let hoverPriorityItemId = null;  // Pending itemId currently hovered (before/after dwell)
let hoverPrioritySentId = null;  // Pending itemId currently boosted on Native Host
let hoverPriorityTimer = null;   // Dwell timer before elevating hovered item to P0
const HOVER_PRIORITY_DWELL_MS = 120;
let scanPaused = false;            // Pause periodic scans while tab is hidden
let settingsLoaded = false;        // Guard against classifying with unloaded default ensembles
let processedImages = new WeakSet(); // WeakSet: elements automatically GC'd when removed from DOM
let provisionalAiElements = new WeakSet(); // Elements keeping prior AI effects while higher-res src re-classifies
let itemResults = new Map();     // itemId -> { modality, ensembles: { ensembleId: { score, label, displayLabel } } }
let pendingItemIds = new Set();  // Item IDs queued for classification (awaiting result)
const safeFlashedItemIds = new Set(); // Safe-item IDs that already played the completion flash
const replacementImageCache = new Map(); // "${libId}|${itemId}" -> JPEG dataUrl (LRU bounded)
const MAX_TAB_REPLACEMENT_CACHE = 96;
const replacementImageInFlight = new Set();
const replacementPushTimers = new Map(); // "${libId}|${itemId}" -> fallback timeout id
let replacementRequestGen = 0;
let replacementRequestQueue = []; // Array<{ cacheKey, itemId, libId, aspectRatio, inViewport, onLoaded, gen }>
const replacementQueuedMap = new Map(); // cacheKey -> queued entry
let activeReplacementFetchCount = 0;
const MAX_CONCURRENT_REPLACEMENT_FETCHES = 4;
let replacementPumpScheduled = false;
let reapplyEffectsGen = 0;
let lastEnsembleSignature = null;
let lastEnsembleStyleSignature = null;
let ensembleByIdCache = null;
let seenTextContent = new Set();
let textItemFullContent = new Map(); // itemId -> full normalized text section for community reporting
let hoverPointerHandler = null;
let hoverScrollHandler = null;
let hoverMouseLeaveHandler = null;
let aiDetectedImageCount = 0;
let lastContextMenuState = null;

/**
 * OBSERVERS - Monitor page for dynamic content & viewport visibility
 */
let mutationObserver = null;     // Watches for new page updates
let intersectionObserver = null; // Watches for images entering viewport (lazy load + P1 viewport priority boost)
let scanIntervalId = null;       // Periodic scan interval
let seenImageUrls = new Set();   // Image URLs already queued or classified
let pendingMutations = [];       // Batched MutationObserver records
let mutationFlushTimer = null;   // Debounce timer for mutation processing
const MUTATION_FLUSH_MS = 120;
const TEXT_STREAM_SETTLE_MS = 650;
const TEXT_GROWTH_RECLASSIFY_DELTA = 40;
const MAX_ITEM_RESULTS = 3000;
const PERIODIC_SCAN_MS = 8000;

let processedTextElements = new WeakSet();
let streamingTextElements = new Map(); // Element -> { timerId, lastMutatedAt }
let elementClassifiedMeta = new WeakMap(); // Element -> { preview, length }
let activeMutationBatchBlocks = new Set(); // Temporarily blocks newly added/mutated trailing nodes during batch flush

function isElementInViewport(el) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return false;
  try {
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
    const vh = window.innerHeight || document.documentElement.clientHeight || 800;
    const margin = 200; // Include items just about to scroll into view
    return (
      rect.bottom >= -margin &&
      rect.right >= -margin &&
      rect.top <= vh + margin &&
      rect.left <= vw + margin
    );
  } catch (_) {
    return true;
  }
}

function getEnsembleConfigs() {
  if (!Array.isArray(settings.ensembles) || settings.ensembles.length === 0) {
    return ENS.buildDefaultEnsembles(settings);
  }
  return settings.ensembles;
}

function getEnsemblePriority(ens) {
  if (typeof ens?.priority === 'number' && Number.isFinite(ens.priority)) {
    return Math.max(1, Math.min(10, Math.round(ens.priority)));
  }
  return 5;
}

function getEnsemblesByModality() {
  const ensembles = getEnsembleConfigs();
  const byModality = { image: [], text: [] };
  ensembles.forEach((ens) => {
    if (!ens || !ens.modality || ens.enabled === false) return;
    if (ens.modality === 'image') byModality.image.push(ens);
    if (ens.modality === 'text') byModality.text.push(ens);
  });
  byModality.image.sort((a, b) => getEnsemblePriority(a) - getEnsemblePriority(b));
  byModality.text.sort((a, b) => getEnsemblePriority(a) - getEnsemblePriority(b));
  return byModality;
}

function hasActiveModality(modality) {
  if (!settings.enabled) return false;
  const byMod = getEnsemblesByModality();
  return Array.isArray(byMod[modality]) && byMod[modality].length > 0;
}

function buildModelConfig() {
  const ensemblesByModality = getEnsemblesByModality();
  return {
    ensemblesByModality: {
      image: (ensemblesByModality.image || []).map((ens, idx) => ({
        id: ens.id,
        order: idx,
        classifiers: ens.classifiers || [],
        weights: ens.weights || null,
        priority: getEnsemblePriority(ens),
        threshold: typeof ens.threshold === 'number' ? ens.threshold : 0.5,
        classifierArgs: (ens.classifierArgs && typeof ens.classifierArgs === 'object') ? ens.classifierArgs : null,
        replaceMode: ens?.styles?.image?.replaceMode || 'off',
        replaceLibraryId: typeof ens?.styles?.image?.replaceLibraryId === 'string'
          ? ens.styles.image.replaceLibraryId.trim()
          : ''
      })),
      text: (ensemblesByModality.text || []).map((ens) => ({
        id: ens.id,
        classifiers: ens.classifiers || [],
        weights: ens.weights || null,
        classifierArgs: (ens.classifierArgs && typeof ens.classifierArgs === 'object') ? ens.classifierArgs : null,
        priority: getEnsemblePriority(ens)
      }))
    },
    lazyLoad: settings.lazyLoad,
    streamResults: true
  };
}

function computeEnsembleSignature(ensembles, includeStyles) {
  if (!Array.isArray(ensembles)) return '';
  const normalized = ensembles.map((ens) => {
    const base = {
      id: ens.id || '',
      modality: ens.modality || '',
      enabled: ens.enabled !== false,
      classifiers: Array.isArray(ens.classifiers) ? [...ens.classifiers].sort() : [],
      classifierArgs: (ens.classifierArgs && typeof ens.classifierArgs === 'object') ? ens.classifierArgs : null,
    };
    if (includeStyles) {
      base.weights = Array.isArray(ens.weights) ? [...ens.weights] : null;
      base.name = typeof ens.name === 'string' ? ens.name.trim() : '';
      base.threshold = typeof ens.threshold === 'number' ? ens.threshold : 0.75;
      base.priority = getEnsemblePriority(ens);
      base.flagByDefault = Boolean(ens.flagByDefault);
      base.safeFlash = Boolean(ens.safeFlash);
      base.styles = ens.styles || {};
    }
    return base;
  });
  normalized.sort((a, b) => a.id.localeCompare(b.id));
  return JSON.stringify(normalized);
}

function updateEnsembleSignatures() {
  const ensembles = getEnsembleConfigs();
  lastEnsembleSignature = computeEnsembleSignature(ensembles, false);
  lastEnsembleStyleSignature = computeEnsembleSignature(ensembles, true);
  ensembleByIdCache = null;
}

function rebuildEnsembleCache() {
  ensembleByIdCache = new Map();
  getEnsembleConfigs().forEach((ens) => {
    if (ens && ens.id) ensembleByIdCache.set(ens.id, ens);
  });
}

function getEnsembleById(ensembleId) {
  if (!ensembleByIdCache) rebuildEnsembleCache();
  return ensembleByIdCache.get(ensembleId);
}

function extractCanonicalResponsiveImageKey(urlStr) {
  if (!urlStr || typeof urlStr !== 'string') return '';
  try {
    // BBC iChef responsive URLs: https://ichef.bbci.co.uk/ace/standard/<width>/cpsprodpb/...
    const bbcMatch = urlStr.match(/^(https?:\/\/ichef\.bbci\.co\.uk\/(?:ace\/(?:standard|ws)|news)\/)\d+(\/.*)$/i);
    if (bbcMatch) {
      return (bbcMatch[1] + '*' + bbcMatch[2]).replace(/\.webp($|\?)/i, '$1');
    }
  } catch (_) {}
  return '';
}

function isSameResponsiveImageAsset(urlA, urlB, el = null) {
  if (!urlA || !urlB) return false;
  if (urlA === urlB) return true;
  const keyA = extractCanonicalResponsiveImageKey(urlA);
  const keyB = extractCanonicalResponsiveImageKey(urlB);
  if (keyA && keyB && keyA === keyB) return true;
  if (el && el.tagName && el.tagName.toLowerCase() === 'img') {
    const rawSrcset = (el.getAttribute && (el.getAttribute('srcset') || el.getAttribute('data-srcset'))) || '';
    if (rawSrcset && rawSrcset.includes(urlA) && rawSrcset.includes(urlB)) {
      return true;
    }
  }
  return false;
}

function indexImageSrc(srcKey, el) {
  if (!srcKey || !el) return;
  let set = imageBySrcIndex.get(srcKey);
  if (!set) {
    set = new Set();
    imageBySrcIndex.set(srcKey, set);
  }
  set.add(el);
  let tracked = elementIndexedSrcs.get(el);
  if (!tracked) {
    tracked = new Set();
    elementIndexedSrcs.set(el, tracked);
  }
  tracked.add(srcKey);
}

function unindexImageElement(el) {
  const tracked = elementIndexedSrcs.get(el);
  if (!tracked) return;
  for (const srcKey of tracked) {
    const set = imageBySrcIndex.get(srcKey);
    if (set) {
      set.delete(el);
      if (set.size === 0) imageBySrcIndex.delete(srcKey);
    }
  }
  elementIndexedSrcs.delete(el);
}

function trackElement(itemId, element, preservePrimary = false) {
  if (!itemId || !element) return;
  const existing = elementMap.get(itemId);
  if (!existing) {
    elementMap.set(itemId, new Set([element]));
  } else if (existing instanceof Set) {
    existing.add(element);
  } else {
    elementMap.set(itemId, new Set([existing, element]));
  }
  if (!preservePrimary || !elementToItemId.has(element)) {
    elementToItemId.set(element, itemId);
  }
  if (element.tagName?.toLowerCase() === 'img') {
    indexImageSrc(itemId, element);
    if (element.currentSrc && element.currentSrc !== itemId) indexImageSrc(element.currentSrc, element);
    if (element.src && element.src !== itemId) indexImageSrc(element.src, element);
  }
}

function getElementsForItem(itemId) {
  const entry = elementMap.get(itemId);
  if (!entry) return [];
  if (entry instanceof Set) {
    const alive = [];
    for (const el of entry) {
      if (el && el.isConnected) alive.push(el);
      else entry.delete(el);
    }
    if (entry.size === 0) elementMap.delete(itemId);
    return alive;
  }
  if (entry && entry.isConnected) return [entry];
  elementMap.delete(itemId);
  return [];
}

function hasResultsForElement(el) {
  if (!el) return false;
  if (el.dataset && (el.dataset.aiImageStyle || el.dataset.fvfPendingDefault === '1')) {
    return true;
  }
  if (el.classList && el.classList.contains('ai-detected')) {
    return true;
  }
  const itemId = elementToItemId.get(el);
  return itemId != null && itemResults.has(itemId);
}

function unobserveImage(el) {
  if (!el || el.tagName?.toLowerCase() !== 'img') return;
  if (intersectionObserver) {
    try { intersectionObserver.unobserve(el); } catch (_) { /* already unobserved */ }
  }
}

function observeImage(el) {
  if (!el || el.tagName?.toLowerCase() !== 'img') return;
  if (intersectionObserver) intersectionObserver.observe(el);
}

function clearStreamingTextElement(el) {
  if (!el) return;
  const entry = streamingTextElements.get(el);
  if (entry && entry.timerId) {
    clearTimeout(entry.timerId);
  }
  streamingTextElements.delete(el);
}

function clearAllStreamingTextElements() {
  streamingTextElements.forEach((entry) => {
    if (entry && entry.timerId) clearTimeout(entry.timerId);
  });
  streamingTextElements.clear();
}

function isEditableTextElement(el) {
  if (!el || !(el instanceof Element)) return true;
  if (el.isContentEditable) return true;
  if (typeof el.closest === 'function' && el.closest('[contenteditable="true"], textarea, input')) {
    return true;
  }
  return false;
}

function findEnclosingTextBlock(node) {
  if (!node) return null;
  const el = node.nodeType === 3 ? node.parentElement : node;
  if (!el || typeof el.closest !== 'function') return null;
  const block = el.closest(TU.TEXT_SELECTORS);
  if (!block || !block.isConnected) return null;
  if (isEditableTextElement(block)) return null;
  if (TU.hasNestedTextCandidate(block)) return null;
  return block;
}

function hasActiveAiVisuals(el, itemId = null) {
  if (!el || !el.classList || !el.classList.contains('ai-detected')) return false;
  if (provisionalAiElements.has(el)) return true;
  if (el.dataset && el.dataset.fvfPendingDefault === '1') {
    return Boolean(itemId && itemResults.has(itemId));
  }
  return Boolean(
    (itemId && itemResults.has(itemId)) ||
    (el.dataset && (el.dataset.aiImageStyle || el.dataset.fvfShowingReplacement === '1'))
  );
}

function clearProvisionalAiEffects(el) {
  if (!el) return;
  provisionalAiElements.delete(el);
  if (el.classList && el.classList.contains('ai-detected')) {
    aiDetectedImageCount = Math.max(0, aiDetectedImageCount - 1);
    VE.clearImageStyles(el);
    updateHoverHandlerAttachment();
  }
  if (currentHoverEl === el) currentHoverEl = null;
}

function flushSupersededItemIds(supersededIds) {
  if (!supersededIds || supersededIds.size === 0) return;
  const toCancel = [];
  supersededIds.forEach((oldItemId) => {
    if (!oldItemId || elementMap.has(oldItemId)) return;
    seenImageUrls.delete(oldItemId);
    if (pendingItemIds.has(oldItemId)) {
      pendingItemIds.delete(oldItemId);
      toCancel.push(oldItemId);
      if (hoverPriorityItemId === oldItemId) {
        if (hoverPriorityTimer) {
          clearTimeout(hoverPriorityTimer);
          hoverPriorityTimer = null;
        }
        hoverPriorityItemId = null;
      }
      if (hoverPrioritySentId === oldItemId) {
        hoverPrioritySentId = null;
      }
    }
  });
  if (toCancel.length > 0) {
    try {
      ext.runtime.sendMessage({
        type: 'CANCEL_ITEMS',
        pageId: currentPageId,
        itemIds: toCancel
      }).catch(() => {});
    } catch (_) {}
  }
}

function releaseElementTracking(el, { preserveVisualEffects = false, supersededIds = null } = {}) {
  if (!el || !(el instanceof Element)) return;

  clearStreamingTextElement(el);

  const itemId = elementToItemId.get(el);
  if (itemId) {
    const tracked = elementMap.get(itemId);
    if (tracked instanceof Set) {
      tracked.delete(el);
      if (tracked.size === 0) {
        elementMap.delete(itemId);
        if (supersededIds) supersededIds.add(itemId);
      }
    } else if (tracked === el) {
      elementMap.delete(itemId);
      if (supersededIds) supersededIds.add(itemId);
    }
    elementToItemId.delete(el);
  }

  if (el.tagName?.toLowerCase() === 'img') {
    unindexImageElement(el);
    pendingUnloadedImages.delete(el);
    if (preserveVisualEffects) {
      provisionalAiElements.add(el);
    } else {
      provisionalAiElements.delete(el);
      if (el.classList.contains('ai-detected')) {
        aiDetectedImageCount = Math.max(0, aiDetectedImageCount - 1);
        VE.clearImageStyles(el);
        updateHoverHandlerAttachment();
      }
      if (currentHoverEl === el) currentHoverEl = null;
    }
    if (el.dataset) {
      delete el.dataset.aiLoadListenerAttached;
      delete el.dataset.aiLoadListenerSrc;
    }
    unobserveImage(el);
    processedImages.delete(el);
  } else {
    processedTextElements.delete(el);
    elementClassifiedMeta.delete(el);
  }
}

function cleanupRemovedSubtree(node, supersededIds = null) {
  if (!node || node.nodeType !== 1) return;

  releaseElementTracking(node, { supersededIds });

  if (!node.firstElementChild) return;
  if (elementMap.size === 0 && streamingTextElements.size === 0 && pendingUnloadedImages.size === 0) return;
  if (typeof node.querySelector !== 'function') return;
  if (!node.querySelector('img') && !node.querySelector(TU.TEXT_SELECTORS)) return;

  try {
    node.querySelectorAll('img').forEach((img) => releaseElementTracking(img, { supersededIds }));
    node.querySelectorAll(TU.TEXT_SELECTORS).forEach((el) => releaseElementTracking(el, { supersededIds }));
  } catch (_) {}
}

function pruneItemResults() {
  if (itemResults.size <= MAX_ITEM_RESULTS) return;

  for (const itemId of itemResults.keys()) {
    if (!elementMap.has(itemId)) {
      itemResults.delete(itemId);
      textItemFullContent.delete(itemId);
      if (itemId.startsWith('http')) seenImageUrls.delete(itemId);
      if (itemResults.size <= MAX_ITEM_RESULTS) return;
    }
  }

  while (itemResults.size > MAX_ITEM_RESULTS) {
    const oldest = itemResults.keys().next().value;
    itemResults.delete(oldest);
    textItemFullContent.delete(oldest);
    if (typeof oldest === 'string' && oldest.startsWith('http')) {
      seenImageUrls.delete(oldest);
    }
  }
}

function cleanupStaleEntries() {
  for (const [itemId, entry] of elementMap) {
    if (entry instanceof Set) {
      for (const el of entry) {
        if (!el?.isConnected) entry.delete(el);
      }
      if (entry.size === 0) elementMap.delete(itemId);
    } else if (!entry?.isConnected) {
      elementMap.delete(itemId);
    }
  }

  if (currentHoverEl && !currentHoverEl.isConnected) {
    currentHoverEl = null;
  }

  for (const el of Array.from(streamingTextElements.keys())) {
    if (!el || !el.isConnected) {
      clearStreamingTextElement(el);
    }
  }

  pruneItemResults();
}

function sendHoverPriorityMessage(itemId) {
  if (itemId && settings.verboseLogs) {
    console.log(`[AI Detector] Hover priority (P0):`, String(itemId).substring(0, 80));
  }
  try {
    ext.runtime.sendMessage({
      type: 'HOVER_ITEM',
      pageId: currentPageId,
      itemId: itemId || null
    }).catch(() => {});
  } catch (_) {}
}

function clearHoverPriority() {
  if (hoverPriorityTimer) {
    clearTimeout(hoverPriorityTimer);
    hoverPriorityTimer = null;
  }
  hoverPriorityItemId = null;
  if (hoverPrioritySentId !== null) {
    hoverPrioritySentId = null;
    sendHoverPriorityMessage(null);
  }
}

function updateHoverPriority(el) {
  const rawId = el ? elementToItemId.get(el) : null;
  const id = (rawId && pendingItemIds.has(rawId)) ? rawId : null;
  if (id === hoverPriorityItemId) return;

  hoverPriorityItemId = id;
  if (hoverPriorityTimer) {
    clearTimeout(hoverPriorityTimer);
    hoverPriorityTimer = null;
  }

  if (id) {
    hoverPriorityTimer = setTimeout(() => {
      hoverPriorityTimer = null;
      if (hoverPriorityItemId === id && id !== hoverPrioritySentId && pendingItemIds.has(id)) {
        hoverPrioritySentId = id;
        sendHoverPriorityMessage(id);
      }
    }, HOVER_PRIORITY_DWELL_MS);
  } else if (hoverPrioritySentId !== null) {
    hoverPrioritySentId = null;
    sendHoverPriorityMessage(null);
  }
}

function clearVisualHover() {
  if (!currentHoverEl) return;
  currentHoverEl.classList.remove('fvf-hover-active');
  if (hasResultsForElement(currentHoverEl)) {
    if (currentHoverEl.dataset.aiImageStyle) {
      VE.applyImageInteractionState(currentHoverEl, 'rest', settings);
    } else {
      const blurAmount = parseFloat(currentHoverEl.dataset.aiBlur || settings.blurAmount || 0);
      VE.hideImageAi(currentHoverEl, blurAmount);
    }
  }
  currentHoverEl = null;
}

function hitTestPointer(x, y, target) {
  const needVisual = aiDetectedImageCount > 0 || Boolean(currentHoverEl);
  const needPriority = pendingItemIds.size > 0;
  let visualEl = null;
  let priorityEl = null;

  if ((!needVisual && !needPriority) || typeof x !== 'number' || typeof y !== 'number') {
    return { visualEl: null, priorityEl: null };
  }

  // 1. Check direct target and ancestors (instant, zero hit-test cost)
  if (target instanceof Element) {
    if (needVisual) {
      if (typeof target.closest === 'function') {
        visualEl = target.closest('.ai-detected');
      }
      if (!visualEl && typeof VE.getImageForVisualSurface === 'function') {
        let curVis = target;
        for (let depth = 0; curVis && depth < 3; depth += 1) {
          const mappedImg = VE.getImageForVisualSurface(curVis);
          if (mappedImg && mappedImg.isConnected && mappedImg.classList?.contains('ai-detected')) {
            visualEl = mappedImg;
            break;
          }
          curVis = curVis.parentElement;
        }
      }
    }
    if (needPriority) {
      let cur = target;
      while (cur && cur !== document.body && cur !== document.documentElement) {
        const itemId = elementToItemId.get(cur);
        if (itemId && pendingItemIds.has(itemId)) {
          priorityEl = cur;
          break;
        }
        cur = cur.parentElement;
      }
    }
    if ((!needVisual || visualEl) && (!needPriority || priorityEl)) {
      return { visualEl, priorityEl };
    }
  }

  // 2. Penetrate transparent overlay divs/elements using a single elementsFromPoint(x, y) call
  if (typeof document.elementsFromPoint === 'function') {
    try {
      const elements = document.elementsFromPoint(x, y);
      if (elements && elements.length) {
        for (let i = 0; i < elements.length; i++) {
          const el = elements[i];
          if (!el) continue;
          if (needVisual && !visualEl) {
            if (el.classList && el.classList.contains('ai-detected')) {
              visualEl = el;
            } else if (typeof VE.getImageForVisualSurface === 'function') {
              const mappedImg = VE.getImageForVisualSurface(el);
              if (mappedImg && mappedImg.isConnected && mappedImg.classList?.contains('ai-detected')) {
                visualEl = mappedImg;
              }
            }
            if (!visualEl && typeof el.closest === 'function') {
              const parent = el.closest('.ai-detected');
              if (parent) visualEl = parent;
            }
          }
          if (needPriority && !priorityEl) {
            const itemId = elementToItemId.get(el);
            if (itemId && pendingItemIds.has(itemId)) {
              priorityEl = el;
            }
          }
          if ((!needVisual || visualEl) && (!needPriority || priorityEl)) {
            break;
          }
        }
      }
    } catch (_) {}
  }

  return { visualEl, priorityEl };
}

function handlePointerMoveHover(x, y, target) {
  const { visualEl, priorityEl } = hitTestPointer(x, y, target);

  if (visualEl !== currentHoverEl) {
    clearVisualHover();
    currentHoverEl = visualEl;
    if (currentHoverEl && hasResultsForElement(currentHoverEl)) {
      if (currentHoverEl.dataset && currentHoverEl.dataset.fvfStyledOffscreen === '1') {
        delete currentHoverEl.dataset.fvfStyledOffscreen;
        const hoveredId = elementToItemId.get(currentHoverEl);
        if (hoveredId) {
          applyStylesForItem(hoveredId, { skipDomFallback: true });
        }
      }
      currentHoverEl.classList.add('fvf-hover-active');
      if (currentHoverEl.dataset.aiImageStyle) {
        VE.applyImageInteractionState(currentHoverEl, 'hover', settings);
      } else {
        VE.showImageAi(currentHoverEl);
      }
    }
  }

  updateHoverPriority(priorityEl);
}

function scheduleHoverEvaluation() {
  if (hoverRafPending) return;
  hoverRafPending = true;
  requestAnimationFrame(() => {
    hoverRafPending = false;
    if (!hoverHandlerAttached || !lastPointerState) return;
    const { clientX, clientY, target } = lastPointerState;
    const fromScroll = hoverDirty;
    hoverDirty = false;

    if (!fromScroll && lastHitTestCoords) {
      const dx = clientX - lastHitTestCoords.clientX;
      const dy = clientY - lastHitTestCoords.clientY;
      if ((dx * dx + dy * dy) < 9 && target === lastHitTestCoords.target) {
        return;
      }
    }

    const effectiveTarget = fromScroll ? null : target;
    lastHitTestCoords = { clientX, clientY, target: effectiveTarget };
    handlePointerMoveHover(clientX, clientY, effectiveTarget);
  });
}

function detachGlobalHoverHandler() {
  if (!hoverHandlerAttached) return;
  if (hoverPointerHandler) {
    document.removeEventListener('pointermove', hoverPointerHandler, { capture: true });
  }
  if (hoverScrollHandler) {
    window.removeEventListener('scroll', hoverScrollHandler, { capture: true });
  }
  if (hoverMouseLeaveHandler && document.documentElement) {
    document.documentElement.removeEventListener('mouseleave', hoverMouseLeaveHandler);
  }
  hoverHandlerAttached = false;
  hoverPointerHandler = null;
  hoverScrollHandler = null;
  hoverMouseLeaveHandler = null;
  hoverRafPending = false;
  hoverDirty = false;
  lastPointerState = null;
  lastHitTestCoords = null;
  clearVisualHover();
  clearHoverPriority();
}

function updateHoverHandlerAttachment() {
  const shouldAttach = Boolean(
    settings.enabled &&
    !document.hidden &&
    (aiDetectedImageCount > 0 || pendingItemIds.size > 0)
  );
  if (shouldAttach && !hoverHandlerAttached) {
    attachGlobalHoverHandler();
  } else if (!shouldAttach && hoverHandlerAttached) {
    detachGlobalHoverHandler();
  }
}

function attachGlobalHoverHandler() {
  if (hoverHandlerAttached || document.hidden || !settings.enabled) return;
  hoverHandlerAttached = true;
  hoverPointerHandler = (evt) => {
    lastPointerState = {
      clientX: evt.clientX,
      clientY: evt.clientY,
      target: evt.target instanceof Element ? evt.target : null
    };
    scheduleHoverEvaluation();
  };
  hoverScrollHandler = () => {
    if (!lastPointerState) return;
    hoverDirty = true;
    scheduleHoverEvaluation();
  };
  hoverMouseLeaveHandler = () => {
    lastPointerState = null;
    lastHitTestCoords = null;
    clearVisualHover();
    clearHoverPriority();
  };
  document.addEventListener('pointermove', hoverPointerHandler, { capture: true, passive: true });
  window.addEventListener('scroll', hoverScrollHandler, { capture: true, passive: true });
  if (document.documentElement) {
    document.documentElement.addEventListener('mouseleave', hoverMouseLeaveHandler);
  }
}

// ============================================================================
// Single-Item Real-Time Streaming Dispatch
// ============================================================================

function getCaptureQuality() {
  return typeof settings.imageCaptureQuality === 'number'
    ? Math.max(0.2, Math.min(1.0, settings.imageCaptureQuality))
    : 1.0;
}

// Extract image as compact base64 from DOM; returns null if tainted by cross-origin CORS
function imageToBase64(imgElement) {
  try {
    const srcForDims = imgElement.currentSrc || imgElement.src || imgElement.getAttribute('src') || '';
    const dims = getEffectiveImageDimensions(imgElement, srcForDims);
    let w = dims.width || imgElement.width || 0;
    let h = dims.height || imgElement.height || 0;
    if (w < 48 || h < 48) return null;

    const MAX_DIM = 768;
    if (w > MAX_DIM || h > MAX_DIM) {
      if (w >= h) {
        h = Math.round((h * MAX_DIM) / w);
        w = MAX_DIM;
      } else {
        w = Math.round((w * MAX_DIM) / h);
        h = MAX_DIM;
      }
    }

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, w);
    canvas.height = Math.max(1, h);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(imgElement, 0, 0, w, h);

    const quality = getCaptureQuality();
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    canvas.width = 0;
    canvas.height = 0;
    return dataUrl;
  } catch (_) {
    // Tainted cross-origin canvas: background.js will capture & downscale via extension `<all_urls>` privileges
    return null;
  }
}

function resolveReplacementLibraryId(matched) {
  if (!Array.isArray(matched)) return '';
  for (const m of matched) {
    const imgStyles = m?.cfg?.styles?.image;
    const mode = imgStyles?.replaceMode || 'off';
    const libId = typeof imgStyles?.replaceLibraryId === 'string' ? imgStyles.replaceLibraryId.trim() : '';
    if (mode !== 'off' && libId) return libId;
  }
  return '';
}

function getActiveReplacementLibraryIds() {
  const libs = new Set();
  const imgEnsembles = getEnsemblesByModality().image || [];
  for (const ens of imgEnsembles) {
    const imgStyles = ens?.styles?.image;
    const mode = imgStyles?.replaceMode || 'off';
    const libId = typeof imgStyles?.replaceLibraryId === 'string' ? imgStyles.replaceLibraryId.trim() : '';
    if (mode !== 'off' && libId) {
      libs.add(libId);
    }
  }
  return libs;
}

function setCachedReplacementDataUrl(cacheKey, dataUrl) {
  if (!cacheKey || !dataUrl) return;
  if (replacementImageCache.has(cacheKey)) {
    replacementImageCache.delete(cacheKey);
  }
  replacementImageCache.set(cacheKey, dataUrl);
  while (replacementImageCache.size > MAX_TAB_REPLACEMENT_CACHE) {
    const oldestKey = replacementImageCache.keys().next().value;
    if (oldestKey) {
      replacementImageCache.delete(oldestKey);
    } else {
      break;
    }
  }
}

function pruneReplacementCacheForActiveLibraries() {
  const activeLibs = getActiveReplacementLibraryIds();
  for (const key of Array.from(replacementImageCache.keys())) {
    const sepIdx = key.indexOf('|');
    const libId = sepIdx >= 0 ? key.slice(0, sepIdx) : '';
    if (!activeLibs.has(libId)) {
      replacementImageCache.delete(key);
    }
  }
}

function cancelPendingReplacementRequests() {
  replacementRequestGen += 1;
  replacementRequestQueue = [];
  replacementQueuedMap.clear();
  replacementImageInFlight.clear();
  for (const timer of replacementPushTimers.values()) {
    clearTimeout(timer);
  }
  replacementPushTimers.clear();
}

function scheduleReplacementPump() {
  if (replacementPumpScheduled || replacementRequestQueue.length === 0) return;
  replacementPumpScheduled = true;
  setTimeout(() => {
    replacementPumpScheduled = false;
    pumpReplacementRequestQueue();
  }, 0);
}

function pumpReplacementRequestQueue() {
  while (activeReplacementFetchCount < MAX_CONCURRENT_REPLACEMENT_FETCHES && replacementRequestQueue.length > 0) {
    // Prefer viewport items over offscreen items so visible images swap first.
    let pickIdx = replacementRequestQueue.findIndex((req) => req.inViewport);
    if (pickIdx < 0) pickIdx = 0;
    const req = replacementRequestQueue.splice(pickIdx, 1)[0];
    if (!req) continue;
    replacementQueuedMap.delete(req.cacheKey);

    if (req.gen !== replacementRequestGen || !settings.enabled) {
      continue;
    }
    if (replacementImageCache.has(req.cacheKey)) {
      if (typeof req.onLoaded === 'function') {
        req.onLoaded(replacementImageCache.get(req.cacheKey));
      }
      continue;
    }
    if (replacementImageInFlight.has(req.cacheKey)) {
      continue;
    }

    replacementImageInFlight.add(req.cacheKey);
    activeReplacementFetchCount += 1;
    const reqGen = req.gen;
    const reqPageId = currentPageId;

    ext.runtime.sendMessage({
      type: 'GET_REPLACEMENT_IMAGE',
      libraryId: req.libId,
      aspectRatio: req.aspectRatio,
      seed: req.itemId,
      pageSessionId: reqPageId
    }).then((res) => {
      replacementImageInFlight.delete(req.cacheKey);
      if (res && res.ok && res.dataUrl && reqGen === replacementRequestGen && reqPageId === currentPageId) {
        setCachedReplacementDataUrl(req.cacheKey, res.dataUrl);
        if (typeof req.onLoaded === 'function') req.onLoaded(res.dataUrl);
      }
    }).catch(() => {
      replacementImageInFlight.delete(req.cacheKey);
    }).finally(() => {
      activeReplacementFetchCount = Math.max(0, activeReplacementFetchCount - 1);
      scheduleReplacementPump();
    });
  }
}

function boostReplacementQueueItem(itemId) {
  if (!itemId || !replacementRequestQueue.length) return;
  let changed = false;
  for (let i = 0; i < replacementRequestQueue.length; i++) {
    const req = replacementRequestQueue[i];
    if (req && req.itemId === itemId && !req.inViewport) {
      req.inViewport = true;
      changed = true;
    }
  }
  if (changed) scheduleReplacementPump();
}

function clearReplacementPushTimer(cacheKey) {
  const timer = replacementPushTimers.get(cacheKey);
  if (timer) {
    clearTimeout(timer);
    replacementPushTimers.delete(cacheKey);
  }
}

function markReplacementPushIncoming(itemId, libId) {
  if (!itemId || !libId) return;
  const cacheKey = `${libId}|${itemId}`;
  if (replacementImageCache.has(cacheKey) || replacementImageInFlight.has(cacheKey)) return;
  const expectedGen = replacementRequestGen;
  replacementImageInFlight.add(cacheKey);
  const timer = setTimeout(() => {
    replacementPushTimers.delete(cacheKey);
    if (expectedGen !== replacementRequestGen) return;
    if (!replacementImageCache.has(cacheKey) && replacementImageInFlight.has(cacheKey)) {
      replacementImageInFlight.delete(cacheKey);
      applyStylesForItem(itemId);
    }
  }, 2500);
  replacementPushTimers.set(cacheKey, timer);
}

function wasReplacementOverwrittenByPage(el) {
  if (!el || !el.dataset || el.dataset.fvfShowingReplacement !== '1') return false;
  const activeRepUrl = typeof VE.getReplacementUrl === 'function' ? VE.getReplacementUrl(el) : '';
  const attrSrc = (el.getAttribute && el.getAttribute('src')) || el.src || '';
  const curSrc = attrSrc || el.currentSrc || '';
  if (el.dataset.fvfSwappingSrc === '1' && (!activeRepUrl || attrSrc === activeRepUrl)) {
    return false;
  }
  if (el.hasAttribute && el.hasAttribute('srcset')) return true;
  if (!curSrc) return false;
  if (activeRepUrl) return attrSrc !== activeRepUrl;
  return !curSrc.startsWith('data:image/');
}

function reassertReplacementIfOverwritten(el) {
  if (!el || !el.isConnected || !el.dataset || el.dataset.fvfOriginalSrc === undefined) return false;
  if (!wasReplacementOverwrittenByPage(el)) return false;

  const activeRepUrl = typeof VE.getReplacementUrl === 'function' ? VE.getReplacementUrl(el) : '';
  const curSrc = (el.getAttribute && el.getAttribute('src')) || el.currentSrc || el.src || '';
  if (
    curSrc &&
    !curSrc.startsWith('data:image/') &&
    (!activeRepUrl || curSrc !== activeRepUrl)
  ) {
    el.dataset.fvfOriginalSrc = curSrc;
  }
  if (el.hasAttribute && el.hasAttribute('srcset')) {
    el.dataset.fvfOriginalSrcset = el.getAttribute('srcset') || '';
  }
  el.dataset.fvfShowingReplacement = '0';

  const trackedId = elementToItemId.get(el) || '';
  if (trackedId && itemResults.has(trackedId)) {
    applyStylesForItem(trackedId);
  } else if (el.dataset.aiImageStyle) {
    VE.applyImageInteractionState(
      el,
      el.classList.contains('fvf-hover-active') ? 'hover' : 'rest',
      settings
    );
  }
  return true;
}

function requestReplacementImageAsync(itemId, libId, elements, onLoaded) {
  if (!itemId || !libId) return '';
  const cacheKey = `${libId}|${itemId}`;
  if (replacementImageCache.has(cacheKey)) {
    const hit = replacementImageCache.get(cacheKey) || '';
    if (hit) setCachedReplacementDataUrl(cacheKey, hit);
    return hit;
  }
  if (replacementImageInFlight.has(cacheKey)) return '';

  const connectedEls = Array.isArray(elements) ? elements.filter((el) => el && el.isConnected) : [];
  if (!connectedEls.length) return '';
  const inViewport = connectedEls.some((el) => isElementInViewport(el));

  const existingQueued = replacementQueuedMap.get(cacheKey);
  if (existingQueued) {
    if (inViewport) existingQueued.inViewport = true;
    existingQueued.onLoaded = onLoaded;
    return '';
  }

  let aspectRatio = 1.0;
  const refEl = connectedEls[0];
  if (refEl) {
    const rect = refEl.getBoundingClientRect ? refEl.getBoundingClientRect() : null;
    const w = (rect && rect.width > 0 ? rect.width : 0) || refEl.naturalWidth || 0;
    const h = (rect && rect.height > 0 ? rect.height : 0) || refEl.naturalHeight || 0;
    if (w > 0 && h > 0) aspectRatio = w / h;
  }

  const req = {
    cacheKey,
    itemId,
    libId,
    aspectRatio,
    inViewport,
    onLoaded,
    gen: replacementRequestGen
  };
  replacementQueuedMap.set(cacheKey, req);
  replacementRequestQueue.push(req);
  if (activeReplacementFetchCount < MAX_CONCURRENT_REPLACEMENT_FETCHES) {
    scheduleReplacementPump();
  }
  return '';
}

function applyPendingDefaultFlags(itemId, modality) {
  if (isBellowsCollectorActive() || !settings.enabled || !itemId) return;
  const enabledList = getEnsemblesByModality()[modality] || [];
  const defaultFlagged = enabledList.filter((cfg) => cfg && cfg.flagByDefault === true);
  if (!defaultFlagged.length) return;

  const existingEntry = itemResults.get(itemId);
  const existingMap = existingEntry && existingEntry.ensembles ? existingEntry.ensembles : {};
  if (existingEntry && defaultFlagged.every((cfg) => Boolean(existingMap[cfg.id]))) {
    return;
  }

  const elements = getElementsForItem(itemId).filter(
    (el) => el && el.isConnected && !(typeof el.closest === 'function' && el.closest('#fvf-community-report-backdrop'))
  );
  if (!elements.length) return;

  const matched = defaultFlagged
    .filter((cfg) => !existingMap[cfg.id])
    .map((cfg) => ({
      cfg,
      score: 1.0,
      displayLabel: getEnsembleDisplayLabel(cfg) || 'Blocked',
      classifiers: {}
    }));
  if (!matched.length) return;

  if (modality === 'image') {
    const repLibId = resolveReplacementLibraryId(matched);
    const cachedRepUrl = repLibId
      ? requestReplacementImageAsync(itemId, repLibId, elements, () => {
          if (pendingItemIds.has(itemId) && !itemResults.has(itemId)) {
            applyPendingDefaultFlags(itemId, 'image');
          } else if (itemResults.has(itemId)) {
            applyStylesForItem(itemId);
          }
        })
      : '';
    elements.forEach((element) => {
      if (provisionalAiElements.has(element)) return;
      const wasDetected = element.classList.contains('ai-detected');
      if (element.dataset) element.dataset.fvfPendingDefault = '1';
      VE.applyImageMatchedStyles(element, matched, settings, { replacementDataUrl: cachedRepUrl });
      if (!wasDetected && element.classList.contains('ai-detected')) {
        aiDetectedImageCount += 1;
        updateHoverHandlerAttachment();
      }
    });
  } else if (modality === 'text') {
    elements.forEach((element) => {
      if (element.dataset) element.dataset.fvfPendingDefault = '1';
      VE.applyTextMatchedStyles(element, matched, settings, {
        onMouseLeave: () => applyStylesForItem(itemId)
      });
    });
  }
}

function clearPendingDefaultFlagsIfUnclassified(itemId, modality) {
  if (!itemId || itemResults.has(itemId)) return;
  getElementsForItem(itemId).forEach((el) => {
    if (!el || !el.isConnected || !el.dataset || el.dataset.fvfPendingDefault !== '1') return;
    delete el.dataset.fvfPendingDefault;
    if (modality === 'image') {
      if (el.classList.contains('ai-detected')) {
        aiDetectedImageCount = Math.max(0, aiDetectedImageCount - 1);
      }
      VE.clearImageStyles(el);
      updateHoverHandlerAttachment();
    } else if (modality === 'text') {
      VE.clearTextStyles(el);
    }
  });
}

function parseHexColorRgb(colorStr) {
  if (typeof colorStr !== 'string') return { r: 255, g: 0, b: 100 };
  const s = colorStr.trim();
  const rgbMatch = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgbMatch) {
    return {
      r: Math.max(0, Math.min(255, parseInt(rgbMatch[1], 10))),
      g: Math.max(0, Math.min(255, parseInt(rgbMatch[2], 10))),
      b: Math.max(0, Math.min(255, parseInt(rgbMatch[3], 10)))
    };
  }
  const hex = s.replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(hex)) {
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16)
    };
  }
  if (/^[0-9a-fA-F]{3}$/.test(hex)) {
    return {
      r: parseInt(hex[0] + hex[0], 16),
      g: parseInt(hex[1] + hex[1], 16),
      b: parseInt(hex[2] + hex[2], 16)
    };
  }
  return { r: 255, g: 0, b: 100 };
}

function rgbToHueRotateDeg(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  if (d < 0.04) return { hueDeg: 0, hasChroma: false };
  let h = 0;
  if (max === rn) h = ((gn - bn) / d) % 6;
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  let deg = Math.round(h * 60);
  if (deg < 0) deg += 360;
  // sepia() baseline rests around ~38 deg yellow-brown
  return { hueDeg: deg - 38, hasChroma: true };
}

function resolveSafeFlashColor(cfg, modality) {
  if (!cfg || !cfg.styles) return '#ff0064';
  if (modality === 'image' || modality === 'video') {
    return cfg.styles.image?.borderColor || cfg.styles.video?.borderColor || '#ff0064';
  }
  if (modality === 'text') {
    return (
      cfg.styles.text?.strikethroughColor ||
      cfg.styles.text?.underlineColor ||
      cfg.styles.text?.highlightColor ||
      '#ff0064'
    );
  }
  return '#ff0064';
}

function triggerSafeFlash(element, modality, flashColor = '#ff0064') {
  if (!element || !element.classList) return;
  const flashClass = modality === 'image' ? 'fvf-safe-flash' : 'fvf-safe-flash-text';
  if (modality === 'image') {
    element.style.removeProperty('animation');
    element.style.removeProperty('box-shadow');
    element.style.removeProperty('filter');
    element.style.removeProperty('outline');
    element.style.removeProperty('outline-offset');
  }
  const { r, g, b } = parseHexColorRgb(flashColor);
  const { hueDeg, hasChroma } = rgbToHueRotateDeg(r, g, b);
  if (element.style && element.style.setProperty) {
    element.style.setProperty('--fvf-flash-border', `rgba(${r}, ${g}, ${b}, 0.55)`);
    element.style.setProperty('--fvf-flash-glow', `rgba(${r}, ${g}, ${b}, 0.36)`);
    element.style.setProperty('--fvf-flash-bg', `rgba(${r}, ${g}, ${b}, 0.24)`);
    element.style.setProperty('--fvf-flash-sepia', hasChroma ? '0.32' : '0');
    element.style.setProperty('--fvf-flash-sat', hasChroma ? '1.45' : '1');
    element.style.setProperty('--fvf-flash-hue', `${hueDeg}deg`);
  }
  element.classList.remove(flashClass);
  void element.offsetWidth;
  element.classList.add(flashClass);
  setTimeout(() => {
    if (element.isConnected) {
      element.classList.remove(flashClass);
      if (element.style && element.style.removeProperty) {
        element.style.removeProperty('--fvf-flash-border');
        element.style.removeProperty('--fvf-flash-glow');
        element.style.removeProperty('--fvf-flash-bg');
        element.style.removeProperty('--fvf-flash-sepia');
        element.style.removeProperty('--fvf-flash-sat');
        element.style.removeProperty('--fvf-flash-hue');
      }
    }
  }, 700);
}

function dispatchSingleImageItem(imgObj, modelConfig) {
  if (!imgObj || !imgObj.element) return;
  const itemId = imgObj.src || ('img-unknown-' + Math.random());
  trackElement(itemId, imgObj.element);
  pendingItemIds.add(itemId);
  applyPendingDefaultFlags(itemId, 'image');
  updateHoverHandlerAttachment();

  const inViewport = Boolean(imgObj.inViewport ?? isElementInViewport(imgObj.element));

  // If offscreen, keep observing so IntersectionObserver can boost its priority to P1 if user scrolls to it!
  if (!inViewport) {
    observeImage(imgObj.element);
  }

  const localBase64 = imgObj.skipCanvasCapture ? null : imageToBase64(imgObj.element);
  const upgradedSrc = imgObj.investigatorSrc || null;
  const quality = getCaptureQuality();

  let aspectRatio = null;
  const imgRect = imgObj.element.getBoundingClientRect ? imgObj.element.getBoundingClientRect() : null;
  const rw = (imgRect && imgRect.width > 0 ? imgRect.width : 0) || imgObj.width || imgObj.element.naturalWidth || 0;
  const rh = (imgRect && imgRect.height > 0 ? imgRect.height : 0) || imgObj.height || imgObj.element.naturalHeight || 0;
  if (rw > 0 && rh > 0) {
    aspectRatio = Math.round((rw / rh) * 10000) / 10000;
  }

  if (settings.verboseLogs) {
    const modeLabel = upgradedSrc
      ? 'investigator-hi-res'
      : (localBase64 ? 'canvas-b64' : 'bg-cors-fetch');
    console.log(
      `[AI Detector] Streaming image (${inViewport ? 'P1 viewport' : 'P2 offscreen'}, ${modeLabel}):`,
      itemId.substring(0, 80)
    );
  }

  const messagePayload = {
    type: 'CLASSIFY_SINGLE_ITEM',
    pageId: currentPageId,
    itemId,
    modality: 'image',
    inViewport,
    data: upgradedSrc ? null : localBase64,
    src: upgradedSrc || imgObj.src,
    captureQuality: quality,
    width: imgObj.width || null,
    height: imgObj.height || null,
    aspectRatio,
    model: modelConfig
  };
  if (upgradedSrc) {
    messagePayload.isInvestigatorUpgrade = true;
    messagePayload.fallbackSrc = imgObj.src;
    if (localBase64) {
      messagePayload.fallbackData = localBase64;
    }
  }

  ext.runtime.sendMessage(messagePayload).then((resp) => {
    if (resp && resp.ok && resp.transparentBg && imgObj.element && imgObj.element.dataset) {
      imgObj.element.dataset.fvfTransparentBg = '1';
      if (itemResults.has(itemId) && imgObj.element.classList?.contains('ai-detected')) {
        applyStylesForItem(itemId);
      }
    }
    if (resp && resp.ok === false && resp.error !== 'paused_by_power_policy') {
      if (resp.error === 'cancelled_superseded') {
        pendingItemIds.delete(itemId);
        return;
      }
      pendingItemIds.delete(itemId);
      clearPendingDefaultFlagsIfUnclassified(itemId, 'image');
      if (elementToItemId.get(imgObj.element) === itemId) {
        seenImageUrls.delete(imgObj.src);
        processedImages.delete(imgObj.element);
        if (imgObj.element && imgObj.element.dataset) {
          delete imgObj.element.dataset.aiLoadListenerAttached;
          delete imgObj.element.dataset.aiLoadListenerSrc;
        }
      }
    }
  }).catch((err) => {
    pendingItemIds.delete(itemId);
    clearPendingDefaultFlagsIfUnclassified(itemId, 'image');
    if (elementToItemId.get(imgObj.element) === itemId) {
      seenImageUrls.delete(imgObj.src);
      processedImages.delete(imgObj.element);
    }
    if (settings.verboseLogs) {
      console.warn('[AI Detector] Failed to send single image item:', err);
    }
  });
}

function dispatchSingleTextItem(section, modelConfig) {
  if (!section || !section.text) return;
  const itemId = section.text.substring(0, 500);
  textItemFullContent.set(itemId, section.text);
  const elements = Array.isArray(section.elements) && section.elements.length
    ? section.elements
    : [section.element];
  elements.forEach((el) => {
    if (el) trackElement(itemId, el);
  });
  pendingItemIds.add(itemId);
  applyPendingDefaultFlags(itemId, 'text');
  updateHoverHandlerAttachment();

  const inViewport = elements.some((el) => isElementInViewport(el));

  ext.runtime.sendMessage({
    type: 'CLASSIFY_SINGLE_ITEM',
    pageId: currentPageId,
    itemId,
    modality: 'text',
    inViewport,
    data: section.text,
    text: section.text,
    length: section.text.length,
    context: section.selector || section.tag,
    model: modelConfig
  }).catch((err) => {
    pendingItemIds.delete(itemId);
    clearPendingDefaultFlagsIfUnclassified(itemId, 'text');
    if (settings.verboseLogs) {
      console.warn('[AI Detector] Failed to send single text item:', err);
    }
  });
}

function scheduleClassification(images) {
  /**
   * Streams discovered images individually to Native Host,
   * sending in-viewport (P1) images first, yielding to the browser event loop
   * so main thread rendering is never blocked.
   */
  if (isBellowsCollectorActive() || !settings.enabled || !images || !images.length) return;
  if (!hasActiveModality('image')) return;
  const modelConfig = buildModelConfig();

  // Annotate viewport status and sort so in-viewport items are dispatched first
  images.forEach((img) => {
    img.inViewport = isElementInViewport(img.element);
  });
  const sorted = images.slice().sort((a, b) => (b.inViewport ? 1 : 0) - (a.inViewport ? 1 : 0));

  const dispatchBatch = (items, index = 0) => {
    const BATCH_SIZE = 4;
    const end = Math.min(items.length, index + BATCH_SIZE);
    for (let i = index; i < end; i++) {
      dispatchSingleImageItem(items[i], modelConfig);
    }
    if (end < items.length) {
      setTimeout(() => dispatchBatch(items, end), 16);
    }
  };

  dispatchBatch(sorted);
}

function scheduleTextClassification(textSections) {
  /**
   * Immediately streams discovered text sections individually to the Native Host.
   */
  if (isBellowsCollectorActive() || !settings.enabled || !textSections || !textSections.length) return;
  if (!hasActiveModality('text')) return;
  const modelConfig = buildModelConfig();

  textSections.forEach((section) => {
    dispatchSingleTextItem(section, modelConfig);
  });
}

function isTextElementBlocked(el) {
  return !el || processedTextElements.has(el) || streamingTextElements.has(el) || activeMutationBatchBlocks.has(el) || isEditableTextElement(el);
}

function hasTrackedTextResult(preview) {
  return Boolean(preview && (itemResults.has(preview) || pendingItemIds.has(preview)));
}

function extractSectionsFromScope(scope, outList = []) {
  if (!scope || typeof TU.extractCohesiveTextSections !== 'function') return outList;
  const candidates = TU.extractCohesiveTextSections(
    scope,
    getMinTextLength(),
    isTextElementBlocked,
    null,
    hasTrackedTextResult
  );
  candidates.forEach((sec) => {
    const accepted = acceptCohesiveTextSection(sec);
    if (accepted) outList.push(accepted);
  });
  return outList;
}

function buildSectionForCompletedElement(el) {
  if (!el || !el.isConnected || isTextElementBlocked(el)) return null;
  if (TU.hasNestedTextCandidate(el)) return null;

  const minLen = getMinTextLength();
  const tag = el.tagName ? el.tagName.toLowerCase() : '';
  if (tag === 'p' && !TU.isIsolatedFeedElement(el)) {
    // Walk back to the start of any contiguous completed <p> run (capped at 4 paragraphs)
    let runStart = el;
    let backSteps = 0;
    while (backSteps < 3 && runStart.previousElementSibling) {
      const prev = runStart.previousElementSibling;
      if (!prev.tagName || prev.tagName.toLowerCase() !== 'p') break;
      if (isTextElementBlocked(prev) || TU.hasNestedTextCandidate(prev) || TU.isIsolatedFeedElement(prev)) break;
      if (!TU.normalizeElementText(prev)) break;
      runStart = prev;
      backSteps++;
    }

    const group = [];
    const parts = [];
    let accLen = 0;
    let cur = runStart;
    while (cur && group.length < 4 && accLen < 1800) {
      if (!cur.tagName || cur.tagName.toLowerCase() !== 'p') break;
      if (isTextElementBlocked(cur) || TU.hasNestedTextCandidate(cur) || TU.isIsolatedFeedElement(cur)) break;
      const curText = TU.normalizeElementText(cur);
      if (!curText) break;
      if (cur !== runStart && hasTrackedTextResult(curText.substring(0, 500))) break;
      if (accLen + (parts.length ? 2 : 0) + curText.length > 1800 && accLen >= minLen && cur !== el && group.includes(el)) {
        break;
      }
      group.push(cur);
      parts.push(curText);
      accLen += (parts.length > 1 ? 2 : 0) + curText.length;
      if (cur === runStart && hasTrackedTextResult(curText.substring(0, 500))) break;
      cur = cur.nextElementSibling;
    }

    const joined = parts.join('\n\n');
    if (!joined || joined.length < minLen) return null;
    return TU.buildTextSection(group[0], 0, joined, group);
  }

  const text = TU.normalizeElementText(el);
  if (!text || text.length < minLen) return null;
  return TU.buildTextSection(el, 0, text, [el]);
}

function flushStreamingTextElement(el) {
  if (!streamingTextElements.has(el)) return;
  clearStreamingTextElement(el);
  if (!el || !el.isConnected || processedTextElements.has(el) || isEditableTextElement(el)) return;
  if (isBellowsCollectorActive() || !settings.enabled || scanPaused || !hasActiveModality('text')) return;

  const sec = buildSectionForCompletedElement(el);
  const accepted = sec ? acceptCohesiveTextSection(sec) : null;
  if (accepted) {
    scheduleTextClassification([accepted]);
  }
}

function flushPrecedingStreamingSiblings(node, activeInBatchSet) {
  if (!node || streamingTextElements.size === 0) return;

  const toFlush = [];
  for (const streamEl of streamingTextElements.keys()) {
    if (!streamEl || streamEl === node) continue;
    if (activeInBatchSet && activeInBatchSet.has(streamEl)) continue;
    if (!streamEl.isConnected) {
      toFlush.push(streamEl);
      continue;
    }
    if (typeof node.contains === 'function' && (node.contains(streamEl) || streamEl.contains(node))) {
      continue;
    }
    if (typeof streamEl.compareDocumentPosition === 'function') {
      const pos = streamEl.compareDocumentPosition(node);
      if ((pos & Node.DOCUMENT_POSITION_FOLLOWING) !== 0) {
        toFlush.push(streamEl);
      }
    }
  }

  toFlush.forEach((streamEl) => flushStreamingTextElement(streamEl));
}

function scheduleStreamingTextSettle(el) {
  if (!el || !el.isConnected || processedTextElements.has(el) || isEditableTextElement(el)) return;
  if (TU.hasNestedTextCandidate(el)) return;

  const existing = streamingTextElements.get(el);
  if (existing && existing.timerId) {
    clearTimeout(existing.timerId);
  }
  const timerId = setTimeout(() => {
    flushStreamingTextElement(el);
  }, TEXT_STREAM_SETTLE_MS);
  streamingTextElements.set(el, { timerId, lastMutatedAt: Date.now() });
}

function checkAlreadyProcessedTextMutation(block) {
  if (!block || !block.isConnected || !processedTextElements.has(block)) return;
  if (isEditableTextElement(block) || TU.hasNestedTextCandidate(block)) return;

  const newText = TU.normalizeElementText(block);
  const prevMeta = elementClassifiedMeta.get(block);
  if (prevMeta) {
    const newPreview = newText.substring(0, 200);
    const samePreview = newPreview === prevMeta.preview;
    const lenDelta = Math.abs(newText.length - prevMeta.length);
    if (samePreview && lenDelta < TEXT_GROWTH_RECLASSIFY_DELTA) {
      return;
    }
  }

  releaseElementTracking(block);
  VE.clearTextStyles(block);
  if (newText.length > 0) {
    scheduleStreamingTextSettle(block);
  }
}

function handleImageSrcMutation(el, newImages, supersededIds) {
  if (!el || !el.tagName || el.tagName.toLowerCase() !== 'img') return;
  if (el.classList && el.classList.contains('fvf-crossfade-ghost')) return;
  if (el.dataset && el.dataset.fvfSwappingSrc === '1' && !wasReplacementOverwrittenByPage(el)) return;

  if (el.dataset && el.dataset.fvfOriginalSrc !== undefined) {
    const prevOrigSrc = el.dataset.fvfOriginalSrc;
    const oldItemId = elementToItemId.get(el);
    const preserve = hasActiveAiVisuals(el, oldItemId);
    const wasOverwritten = reassertReplacementIfOverwritten(el);
    const upgradedSrc = el.dataset.fvfOriginalSrc || '';
    if (wasOverwritten && upgradedSrc && prevOrigSrc && !isSameResponsiveImageAsset(prevOrigSrc, upgradedSrc, el)) {
      releaseElementTracking(el, { preserveVisualEffects: preserve, supersededIds });
      processedImages.add(el);
      unobserveImage(el);
      trackElement(upgradedSrc, el);
      if (itemResults.has(upgradedSrc)) {
        seenImageUrls.add(upgradedSrc);
        applyStylesForItem(upgradedSrc);
      } else if (!pendingItemIds.has(upgradedSrc)) {
        seenImageUrls.add(upgradedSrc);
        newImages.push({
          src: upgradedSrc,
          investigatorSrc: null,
          alt: el.alt || '',
          width: el.naturalWidth || null,
          height: el.naturalHeight || null,
          element: el,
          lazy: false,
          inViewport: isElementInViewport(el),
          skipCanvasCapture: true
        });
      }
    }
    return;
  }

  const newSrc = el.currentSrc || el.src || el.getAttribute('src') || '';
  const oldItemId = elementToItemId.get(el);
  if (processedImages.has(el)) {
    if (
      (oldItemId && isSameResponsiveImageAsset(oldItemId, newSrc, el)) ||
      (!oldItemId && newSrc && seenImageUrls.has(newSrc))
    ) {
      if (oldItemId && newSrc && oldItemId !== newSrc) {
        trackElement(newSrc, el, true);
        trackElement(oldItemId, el);
        if (itemResults.has(oldItemId) && !itemResults.has(newSrc)) {
          itemResults.set(newSrc, itemResults.get(oldItemId));
          applyStylesForItem(oldItemId);
        }
      }
      return;
    }
  }

  const preserve = Boolean(newSrc) && hasActiveAiVisuals(el, oldItemId);
  releaseElementTracking(el, { preserveVisualEffects: preserve, supersededIds });
  if (!newSrc && provisionalAiElements.has(el)) {
    clearProvisionalAiEffects(el);
  }
  const img = processImageElement(el, false, supersededIds);
  if (img) {
    newImages.push(img);
    if (settings.verboseLogs) {
      console.log(`[AI Detector] Image src changed, re-processing:`, (newSrc || '').substring(0, 80));
    }
  }
}

function processMutationBatch(mutations) {
  if (!settingsLoaded) return;
  if (scanPaused && !document.hidden) scanPaused = false;
  if (isBellowsCollectorActive() || !settings.enabled || scanPaused) return;

  const hasImages = hasActiveModality('image');
  const hasText = hasActiveModality('text');
  if (!hasImages && !hasText) return;

  const newImages = [];
  const newText = [];
  const inPlaceMutatedBlocks = new Set();
  const newlyAddedNodes = [];
  const supersededIds = new Set();

  mutations.forEach((mutation) => {
    if (mutation.target && typeof mutation.target.closest === 'function' && mutation.target.closest('#fvf-community-report-backdrop')) {
      return;
    }

    mutation.removedNodes.forEach((node) => cleanupRemovedSubtree(node, supersededIds));

    if (hasImages && mutation.type === 'attributes' && (mutation.attributeName === 'src' || mutation.attributeName === 'srcset')) {
      handleImageSrcMutation(mutation.target, newImages, supersededIds);
      return;
    }

    if (hasText && mutation.type === 'characterData') {
      const block = findEnclosingTextBlock(mutation.target);
      if (block) inPlaceMutatedBlocks.add(block);
      return;
    }

    mutation.addedNodes.forEach((node) => {
      if (node.nodeType === 1 && (node.id === 'fvf-community-report-backdrop' || (typeof node.closest === 'function' && node.closest('#fvf-community-report-backdrop')))) {
        return;
      }

      if (node.nodeType === 3) {
        if (hasText) {
          const block = findEnclosingTextBlock(node);
          if (block) inPlaceMutatedBlocks.add(block);
        }
        return;
      }

      if (node.nodeType !== 1) return;

      if (hasImages && node.tagName && node.tagName.toLowerCase() === 'img') {
        const img = processImageElement(node);
        if (img) newImages.push(img);
        return;
      }

      if (!node.querySelectorAll) return;

      try {
        if (hasImages && node.querySelector('img')) {
          node.querySelectorAll('img').forEach((el) => {
            const img = processImageElement(el);
            if (img) newImages.push(img);
          });
        }

        if (hasText) {
          const isSelfText = Boolean(node.tagName && TU.isTextTagName(node.tagName.toLowerCase()));
          const hasDescendantText = Boolean(node.querySelector(TU.TEXT_SELECTORS));
          if (!isSelfText && !hasDescendantText) {
            const enclosingBlock = findEnclosingTextBlock(node);
            if (enclosingBlock) {
              inPlaceMutatedBlocks.add(enclosingBlock);
            }
          } else {
            newlyAddedNodes.push({ node, isSelfText });
          }
        }
      } catch (_) {}
    });
  });

  activeMutationBatchBlocks = new Set(inPlaceMutatedBlocks);
  newlyAddedNodes.forEach(({ node, isSelfText }) => {
    if (isSelfText && node && !node.nextElementSibling && !TU.hasNestedTextCandidate(node)) {
      activeMutationBatchBlocks.add(node);
    }
  });

  try {
    inPlaceMutatedBlocks.forEach((block) => {
      flushPrecedingStreamingSiblings(block, activeMutationBatchBlocks);
      if (processedTextElements.has(block)) {
        checkAlreadyProcessedTextMutation(block);
      } else {
        scheduleStreamingTextSettle(block);
      }
    });

    newlyAddedNodes.forEach(({ node, isSelfText }) => {
      if (!node || !node.isConnected) return;
      flushPrecedingStreamingSiblings(node, activeMutationBatchBlocks);

      if (isSelfText && !node.nextElementSibling && !TU.hasNestedTextCandidate(node)) {
        if (isEditableTextElement(node) || processedTextElements.has(node)) return;
        const text = TU.normalizeElementText(node);
        const preview = text.substring(0, 500);
        if (text && (itemResults.has(preview) || pendingItemIds.has(preview))) {
          const sec = TU.buildTextSection(node, 0, text, [node]);
          activeMutationBatchBlocks.delete(node);
          acceptCohesiveTextSection(sec);
        } else {
          scheduleStreamingTextSettle(node);
        }
        return;
      }

      if (isSelfText) {
        activeMutationBatchBlocks.delete(node);
        const sec = buildSectionForCompletedElement(node);
        const accepted = sec ? acceptCohesiveTextSection(sec) : null;
        if (accepted) {
          newText.push(accepted);
        }
        return;
      }

      extractSectionsFromScope(node, newText);
    });
  } finally {
    activeMutationBatchBlocks.clear();
  }

  flushSupersededItemIds(supersededIds);

  if (newImages.length > 0) {
    if (settings.verboseLogs) {
      console.log(`[AI Detector] MutationObserver detected ${newImages.length} new images`);
    }
    scheduleClassification(newImages);
  }
  if (newText.length > 0) {
    scheduleTextClassification(newText);
  }
}

function scheduleMutationFlush() {
  if (mutationFlushTimer) return;
  mutationFlushTimer = setTimeout(() => {
    mutationFlushTimer = null;
    if (!pendingMutations.length) return;
    const batch = pendingMutations;
    pendingMutations = [];
    processMutationBatch(batch);
  }, MUTATION_FLUSH_MS);
}

function initMutationObserver() {
  if (mutationObserver) return;

  mutationObserver = new MutationObserver((mutations) => {
    pendingMutations.push(...mutations);
    scheduleMutationFlush();
  });

  mutationObserver.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['src', 'srcset'],
    characterData: true
  });
}

// Detect lazy-loaded images entering viewport AND boost already-queued offscreen images to P1
function initIntersectionObserver() {
  if (intersectionObserver) return;

  intersectionObserver = new IntersectionObserver((entries) => {
    if (isBellowsCollectorActive() || !settingsLoaded) return;
    const newImages = [];
    const boostItemIds = [];

    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      const el = entry.target;
      if (el.tagName && el.tagName.toLowerCase() === 'img') {
        // Case 1: Image was already queued/classified offscreen (P2) and just scrolled into view -> boost or re-apply visuals!
        if (processedImages.has(el)) {
          const trackedId = elementToItemId.get(el) || el.src;
          if (!reassertReplacementIfOverwritten(el) && trackedId) {
            if (!itemResults.has(trackedId)) {
              boostItemIds.push(trackedId);
            } else {
              boostReplacementQueueItem(trackedId);
              if (
                el.dataset?.fvfStyledOffscreen === '1' ||
                (hasResultsForElement(el) && !el.classList.contains('ai-detected'))
              ) {
                if (el.dataset) delete el.dataset.fvfStyledOffscreen;
                requestAnimationFrame(() => {
                  if (el.isConnected) {
                    applyStylesForItem(trackedId, { skipDomFallback: true });
                  }
                });
              }
            }
          }
          unobserveImage(el);
          return;
        }

        // Case 2: Lazy-loaded image now has dimensions in viewport -> process & dispatch as P1
        if (el.naturalWidth > 0 && el.naturalHeight > 0) {
          const img = processImageElement(el);
          if (img) {
            img.inViewport = true;
            newImages.push(img);
            if (settings.verboseLogs) {
              console.log(`[AI Detector] IntersectionObserver: Lazy image entered viewport:`, el.src.substring(0, 80));
            }
          }
        } else {
          const img = processImageElement(el, true);
          if (img) {
            img.inViewport = true;
            newImages.push(img);
          }
        }
      }
    });

    if (boostItemIds.length > 0) {
      ext.runtime.sendMessage({
        type: 'BOOST_ITEMS',
        pageId: currentPageId,
        itemIds: boostItemIds
      }).catch(() => {});
    }

    if (newImages.length > 0) {
      scheduleClassification(newImages);
    }
  }, {
    rootMargin: '200px'
  });
}

function getMinTextLength() {
  const value = Number(settings.minTextLength);
  return Number.isFinite(value) && value >= 0 ? value : 250;
}

function getEligibleTextForElement(el) {
  if (!el || !(el instanceof Element)) return null;
  if (TU.hasNestedTextCandidate(el)) return null;

  const text = TU.normalizeElementText(el);
  if (!text || text.length < getMinTextLength()) return null;
  return text;
}

function getMinImageDimension() {
  const value = Number(settings.minImageDimension);
  return Number.isFinite(value) && value >= 0 ? value : 80;
}

function parseExplicitCssPixels(raw) {
  if (!raw || typeof raw !== 'string') return 0;
  const trimmed = raw.trim();
  if (!trimmed.endsWith('px')) return 0;
  const num = parseFloat(trimmed);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

function getRenderedImageDimensions(el) {
  const rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
  let width = rect && rect.width > 0 ? rect.width : (el.clientWidth || 0);
  let height = rect && rect.height > 0 ? rect.height : (el.clientHeight || 0);

  if (width <= 0 && el.getAttribute) {
    const attrW = parseFloat(el.getAttribute('width'));
    if (Number.isFinite(attrW) && attrW > 0) width = attrW;
  }
  if (height <= 0 && el.getAttribute) {
    const attrH = parseFloat(el.getAttribute('height'));
    if (Number.isFinite(attrH) && attrH > 0) height = attrH;
  }

  if ((width <= 0 || height <= 0) && typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    try {
      const style = window.getComputedStyle(el);
      if (style) {
        if (width <= 0) {
          width = parseExplicitCssPixels(style.width) || parseExplicitCssPixels(style.maxWidth);
        }
        if (height <= 0) {
          height = parseExplicitCssPixels(style.height) || parseExplicitCssPixels(style.maxHeight);
        }
      }
    } catch (_) {}
  }

  return { width, height };
}

function isYoutubeVideoThumbnailElement(el) {
  if (!el || typeof el.closest !== 'function') return false;
  if (el.closest('#avatar, #avatar-link, #author-thumbnail, yt-avatar-shape, .yt-spec-avatar-shape')) {
    return false;
  }
  return Boolean(
    el.closest(
      'ytd-thumbnail, yt-thumbnail-view-model, ytd-compact-video-renderer, yt-lockup-view-model, ytd-rich-item-renderer, ytd-video-renderer, ytd-grid-video-renderer, ytd-reel-item-renderer, ytd-playlist-panel-video-renderer'
    )
  );
}

function isPhysicallySmallImage(el, nw, nh) {
  if (!settings.ignoreSmallImages) return false;
  const minDim = getMinImageDimension();
  if (minDim <= 0) return false;
  const shortSideFloor = Math.min(54, Math.round(minDim * 0.6));

  // Rectangular/widescreen thumbnails (e.g. 16:9 YouTube sidebar 168x94) are valid if longer side >= minDim and shorter side >= floor
  if (Math.max(nw, nh) < minDim || Math.min(nw, nh) < shortSideFloor) {
    return true;
  }

  // Known YouTube video thumbnail containers (excluding channel avatars)
  if (isYoutubeVideoThumbnailElement(el) && nw >= 100 && nh >= 54) {
    return false;
  }

  const rendered = getRenderedImageDimensions(el);
  if (rendered.width > 0 && rendered.height > 0) {
    if (Math.max(rendered.width, rendered.height) < minDim) {
      return true;
    }
    if (Math.min(rendered.width, rendered.height) < shortSideFloor) {
      return true;
    }
  }

  return false;
}

function processTextElement(el) {
  if (isBellowsCollectorActive()) return null;
  if (!el || !(el instanceof Element)) return null;
  if (processedTextElements.has(el)) return null;

  const text = getEligibleTextForElement(el);
  if (!text) return null;

  if (seenTextContent.has(text)) return null;
  seenTextContent.add(text);
  processedTextElements.add(el);

  const textPreview = text.substring(0, 500);
  if (itemResults.has(textPreview)) {
    trackElement(textPreview, el);
    applyStylesForItem(textPreview);
    return null;
  }

  return TU.buildTextSection(el, seenTextContent.size, text);
}

const INVESTIGATOR_MAX_SIDE_THRESHOLD = 640;
const INVESTIGATOR_HIGHRES_ATTRS = [
  'data-large-file',
  'data-orig-file',
  'data-full-src',
  'data-zoom-src',
  'data-hi-res-src',
  'data-original',
  'data-src'
];

function parseSrcset(raw, baseUri) {
  const results = [];
  if (!raw || typeof raw !== 'string') return results;
  const len = raw.length;
  let i = 0;

  while (i < len) {
    while (i < len && (raw[i] === ',' || /\s/.test(raw[i]))) i++;
    if (i >= len) break;

    const urlStart = i;
    while (i < len && !/\s/.test(raw[i])) i++;
    let urlToken = raw.slice(urlStart, i);
    let width = null;
    let density = null;

    if (urlToken.endsWith(',')) {
      urlToken = urlToken.replace(/,+$/, '');
      density = 1;
    } else {
      while (i < len && /\s/.test(raw[i])) i++;
      const descStart = i;
      while (i < len && raw[i] !== ',') i++;
      const descStr = raw.slice(descStart, i).trim();
      if (i < len && raw[i] === ',') i++;

      if (!descStr) {
        density = 1;
      } else {
        const firstToken = descStr.split(/\s+/)[0];
        const match = firstToken.match(/^(\d+(?:\.\d+)?)(w|x)$/i);
        if (!match) continue;
        const val = parseFloat(match[1]);
        if (!Number.isFinite(val) || val <= 0) continue;
        if (match[2].toLowerCase() === 'w') {
          width = Math.round(val);
        } else {
          density = val;
        }
      }
    }

    if (!urlToken) continue;
    try {
      const resolved = new URL(urlToken, baseUri);
      if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') continue;
      results.push({ url: resolved.href, width, density });
    } catch (_) {}
  }

  return results;
}

function collectSrcsetCandidates(el, baseUri) {
  const srcsetStrings = [];
  if (el && typeof el.getAttribute === 'function') {
    ['srcset', 'data-srcset', 'data-lazy-srcset'].forEach((attr) => {
      const v = el.getAttribute(attr);
      if (v) srcsetStrings.push(v);
    });
  }

  const parent = el && el.parentElement;
  if (parent && parent.tagName && parent.tagName.toLowerCase() === 'picture' && parent.children) {
    for (let i = 0; i < parent.children.length; i++) {
      const child = parent.children[i];
      if (!child || !child.tagName || child.tagName.toLowerCase() !== 'source') continue;
      const mimeType = typeof child.getAttribute === 'function'
        ? (child.getAttribute('type') || '').toLowerCase()
        : '';
      if (mimeType === 'image/svg+xml') continue;
      if (typeof child.getAttribute === 'function') {
        ['srcset', 'data-srcset', 'data-lazy-srcset'].forEach((attr) => {
          const v = child.getAttribute(attr);
          if (v) srcsetStrings.push(v);
        });
      }
    }
  }

  if (srcsetStrings.length === 0) return [];
  const parsedByUrl = new Map();
  srcsetStrings.forEach((raw) => {
    parseSrcset(raw, baseUri).forEach((cand) => {
      if (!parsedByUrl.has(cand.url)) {
        parsedByUrl.set(cand.url, cand);
      }
    });
  });
  return Array.from(parsedByUrl.values());
}

function getEffectiveImageDimensions(el, baseSrc) {
  const nw = (el && el.naturalWidth) || 0;
  const nh = (el && el.naturalHeight) || 0;
  if (!el || nw <= 0 || nh <= 0) {
    return { width: nw, height: nh, density: 1 };
  }

  const baseUri = (typeof document !== 'undefined' && document.baseURI) ||
    (typeof window !== 'undefined' && window.location && window.location.href) ||
    baseSrc || '';
  const candidates = collectSrcsetCandidates(el, baseUri);
  if (candidates.length > 0 && baseSrc) {
    const match = candidates.find((c) => c.url === baseSrc && c.density && c.density > 1);
    if (match) {
      return {
        width: Math.round(nw * match.density),
        height: Math.round(nh * match.density),
        density: match.density
      };
    }
  }
  return { width: nw, height: nh, density: 1 };
}

function getRegistrableDomain(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  if (!host) return '';
  const parts = host.split('.');
  if (parts.length <= 2) return host;
  const twoPart = parts.slice(-2).join('.');
  if (twoPart === 'co.uk' || twoPart === 'com.au' || twoPart === 'org.uk' || twoPart === 'ac.uk') {
    return parts.slice(-3).join('.');
  }
  return twoPart;
}

function upgradeSameCdnUrl(urlStr, el = null) {
  try {
    const u = new URL(urlStr);
    const host = u.hostname.toLowerCase();

    // Pinterest small thumbnails -> 736x medium-high tier
    if (host === 'i.pinimg.com') {
      if (/\/(?:170x|236x|474x|564x)\//.test(u.pathname)) {
        u.pathname = u.pathname.replace(/\/(?:170x|236x|474x|564x)\//, '/736x/');
        return u.href;
      }
      return null;
    }

    // X / Twitter media thumbnails -> large
    if (host === 'pbs.twimg.com' && u.pathname.startsWith('/media/')) {
      const nameParam = u.searchParams.get('name');
      if (nameParam && /^(?:thumb|tiny|small|120x120|240x240|360x360)$/i.test(nameParam)) {
        u.searchParams.set('name', 'large');
        return u.href;
      }
      if (/:(?:small|thumb)$/i.test(u.pathname)) {
        u.pathname = u.pathname.replace(/:(?:small|thumb)$/i, ':large');
        return u.href;
      }
      return null;
    }

    // Wikimedia Commons thumbnails -> valid standard bucket step (960px or 500px; 800px returns HTTP 400)
    if ((host === 'upload.wikimedia.org' || host === 'thumb.wikimedia.org') && u.pathname.includes('/thumb/')) {
      const m = u.pathname.match(/\/(\d+)px-([^/]+)$/);
      if (m) {
        const currentPx = parseInt(m[1], 10);
        const origWidthAttr = el && typeof el.getAttribute === 'function'
          ? parseInt(el.getAttribute('data-file-width') || '', 10)
          : NaN;
        const maxOrigPx = Number.isFinite(origWidthAttr) && origWidthAttr > 0 ? origWidthAttr : Infinity;
        const validSteps = [500, 960];
        const targetStep = validSteps.find((s) => s > currentPx && s <= maxOrigPx && (s >= INVESTIGATOR_MAX_SIDE_THRESHOLD || maxOrigPx < 960))
          || (960 > currentPx && maxOrigPx >= 960 ? 960 : (500 > currentPx && maxOrigPx >= 500 ? 500 : null));
        if (targetStep && targetStep > currentPx) {
          u.pathname = u.pathname.replace(/\/(\d+)px-([^/]+)$/, `/${targetStep}px-` + m[2]);
          return u.href;
        }
      }
      return null;
    }

    // WordPress Photon CDN
    if (host === 'i0.wp.com' || host === 'i1.wp.com' || host === 'i2.wp.com') {
      const wParam = u.searchParams.get('w');
      if (wParam && /^\d+$/.test(wParam) && parseInt(wParam, 10) < INVESTIGATOR_MAX_SIDE_THRESHOLD) {
        u.searchParams.set('w', '768');
        return u.href;
      }
      return null;
    }

    // Shopify CDN
    if (host === 'cdn.shopify.com' || u.pathname.includes('/cdn/shop/')) {
      const widthParam = u.searchParams.get('width');
      if (widthParam && /^\d+$/.test(widthParam) && parseInt(widthParam, 10) < INVESTIGATOR_MAX_SIDE_THRESHOLD) {
        u.searchParams.set('width', '800');
        return u.href;
      }
      const m = u.pathname.match(/_(\d{2,3})x(\.(?:jpe?g|png|webp))$/i);
      if (m && parseInt(m[1], 10) < INVESTIGATOR_MAX_SIDE_THRESHOLD) {
        u.pathname = u.pathname.replace(/_(\d{2,3})x(\.(?:jpe?g|png|webp))$/i, '_800x' + m[2]);
        return u.href;
      }
      return null;
    }
  } catch (_) {}
  return null;
}

function resolveInvestigatorImageUrl(el, baseSrc, nw, nh) {
  if (!el || !baseSrc) return null;
  const baseUri = (typeof document !== 'undefined' && document.baseURI) ||
    (typeof window !== 'undefined' && window.location && window.location.href) ||
    baseSrc;

  const dims = getEffectiveImageDimensions(el, baseSrc);
  const trueWidth = dims.width || nw || 0;

  // 1. Gather srcset candidates from <img> and parent <picture><source>
  const candidates = collectSrcsetCandidates(el, baseUri);
  if (candidates.length > 0) {
    // nw is already CSS 1x width when a density-based srcset candidate is active
    const base1xWidth = nw || 240;

    const better = candidates
      .map((c) => ({
        url: c.url,
        estWidth: c.width || Math.round((c.density || 1) * base1xWidth)
      }))
      .filter((c) => c.url !== baseSrc && c.estWidth > trueWidth);

    if (better.length > 0) {
      const geThreshold = better.filter((c) => c.estWidth >= INVESTIGATOR_MAX_SIDE_THRESHOLD);
      if (geThreshold.length > 0) {
        geThreshold.sort((a, b) => a.estWidth - b.estWidth);
        return geThreshold[0].url;
      }
      better.sort((a, b) => b.estWidth - a.estWidth);
      return better[0].url;
    }
  }

  // 2. High-res data-* attributes on the <img> element
  if (typeof el.getAttribute === 'function') {
    for (let i = 0; i < INVESTIGATOR_HIGHRES_ATTRS.length; i++) {
      const val = el.getAttribute(INVESTIGATOR_HIGHRES_ATTRS[i]);
      if (!val || !val.trim()) continue;
      try {
        const resolved = new URL(val.trim(), baseUri);
        if ((resolved.protocol === 'http:' || resolved.protocol === 'https:') && resolved.href !== baseSrc) {
          return resolved.href;
        }
      } catch (_) {}
    }
  }

  // 3. Same-domain direct-image wrapping <a href> (excluding HTML file description pages such as MediaWiki /wiki/File:...)
  const anchor = typeof el.closest === 'function' ? el.closest('a[href]') : null;
  const isMediaWikiFileLink = anchor && (
    (anchor.classList && (anchor.classList.contains('mw-file-description') || anchor.classList.contains('image')))
  );
  if (anchor && !isMediaWikiFileLink && typeof anchor.getAttribute === 'function') {
    const hrefAttr = anchor.getAttribute('href');
    if (hrefAttr) {
      try {
        const anchorUrl = new URL(hrefAttr, baseUri);
        const looksLikeHtmlFilePage = /\/wiki\/[^/]*:/i.test(anchorUrl.pathname) || /\/w\/index\.php$/i.test(anchorUrl.pathname);
        if (
          !looksLikeHtmlFilePage &&
          (anchorUrl.protocol === 'http:' || anchorUrl.protocol === 'https:') &&
          anchorUrl.href !== baseSrc &&
          /\.(?:jpe?g|png|webp)(?:$|[?#])/i.test(anchorUrl.pathname)
        ) {
          const anchorDomain = getRegistrableDomain(anchorUrl.hostname);
          const pageDomain = getRegistrableDomain(typeof window !== 'undefined' && window.location && window.location.hostname);
          let srcDomain = '';
          if (baseSrc.startsWith('http://') || baseSrc.startsWith('https://')) {
            try { srcDomain = getRegistrableDomain(new URL(baseSrc).hostname); } catch (_) {}
          }
          if (anchorDomain && (anchorDomain === pageDomain || (srcDomain && anchorDomain === srcDomain))) {
            return anchorUrl.href;
          }
        }
      } catch (_) {}
    }
  }

  // 4. Safe same-CDN URL upgrade
  if (baseSrc.startsWith('http://') || baseSrc.startsWith('https://')) {
    const cdnUpgraded = upgradeSameCdnUrl(baseSrc, el);
    if (cdnUpgraded && cdnUpgraded !== baseSrc) {
      return cdnUpgraded;
    }
  }

  return null;
}

function schedulePendingUnloadedImageCheck(el, onImageReady) {
  if (!el || !onImageReady) return;
  pendingUnloadedImages.set(el, { onImageReady, attempts: 0 });
  if (pendingUnloadedImagesTimer) return;
  pendingUnloadedImagesTimer = setInterval(() => {
    if (pendingUnloadedImages.size === 0 || !settings.enabled || isBellowsCollectorActive()) {
      if (pendingUnloadedImages.size === 0) {
        clearInterval(pendingUnloadedImagesTimer);
        pendingUnloadedImagesTimer = null;
      }
      return;
    }
    for (const [imgEl, entry] of pendingUnloadedImages.entries()) {
      if (!imgEl || !imgEl.isConnected) {
        pendingUnloadedImages.delete(imgEl);
        continue;
      }
      if ((imgEl.naturalWidth || 0) > 0 && (imgEl.naturalHeight || 0) > 0) {
        pendingUnloadedImages.delete(imgEl);
        entry.onImageReady();
        continue;
      }
      entry.attempts += 1;
      if (entry.attempts >= 12) {
        pendingUnloadedImages.delete(imgEl);
      }
    }
    if (pendingUnloadedImages.size === 0) {
      clearInterval(pendingUnloadedImagesTimer);
      pendingUnloadedImagesTimer = null;
    }
  }, 250);
}

function processImageElement(el, isLazy = false, supersededIds = null) {
  if (!settingsLoaded) return null;
  if (isBellowsCollectorActive()) return null;
  if (!el || el.tagName.toLowerCase() !== 'img') return null;
  if (el.classList && el.classList.contains('fvf-crossfade-ghost')) return null;
  if (typeof el.closest === 'function' && el.closest('#fvf-community-report-backdrop')) return null;

  // Guard: never treat our own replacement data URL or an in-flight replacement swap as a new image to classify,
  // but re-assert our replacement if the page's lazy-loader overwrote `src` or `srcset` while offscreen.
  if (el.dataset && (el.dataset.fvfOriginalSrc !== undefined || el.dataset.fvfSwappingSrc === '1')) {
    if (!el.classList.contains('fvf-hover-active')) {
      reassertReplacementIfOverwritten(el);
    }
    return null;
  }

  const src = el.currentSrc || el.src || el.getAttribute('src') || '';
  const prevTrackedId = elementToItemId.get(el);
  if (isHoverPreviewOverlayImage(el, src)) {
    return null;
  }
  if (processedImages.has(el)) {
    if (src && prevTrackedId && !isSameResponsiveImageAsset(prevTrackedId, src, el)) {
      const preserve = hasActiveAiVisuals(el, prevTrackedId);
      releaseElementTracking(el, { preserveVisualEffects: preserve, supersededIds });
    } else {
      if (prevTrackedId && itemResults.has(prevTrackedId)) {
        if (!el.classList.contains('ai-detected')) {
          applyStylesForItem(prevTrackedId);
        } else if (!el.classList.contains('fvf-hover-active') && el.dataset?.fvfShowingReplacement !== '1') {
          let wantsReplace = false;
          try {
            const parsed = el.dataset?.aiImageStyle ? JSON.parse(el.dataset.aiImageStyle) : null;
            wantsReplace = Boolean(parsed && parsed.replaceMode && parsed.replaceMode !== 'off');
          } catch (_) {}
          if (wantsReplace) {
            applyStylesForItem(prevTrackedId);
          }
        }
      }
      return null;
    }
  }

  if (!src) {
    observeImage(el);
    return null;
  }

  const nw = el.naturalWidth || 0;
  const nh = el.naturalHeight || 0;
  if (nw === 0 || nh === 0) {
    if (el.dataset.aiLoadListenerSrc !== src) {
      el.dataset.aiLoadListenerSrc = src;
      el.dataset.aiLoadListenerAttached = 'true';

      const onImageReady = () => {
        pendingUnloadedImages.delete(el);
        if (!el.isConnected) return;
        if (el.dataset && (el.dataset.fvfOriginalSrc !== undefined || el.dataset.fvfSwappingSrc === '1')) return;
        const curNw = el.naturalWidth || 0;
        const curNh = el.naturalHeight || 0;
        if (curNw === 0 || curNh === 0) return;
        processedImages.delete(el);
        unobserveImage(el);
        const img = processImageElement(el);
        if (img) scheduleClassification([img]);
      };

      el.addEventListener('load', onImageReady, { once: true });
      el.addEventListener('error', () => {
        pendingUnloadedImages.delete(el);
        unobserveImage(el);
      }, { once: true });

      if (typeof el.decode === 'function') {
        el.decode().then(onImageReady).catch(() => {});
      }

      // Single shared lazy/virtualized poller instead of 4 timers per unloaded image
      requestAnimationFrame(() => {
        if (el.naturalWidth > 0 && el.naturalHeight > 0) {
          onImageReady();
        } else {
          schedulePendingUnloadedImageCheck(el, onImageReady);
        }
      });
    }
    observeImage(el);
    return null;
  }

  // If element has natural dimensions >= minDim but its DOM box is still 0x0 or mid-transition (<24px), retry shortly
  const renderedNow = getRenderedImageDimensions(el);
  if (
    nw >= getMinImageDimension() &&
    nh >= 54 &&
    ((renderedNow.width > 0 && renderedNow.width < 24) || (renderedNow.height > 0 && renderedNow.height < 24)) &&
    !el.dataset.aiLayoutRetryScheduled
  ) {
    el.dataset.aiLayoutRetryScheduled = 'true';
    setTimeout(() => {
      if (el.dataset) delete el.dataset.aiLayoutRetryScheduled;
      if (!el.isConnected || processedImages.has(el)) return;
      const img = processImageElement(el);
      if (img) scheduleClassification([img]);
    }, 300);
    return null;
  }

  // Filter out physically small images (profile avatars, UI/navigation icons, tiny sprites)
  if (isPhysicallySmallImage(el, nw, nh)) {
    if (provisionalAiElements.has(el)) clearProvisionalAiEffects(el);
    return null;
  }

  if (settings.altTextOnly) {
    const alt = el.alt || el.getAttribute('alt') || '';
    const host = (typeof window !== 'undefined' && window.location && window.location.hostname)
      ? window.location.hostname.toLowerCase()
      : '';
    const hasSrcset = Boolean(
      (el.getAttribute && (el.getAttribute('srcset') || el.getAttribute('data-srcset'))) ||
      (el.parentElement && el.parentElement.tagName && el.parentElement.tagName.toLowerCase() === 'picture')
    );
    const inContentContainer = Boolean(
      typeof el.closest === 'function' &&
      el.closest('article, figure, picture, main, [data-testid*="card"], [data-testid*="media"], [data-testid*="image"], [class*="promo"], [class*="media"], [class*="card"]')
    );
    const isExemptAltTextRule =
      hasSrcset ||
      inContentContainer ||
      host.includes('youtube.com') ||
      host.includes('bbc.co.uk') ||
      host.includes('bbc.com') ||
      (el.classList && el.classList.contains('yt-core-image')) ||
      isYoutubeVideoThumbnailElement(el) ||
      src.includes('ichef.bbci.co.uk/') ||
      src.includes('ytimg.com/') ||
      src.includes('ggpht.com/') ||
      src.includes('googleusercontent.com/') ||
      src.includes('encrypted-tbn') ||
      src.includes('gstatic.com') ||
      src.includes('pbs.twimg.com/') ||
      src.includes('redd.it/') ||
      src.includes('redditmedia.com/') ||
      src.includes('pinimg.com/') ||
      src.includes('imgur.com/') ||
      src.includes('wikimedia.org/');

    if (!isExemptAltTextRule && (!alt || !alt.trim().length)) {
      if (provisionalAiElements.has(el)) clearProvisionalAiEffects(el);
      return null;
    }
  }

  processedImages.add(el);
  unobserveImage(el);
  trackElement(src, el);
  const rawAttrSrc = (el.getAttribute && el.getAttribute('src')) || '';
  if (rawAttrSrc && rawAttrSrc !== src) {
    trackElement(rawAttrSrc, el, true);
  }
  const canonicalKey = extractCanonicalResponsiveImageKey(src);
  if (canonicalKey) {
    trackElement(canonicalKey, el, true);
  }

  if (itemResults.has(src)) {
    trackElement(src, el);
    seenImageUrls.add(src);
    applyStylesForItem(src);
    return null;
  }
  if (canonicalKey && itemResults.has(canonicalKey)) {
    trackElement(src, el);
    seenImageUrls.add(src);
    itemResults.set(src, itemResults.get(canonicalKey));
    applyStylesForItem(src);
    return null;
  }

  if (seenImageUrls.has(src)) {
    // If already pending in Native Host, trackElement(src, el) above has attached this hydrated DOM node
    // so when CLASSIFY_ITEM_RESULT arrives for `src`, it will style `el`.
    // However, if it is NEITHER in itemResults NOR in pendingItemIds, re-queue it!
    if (pendingItemIds.has(src)) {
      return null;
    }
  }

  seenImageUrls.add(src);

  const effDims = getEffectiveImageDimensions(el, src);
  const trueWidth = effDims.width || nw;
  const trueHeight = effDims.height || nh;

  const investigatorSrc = (
    settings.investigator !== false &&
    Math.max(trueWidth, trueHeight) < INVESTIGATOR_MAX_SIDE_THRESHOLD
  ) ? resolveInvestigatorImageUrl(el, src, nw, nh) : null;

  return {
    src,
    investigatorSrc,
    alt: el.alt || '',
    width: trueWidth || el.width || null,
    height: trueHeight || el.height || null,
    element: el,
    lazy: isLazy,
    inViewport: isElementInViewport(el)
  };
}

function scanAllImages() {
  const images = Array.from(document.querySelectorAll('img'));
  const newImages = [];
  const supersededIds = new Set();

  images.forEach((el) => {
    const img = processImageElement(el, false, supersededIds);
    if (img) newImages.push(img);
  });

  flushSupersededItemIds(supersededIds);

  if (settings.verboseLogs && newImages.length > 0) {
    console.log(`[AI Detector] scanAllImages found ${newImages.length} new images (total on page: ${images.length})`);
  }

  return newImages;
}

function getEnsembleDisplayLabel(ensembleCfg) {
  if (!ensembleCfg) return 'AI generated';

  const name = typeof ensembleCfg.name === 'string' ? ensembleCfg.name.trim() : '';
  if (name) return name;

  const ensembles = getEnsembleConfigs();
  const index = ensembles.findIndex((ens) => ens && ens.id === ensembleCfg.id);
  if (index >= 0) {
    return `Category ${index + 1}`;
  }

  return 'AI generated';
}

function recomputeWeightedEnsembleResult(ensembleCfg, result) {
  if (!ensembleCfg || !result || !result.classifiers || typeof result.classifiers !== 'object') {
    return result;
  }

  const classifierIds = Array.isArray(ensembleCfg.classifiers) ? ensembleCfg.classifiers : [];
  if (classifierIds.length <= 1) {
    return result;
  }

  const detailsByClassifier = result.classifiers;
  const weights = Array.isArray(ensembleCfg.weights) ? ensembleCfg.weights : [];
  const scoredClassifiers = [];

  classifierIds.forEach((classifierId, index) => {
    const details = detailsByClassifier[classifierId];
    const score = details && typeof details.score === 'number' ? details.score : Number(details && details.score);
    if (!Number.isFinite(score) || score < 0) return;
    scoredClassifiers.push({
      score,
      weight: ENS.normalizeEnsembleWeight(weights[index]),
      label: details && details.label ? details.label : null
    });
  });

  if (!scoredClassifiers.length) {
    return result;
  }

  const weightSum = scoredClassifiers.reduce((sum, item) => sum + item.weight, 0);
  if (weightSum <= 0) {
    return result;
  }

  const combinedScore = scoredClassifiers.reduce((sum, item) => sum + (item.score * item.weight), 0) / weightSum;
  const displayLabel = getEnsembleDisplayLabel(ensembleCfg)
    || scoredClassifiers.find((item) => item.label && item.label !== 'AI generated')?.label
    || result.display_label
    || result.displayLabel
    || 'AI generated';

  return {
    ...result,
    score: Math.round(combinedScore * 10000) / 10000,
    label: combinedScore >= 0.5 ? 'ai' : 'real',
    display_label: displayLabel,
    displayLabel
  };
}

async function updateClassifierTimings(results) {
  if (!Array.isArray(results) || results.length === 0) return;
  try {
    const storageArea = ext.storage && (ext.storage.sync || ext.storage.local);
    if (!storageArea || !storageArea.get || !storageArea.set) return;

    const res = await storageArea.get(['classifierTimings']);
    const timings = (res && res.classifierTimings) ? res.classifierTimings : {};

    const samples = new Map();
    results.forEach((result) => {
      if (!result) return;
      const duration = typeof result.durationMs === 'number' ? result.durationMs : (result.duration || null);
      if (!Number.isFinite(duration) || duration <= 0) return;

      const clsMap = result.classifiers && typeof result.classifiers === 'object' ? Object.keys(result.classifiers) : [];
      if (clsMap.length === 1) {
        const id = clsMap[0];
        if (!samples.has(id)) samples.set(id, []);
        samples.get(id).push(duration);
      } else if (clsMap.length > 1) {
        const per = duration / clsMap.length;
        clsMap.forEach((id) => {
          if (!samples.has(id)) samples.set(id, []);
          samples.get(id).push(per);
        });
      } else {
        const ensembleId = result.ensembleId || (result.ensemble || null);
        if (ensembleId) {
          const cfg = getEnsembleById(ensembleId);
          if (cfg && Array.isArray(cfg.classifiers) && cfg.classifiers.length === 1) {
            const id = cfg.classifiers[0];
            if (!samples.has(id)) samples.set(id, []);
            samples.get(id).push(duration);
          }
        }
      }
    });

    samples.forEach((vals, classifierId) => {
      if (!vals || !vals.length) return;
      for (const sample of vals) {
        const prev = timings[classifierId] || { avgMs: 0, count: 0, lastMs: 0, updatedAt: 0 };
        if (prev.count > 0 && sample > (prev.avgMs * 5 + 1e-6)) {
          continue;
        }
        if (prev.count === 0 && sample > 10000) {
          continue;
        }
        const newCount = prev.count + 1;
        const newAvg = prev.count === 0 ? sample : ((prev.avgMs * prev.count + sample) / newCount);
        timings[classifierId] = {
          avgMs: Math.round(newAvg),
          count: newCount,
          lastMs: Math.round(sample),
          updatedAt: Date.now()
        };
      }
    });

    await storageArea.set({ classifierTimings: timings });
  } catch (e) {
    if (settings.verboseLogs) console.warn('[AI Detector] Failed to update classifier timings:', e);
  }
}

function queueClassifierTimings(_results) {
  // Per-classifier timings are now measured and persisted centrally in echo_host_V2.py.
}

function applyStylesForItem(itemId, options = {}) {
  if (isBellowsCollectorActive()) return;
  const entry = itemResults.get(itemId);
  if (!entry) return;
  const elements = getElementsForItem(itemId).filter((el) => el && el.isConnected && !(typeof el.closest === 'function' && el.closest('#fvf-community-report-backdrop')));
  if (!elements.length) {
    if (entry.modality === 'image') {
      const indexedSet = imageBySrcIndex.get(itemId);
      let liveImgs = [];
      if (indexedSet && indexedSet.size > 0) {
        for (const img of indexedSet) {
          if (img && img.isConnected && !(typeof img.closest === 'function' && img.closest('#fvf-community-report-backdrop'))) {
            liveImgs.push(img);
          } else {
            indexedSet.delete(img);
          }
        }
        if (indexedSet.size === 0) imageBySrcIndex.delete(itemId);
      }
      if (!liveImgs.length && !options.skipDomFallback) {
        liveImgs = Array.from(document.querySelectorAll('img')).filter((img) => {
          if (typeof img.closest === 'function' && img.closest('#fvf-community-report-backdrop')) return false;
          const cSrc = img.currentSrc || '';
          const sSrc = img.src || (img.getAttribute && img.getAttribute('src')) || '';
          if (cSrc === itemId || sSrc === itemId) return true;
          if (isSameResponsiveImageAsset(itemId, cSrc || sSrc, img)) return true;
          const srcset = (img.getAttribute && (img.getAttribute('srcset') || img.getAttribute('data-srcset'))) || '';
          return Boolean(srcset && srcset.includes(itemId));
        });
      }
      if (liveImgs.length) {
        liveImgs.forEach((img) => {
          trackElement(itemId, img);
          processedImages.add(img);
        });
        elements.push(...liveImgs);
      }
    }
    if (!elements.length) {
      return;
    }
  }

  const modality = entry.modality;
  const matched = [];
  const enabledForModality = getEnsemblesByModality()[modality] || [];
  const resultsMap = entry.ensembles || {};
  let hasProvisionalDefault = false;

  enabledForModality.forEach((cfg) => {
    const data = resultsMap[cfg.id];
    if (data) {
      const threshold = typeof cfg.threshold === 'number' ? cfg.threshold : 0.5;
      if (data.label !== 'uncertain' && data.score >= 0 && data.score >= threshold) {
        let displayLabel = 'AI generated';
        const isSingleClassifier = Array.isArray(cfg.classifiers) && cfg.classifiers.length === 1;
        if (isSingleClassifier) {
          const classifierId = cfg.classifiers[0];
          const classifierDetail = data.classifiers && data.classifiers[classifierId];
          displayLabel = (classifierDetail && classifierDetail.label) || getEnsembleDisplayLabel(cfg) || 'AI generated';
        } else {
          displayLabel = getEnsembleDisplayLabel(cfg) || data.displayLabel || 'AI generated';
        }
        matched.push({
          cfg,
          score: data.score,
          displayLabel,
          classifiers: data.classifiers || {}
        });
      }
    } else if (cfg.flagByDefault === true && pendingItemIds.has(itemId)) {
      hasProvisionalDefault = true;
      matched.push({
        cfg,
        score: 1.0,
        displayLabel: getEnsembleDisplayLabel(cfg) || 'Blocked',
        classifiers: {}
      });
    }
  });

  const allCategoriesDone = enabledForModality.length > 0 && enabledForModality.every((cfg) => Boolean(resultsMap[cfg.id]));
  const flashCategory =
    allCategoriesDone &&
    !matched.length &&
    !safeFlashedItemIds.has(itemId)
      ? enabledForModality.find((cfg) => cfg.safeFlash === true) || null
      : null;
  const wantsSafeFlash = Boolean(flashCategory);
  const flashColor = flashCategory ? resolveSafeFlashColor(flashCategory, modality) : '#ff0064';

  if (wantsSafeFlash) {
    safeFlashedItemIds.add(itemId);
  }

  if (modality === 'image') {
    const repLibId = matched.length ? resolveReplacementLibraryId(matched) : '';
    const cachedRepUrl = repLibId
      ? requestReplacementImageAsync(itemId, repLibId, elements, () => {
          applyStylesForItem(itemId);
        })
      : '';
    elements.forEach((element) => {
      const wasDetected = element.classList.contains('ai-detected');
      if (!matched.length) {
        if (provisionalAiElements.has(element) && !allCategoriesDone) {
          return;
        }
        provisionalAiElements.delete(element);
        if (wasDetected) aiDetectedImageCount = Math.max(0, aiDetectedImageCount - 1);
        if (element.dataset) delete element.dataset.fvfPendingDefault;
        VE.clearImageStyles(element);
        if (wantsSafeFlash) {
          triggerSafeFlash(element, 'image', flashColor);
        }
        updateHoverHandlerAttachment();
        return;
      }
      provisionalAiElements.delete(element);

      if (element.dataset) {
        if (hasProvisionalDefault) {
          element.dataset.fvfPendingDefault = '1';
        } else {
          delete element.dataset.fvfPendingDefault;
        }
      }
      VE.applyImageMatchedStyles(element, matched, settings, { replacementDataUrl: cachedRepUrl });
      if (!wasDetected) aiDetectedImageCount += 1;
      const box = typeof element.getBoundingClientRect === 'function' ? element.getBoundingClientRect() : null;
      const styledOffscreen = !box || box.width <= 0 || box.height <= 0 || !isElementInViewport(element);
      if (element.dataset) {
        if (styledOffscreen) {
          element.dataset.fvfStyledOffscreen = '1';
        } else {
          delete element.dataset.fvfStyledOffscreen;
        }
      }
      if (styledOffscreen) {
        observeImage(element);
      }
      updateHoverHandlerAttachment();
    });
    return;
  }

  if (modality === 'text') {
    elements.forEach((element) => {
      if (!matched.length) {
        if (element.dataset) delete element.dataset.fvfPendingDefault;
        VE.clearTextStyles(element);
        if (wantsSafeFlash) {
          triggerSafeFlash(element, 'text', flashColor);
        }
        return;
      }

      if (element.dataset) {
        if (hasProvisionalDefault) {
          element.dataset.fvfPendingDefault = '1';
        } else {
          delete element.dataset.fvfPendingDefault;
        }
      }
      VE.applyTextMatchedStyles(element, matched, settings, {
        onMouseLeave: () => applyStylesForItem(itemId)
      });
    });
  }
}

function applyResultChunk(response) {
  if (isBellowsCollectorActive() || !response || !Array.isArray(response.results)) return;

  if (settings.verboseLogs && Array.isArray(response.errors) && response.errors.length > 0) {
    response.errors.filter((e) => e.type === 'info').forEach((log) => console.log(log.message));
  }

  response.results.forEach((result) => {
    if (!result || !result.id) return;
    if (result.notes === 'paused_bellows_training') {
      pendingItemIds.delete(result.id);
      seenImageUrls.delete(result.id);
      getElementsForItem(result.id).forEach((el) => {
        processedImages.delete(el);
      });
      return;
    }
    if (result.notes === 'classifier_unavailable') {
      return;
    }
    const entry = itemResults.get(result.id) || { modality: result.modality, ensembles: {} };
    entry.modality = result.modality || entry.modality;
    const ensembleId = result.ensembleId || response.ensembleId || 'default';
    const ensembleCfg = getEnsembleById(ensembleId);
    const finalResult = recomputeWeightedEnsembleResult(ensembleCfg, result);
    entry.ensembles[ensembleId] = {
      score: typeof finalResult.score === 'number' ? finalResult.score : 0.5,
      label: finalResult.label || 'uncertain',
      displayLabel: finalResult.display_label || finalResult.displayLabel || 'AI generated',
      classifiers: finalResult.classifiers || {}
    };
    itemResults.set(result.id, entry);
    const respCanonKey = extractCanonicalResponsiveImageKey(result.id);
    if (respCanonKey) {
      itemResults.set(respCanonKey, entry);
    }
    const enabledForResultMod = getEnsemblesByModality()[entry.modality] || [];
    const allFinishedForMod =
      !enabledForResultMod.length || enabledForResultMod.every((cfg) => Boolean(entry.ensembles[cfg.id]));
    if (allFinishedForMod) {
      pendingItemIds.delete(result.id);
      if (hoverPriorityItemId === result.id) {
        if (hoverPriorityTimer) {
          clearTimeout(hoverPriorityTimer);
          hoverPriorityTimer = null;
        }
        hoverPriorityItemId = null;
      }
      if (hoverPrioritySentId === result.id) {
        hoverPrioritySentId = null;
      }

      // Unobserve once classified, unless flagged while offscreen so visuals re-sync on viewport entry
      getElementsForItem(result.id).forEach((el) => {
        if (!el || !el.dataset || el.dataset.fvfStyledOffscreen !== '1') {
          unobserveImage(el);
        }
      });
    }

    if (response.replacementIncoming && response.replacementLibraryId && entry.modality === 'image') {
      markReplacementPushIncoming(result.id, response.replacementLibraryId);
    }

    const elements = getElementsForItem(result.id);
    if (elements.some((el) => el && el.isConnected) || result.modality === 'image') {
      applyStylesForItem(result.id);
      if (allFinishedForMod && entry.modality === 'image') {
        getElementsForItem(result.id).forEach((el) => {
          if (el && el.dataset && el.dataset.fvfStyledOffscreen === '1') {
            observeImage(el);
          }
        });
      }
    }
  });

  updateHoverHandlerAttachment();

  try {
    queueClassifierTimings(response.results);
  } catch (e) {
    if (settings.verboseLogs) console.warn('[AI Detector] queueClassifierTimings failed to start', e);
  }
}

function markElementsClassified(elems, textPreview) {
  elems.forEach((el) => {
    clearStreamingTextElement(el);
    processedTextElements.add(el);
    const elText = TU.normalizeElementText(el);
    elementClassifiedMeta.set(el, {
      preview: elText.substring(0, 200),
      length: elText.length
    });
    trackElement(textPreview, el);
  });
}

function acceptCohesiveTextSection(sec) {
  if (!sec || !sec.text) return null;
  const elems = Array.isArray(sec.elements) && sec.elements.length ? sec.elements : [sec.element];
  if (elems.some((el) => isTextElementBlocked(el))) {
    return null;
  }

  const textPreview = sec.text.substring(0, 500);
  if (itemResults.has(textPreview)) {
    markElementsClassified(elems, textPreview);
    applyStylesForItem(textPreview);
    return null;
  }

  if (pendingItemIds.has(textPreview)) {
    markElementsClassified(elems, textPreview);
    if (elems.some((el) => isElementInViewport(el))) {
      ext.runtime.sendMessage({
        type: 'BOOST_ITEMS',
        pageId: currentPageId,
        itemIds: [textPreview]
      }).catch(() => {});
    }
    return null;
  }

  seenTextContent.add(sec.text);
  markElementsClassified(elems, textPreview);
  return sec;
}

function extractLongText() {
  if (!settingsLoaded) return [];
  if (!hasActiveModality('text')) return [];
  try {
    if (typeof TU.extractCohesiveTextSections === 'function') {
      return extractSectionsFromScope(document, []);
    }

    const nodes = Array.from(document.querySelectorAll(TU.TEXT_SELECTORS));
    const sections = [];
    nodes.forEach((el) => {
      if (isTextElementBlocked(el)) return;
      const text = getEligibleTextForElement(el);
      if (!text) return;
      const sec = TU.buildTextSection(el, sections.length, text, [el]);
      const accepted = acceptCohesiveTextSection(sec);
      if (accepted) sections.push(accepted);
    });
    return sections;
  } catch (e) {
    console.error('[Extension] Error extracting long text:', e);
    return [];
  }
}

async function loadSettings() {
  try {
    const keys = [
      'enabled',
      'altTextOnly',
      'ignoreSmallImages',
      'investigator',
      'blurAmount',
      'borderMultiplier',
      'borderColor',
      'miniBatchSize',
      'classificationDelay',
      'imageCaptureQuality',
      'textBlurAmount',
      'textStrikethroughEnabled',
      'imageAiThreshold',
      'textAiThreshold',
      'verboseLogs',
      'lazyLoad',
      'cornerDockedBadge',
      'minTextLength',
      'minImageDimension',
      'disableOptionParticles',
      'ensembleConfigsV2'
    ];

    const safeStorageGet = (area, k) => {
      if (!area || typeof area.get !== 'function') return Promise.resolve({});
      return new Promise((resolve) => {
        let settled = false;
        const done = (val) => {
          if (!settled) {
            settled = true;
            resolve(val && typeof val === 'object' ? val : {});
          }
        };
        try {
          const ret = area.get(k, (data) => done(data));
          if (ret && typeof ret.then === 'function') {
            ret.then(done).catch(() => done({}));
          }
        } catch (_) {
          done({});
        }
        setTimeout(() => done({}), 1500);
      });
    };

    const syncArea = ext.storage && ext.storage.sync;
    const localArea = ext.storage && ext.storage.local;
    if (!syncArea && !localArea) {
      console.warn('[Extension] Storage API not available');
      settingsLoaded = true;
      return;
    }

    const [syncRes, localRes] = await Promise.all([
      safeStorageGet(syncArea, keys),
      safeStorageGet(localArea, keys)
    ]);

    let res = { ...syncRes, ...localRes };
    if (!Array.isArray(res.ensembleConfigsV2) || !res.ensembleConfigsV2.length) {
      if (Array.isArray(localRes.ensembleConfigsV2) && localRes.ensembleConfigsV2.length) {
        res.ensembleConfigsV2 = localRes.ensembleConfigsV2;
      } else if (Array.isArray(syncRes.ensembleConfigsV2) && syncRes.ensembleConfigsV2.length) {
        res.ensembleConfigsV2 = syncRes.ensembleConfigsV2;
      }
    }

    if (res && typeof res.enabled === 'boolean') settings.enabled = res.enabled;
    if (res && typeof res.altTextOnly === 'boolean') settings.altTextOnly = res.altTextOnly;
    if (res && typeof res.ignoreSmallImages === 'boolean') settings.ignoreSmallImages = res.ignoreSmallImages;
    if (res && typeof res.investigator === 'boolean') settings.investigator = res.investigator;
    if (res && typeof res.blurAmount === 'number') settings.blurAmount = res.blurAmount;
    if (res && typeof res.borderMultiplier === 'number') settings.borderMultiplier = res.borderMultiplier;
    if (res && typeof res.borderColor === 'string') settings.borderColor = res.borderColor;
    if (res && typeof res.miniBatchSize === 'number') settings.miniBatchSize = res.miniBatchSize;
    if (res && typeof res.classificationDelay === 'number') settings.classificationDelay = res.classificationDelay;
    if (res && typeof res.imageCaptureQuality === 'number') settings.imageCaptureQuality = res.imageCaptureQuality;
    if (res && typeof res.textBlurAmount === 'number') settings.textBlurAmount = res.textBlurAmount;
    if (res && typeof res.textStrikethroughEnabled === 'boolean') settings.textStrikethroughEnabled = res.textStrikethroughEnabled;
    if (res && typeof res.imageAiThreshold === 'number') settings.imageAiThreshold = res.imageAiThreshold;
    if (res && typeof res.textAiThreshold === 'number') settings.textAiThreshold = res.textAiThreshold;
    if (res && typeof res.verboseLogs === 'boolean') settings.verboseLogs = res.verboseLogs;
    if (res && typeof res.lazyLoad === 'boolean') settings.lazyLoad = res.lazyLoad;
    if (res && typeof res.cornerDockedBadge === 'boolean') settings.cornerDockedBadge = res.cornerDockedBadge;
    if (res && typeof res.disableOptionParticles === 'boolean') settings.disableOptionParticles = res.disableOptionParticles;
    if (res && typeof res.minTextLength === 'number' && Number.isFinite(res.minTextLength)) {
      settings.minTextLength = Math.max(0, Math.min(2000, res.minTextLength));
    }
    if (res && typeof res.minImageDimension === 'number' && Number.isFinite(res.minImageDimension)) {
      settings.minImageDimension = Math.max(0, Math.min(512, res.minImageDimension));
    }
    if (res && Array.isArray(res.ensembleConfigsV2)) settings.ensembles = res.ensembleConfigsV2;
    settingsLoaded = true;
    updateEnsembleSignatures();
    updateHoverHandlerAttachment();
  } catch (e) {
    console.warn('[Extension] Error loading settings:', e);
    settingsLoaded = true;
  }
}

// Drop pending items for this page context when the user navigates away or closes the tab
function bindPageLifecycleCleanup() {
  if (window.__aiDetectorPageHideBound) return;
  window.__aiDetectorPageHideBound = true;
  window.addEventListener('pagehide', () => {
    try {
      ext.runtime.sendMessage({
        type: 'DROP_PAGE_CONTEXT',
        pageId: currentPageId
      }).catch(() => {});
    } catch (_) {}
  });
}

let bootstrapStarted = false;

async function _bootstrapNormalScanningIfNotCollector() {
  if (isBellowsCollectorActive()) return;
  if (bootstrapStarted) return;
  bootstrapStarted = true;

  const isCandidateCollector = Boolean(
    typeof window !== 'undefined' &&
    window.location &&
    typeof window.location.hash === 'string' &&
    window.location.hash.includes('fvf_bellows_collector=1')
  );
  if (isCandidateCollector && ext && ext.runtime && ext.runtime.sendMessage) {
    try {
      const resp = await ext.runtime.sendMessage({ type: 'BELLOWS_QUERY_COLLECTOR_TAB' });
      if (resp && resp.active) {
        activateBellowsCollector(resp);
        return;
      }
    } catch (_) {}
  }

  // Start observers immediately so no early DOM mutations are missed while storage loads
  initMutationObserver();
  initIntersectionObserver();

  await loadSettings();
  if (isBellowsCollectorActive()) return;
  await _batchReportSyncSessionFromBackground();
  if (isBatchReportModeActive()) return;

  scanPaused = false;
  startDynamicDetection();
  performInitialExtraction();

  // Schedule staggered follow-up sweeps AFTER settings have loaded so lazy/SPA feeds (e.g. YouTube) are caught reliably
  [250, 750, 1600, 3000, 5000].forEach((delayMs) => {
    setTimeout(() => {
      if (!document.hidden && settings.enabled && !isBellowsCollectorActive()) {
        scanPaused = false;
        performInitialExtraction();
      }
    }, delayMs);
  });
}

function initAutoExtract() {
  bindPageLifecycleCleanup();
  const runBootstrap = () => {
    _bootstrapNormalScanningIfNotCollector();
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', runBootstrap, { once: true });
    window.addEventListener('load', runBootstrap, { once: true });
  } else {
    runBootstrap();
  }
  window.addEventListener('load', () => {
    if (!document.hidden && settings.enabled && !isBellowsCollectorActive()) {
      scanPaused = false;
      performInitialExtraction();
    }
  }, { once: true });
}

let scrollScanThrottleTimer = null;
let scrollScanTrailingTimer = null;
let lastScrollScanAt = 0;

function triggerLightweightDomScan() {
  if (!settingsLoaded) return;
  if (scanPaused && !document.hidden) scanPaused = false;
  if (scanPaused || !settings.enabled || isBellowsCollectorActive()) return;
  const now = Date.now();
  if (now - lastFullDomScanAt < 180) return;
  lastFullDomScanAt = now;
  if (hasActiveModality('image')) {
    const newImages = scanAllImages();
    if (newImages.length > 0) {
      scheduleClassification(newImages);
    }
  }
  if (hasActiveModality('text')) {
    const newText = extractLongText();
    if (newText.length > 0) {
      scheduleTextClassification(newText);
    }
  }
}

function startDynamicDetection() {
  if (isBellowsCollectorActive()) return;
  if (document.documentElement && document.documentElement.dataset.fvfOnboarding === 'true') {
    return;
  }
  if (!settings.enabled) return;
  initMutationObserver();
  initIntersectionObserver();

  if (!document.__aiDetectorVisibilityBound) {
    document.__aiDetectorVisibilityBound = true;
    scanPaused = Boolean(document.hidden);

    const onVisibilityOrFocusChange = () => {
      scanPaused = Boolean(document.hidden);
      if (!scanPaused) {
        _batchReportSyncSessionFromBackground().catch(() => {});
      }
      if (scanPaused && mutationFlushTimer) {
        clearTimeout(mutationFlushTimer);
        mutationFlushTimer = null;
        pendingMutations = [];
      } else if (!scanPaused && settings.enabled && !isBellowsCollectorActive()) {
        triggerLightweightDomScan();
      }
      updateHoverHandlerAttachment();
    };

    const onScrollActivity = () => {
      if (scanPaused || !settings.enabled || isBellowsCollectorActive()) return;
      const now = Date.now();
      if (now - lastScrollScanAt >= 350 && !scrollScanThrottleTimer) {
        scrollScanThrottleTimer = setTimeout(() => {
          scrollScanThrottleTimer = null;
          lastScrollScanAt = Date.now();
          triggerLightweightDomScan();
        }, 80);
      }
      if (scrollScanTrailingTimer) clearTimeout(scrollScanTrailingTimer);
      scrollScanTrailingTimer = setTimeout(() => {
        scrollScanTrailingTimer = null;
        lastScrollScanAt = Date.now();
        triggerLightweightDomScan();
      }, 280);
    };

    const onSpaNavigation = () => {
      if (isBatchReportModeActive()) {
        _batchReportRebindDomElements();
        _batchReportSyncOverlays();
        [250, 800, 1800].forEach((ms) => {
          setTimeout(() => {
            if (isBatchReportModeActive()) {
              _batchReportRebindDomElements();
              _batchReportSyncOverlays();
            }
          }, ms);
        });
        return;
      }
      if (!settings.enabled || isBellowsCollectorActive()) return;
      triggerLightweightDomScan();
      [200, 700, 1600, 3000].forEach((ms) => {
        setTimeout(() => {
          if (!scanPaused && settings.enabled && !isBellowsCollectorActive()) {
            triggerLightweightDomScan();
          }
        }, ms);
      });
    };

    document.addEventListener('visibilitychange', onVisibilityOrFocusChange);
    window.addEventListener('focus', onVisibilityOrFocusChange);
    window.addEventListener('pageshow', onVisibilityOrFocusChange);
    window.addEventListener('scroll', onScrollActivity, { capture: true, passive: true });
    window.addEventListener('popstate', onSpaNavigation);
    window.addEventListener('yt-navigate-finish', onSpaNavigation);
    document.addEventListener('yt-navigate-finish', onSpaNavigation);
    document.addEventListener('yt-page-data-updated', onSpaNavigation);
  }

  if (scanIntervalId) clearInterval(scanIntervalId);
  const runPeriodicSweep = () => {
    if (scanPaused && !document.hidden) scanPaused = false;
    if (scanPaused || !settings.enabled || isBellowsCollectorActive()) return;
    cleanupStaleEntries();
    if (hasActiveModality('image')) {
      const newImages = scanAllImages();
      if (newImages.length > 0) {
        scheduleClassification(newImages);
      }
    }
    if (hasActiveModality('text')) {
      const newText = extractLongText();
      if (newText.length > 0) {
        scheduleTextClassification(newText);
      }
    }
    lastFullDomScanAt = Date.now();
  };
  scanIntervalId = setInterval(() => {
    if (typeof requestIdleCallback === 'function') {
      requestIdleCallback(runPeriodicSweep, { timeout: 1500 });
    } else {
      setTimeout(runPeriodicSweep, 0);
    }
  }, PERIODIC_SCAN_MS);
}

function performInitialExtraction() {
  if (!settingsLoaded) return;
  if (isBellowsCollectorActive() || isBatchReportModeActive()) {
    return;
  }
  if (document.documentElement && document.documentElement.dataset.fvfOnboarding === 'true') {
    return;
  }
  if (!settings.enabled) {
    console.log('[AI Detector] Disabled in options; skipping scan');
    return;
  }
  const hasImages = hasActiveModality('image');
  const hasText = hasActiveModality('text');

  if (!hasImages && !hasText) {
    if (settings.verboseLogs) {
      console.log('[AI Detector] No active image or text classifiers configured; skipping scan');
    }
    return;
  }

  lastFullDomScanAt = Date.now();
  const initialImages = hasImages ? scanAllImages() : [];
  const initialTextSections = hasText ? extractLongText() : [];

  if (initialImages.length > 0 || initialTextSections.length > 0) {
    console.log(`[AI Detector] Streaming ${initialImages.length} images, ${initialTextSections.length} text sections individually`);
  }

  if (initialImages.length > 0) {
    scheduleClassification(initialImages);
  }
  if (initialTextSections.length > 0) {
    scheduleTextClassification(initialTextSections);
  }
}

initAutoExtract();

// Onboarding Web-to-Extension Bridge
const ALLOWED_ONBOARDING_ACTIONS = new Set([
  'PING',
  'GET_PLATFORM_INFO',
  'CHECK_NATIVE_HOST',
  'CHECK_NATIVE_UPDATE',
  'APPLY_NATIVE_UPDATE',
  'OPEN_OPTIONS_FULLPAGE',
  'OPEN_MODELS_HUB',
  'OPEN_GUIDE_PAGE',
  'OPEN_BELLOWS',
  'GET_OFFICIAL_CATALOG',
  'DOWNLOAD_OFFICIAL_MODEL',
  'UNINSTALL_OFFICIAL_MODEL',
  'AUTO_SETUP_CATEGORIES',
  'SAVE_ONBOARDING_ENSEMBLES',
  'BELLOWS_PREFLIGHT',
  'BELLOWS_CHECK_ETHICS',
  'BELLOWS_PREPARE_SESSION',
  'BELLOWS_ADD_SAMPLES',
  'BELLOWS_REMOVE_SAMPLE',
  'BELLOWS_START_COLLECTOR',
  'BELLOWS_STOP_COLLECTOR',
  'BELLOWS_START_TRAINING',
  'BELLOWS_GET_STATUS',
  'BELLOWS_STOP_TRAINING',
  'BELLOWS_CLEANUP_STORAGE',
  'BELLOWS_FINALIZE_CATEGORY',
  'LIST_IMAGE_LIBRARIES',
  'INSTALL_IMAGE_LIBRARY',
  'UNINSTALL_IMAGE_LIBRARY',
  'PICK_IMAGE_LIBRARY_FOLDER',
  'ADD_CUSTOM_IMAGE_LIBRARY',
  'GET_SYSTEM_STORAGE_INFO',
  'GET_IMAGE_LIBRARY_ITEMS',
  'GET_IMAGE_LIBRARY_ITEM_FULL',
  'GET_DISABLED_IMAGE_LIBRARY_ITEMS',
  'SET_IMAGE_LIBRARY_ITEM_DISABLED'
]);

window.addEventListener('message', (event) => {
  if (event.source !== window) return;
  const data = event.data;
  if (!data || data.source !== 'fvf-onboarding-page') return;

  const action = data.action;
  const requestId = data.requestId;
  if (!ALLOWED_ONBOARDING_ACTIONS.has(action)) {
    window.postMessage({
      source: 'fvf-extension-bridge',
      requestId,
      response: { ok: false, error: `Unsupported action: ${action}` }
    }, '*');
    return;
  }

  const payload = Object.assign({}, data.payload || {}, { type: action });
  try {
    ext.runtime.sendMessage(payload)
      .then((response) => {
        window.postMessage({
          source: 'fvf-extension-bridge',
          requestId,
          response: response || { ok: true }
        }, '*');
      })
      .catch((err) => {
        window.postMessage({
          source: 'fvf-extension-bridge',
          requestId,
          response: { ok: false, error: err?.message || String(err) }
        }, '*');
      });
  } catch (err) {
    window.postMessage({
      source: 'fvf-extension-bridge',
      requestId,
      response: { ok: false, error: err?.message || String(err) }
    }, '*');
  }
});

let lastContextMenuTarget = null;
let lastContextMenuPoint = null;
let lastContextMenuResolvedImage = null;
let lastContextMenuResolvedText = null;
let lastContextMenuCandidates = [];
let lastRightPointerDown = null;

const REPORT_MEDIA_CARD_SELECTOR = [
  'ytd-thumbnail',
  'yt-thumbnail-view-model',
  'yt-image',
  'ytd-rich-item-renderer',
  'ytd-video-renderer',
  'ytd-compact-video-renderer',
  'ytd-grid-video-renderer',
  'ytd-reel-item-renderer',
  'ytd-playlist-panel-video-renderer',
  'yt-lockup-view-model',
  'article',
  'figure',
  'picture',
  '[role="article"]',
  '[role="link"]',
  '[class*="thumbnail"]',
  '[class*="media"]',
  '[data-testid*="media"]',
  '[data-testid*="video"]'
].join(', ');

const REPORT_TIGHT_MEDIA_SELECTOR = [
  'ytd-thumbnail',
  'yt-thumbnail-view-model',
  'yt-image',
  'picture',
  'figure',
  '[class*="thumbnail"]',
  '[data-testid*="videoPlayer"]',
  '[data-testid*="media"]'
].join(', ');

function isHoverPreviewOverlayImage(img, srcOverride = null) {
  if (!img || img.tagName?.toLowerCase() !== 'img') return false;
  const src = String(srcOverride ?? img.currentSrc ?? img.src ?? img.getAttribute?.('src') ?? '').toLowerCase();

  if (typeof img.closest === 'function') {
    if (img.closest('#video-preview, ytd-video-preview, ytd-moving-thumbnail-renderer, #mouseover-overlay, [class*="video-preview"], [data-testid*="video-preview"]')) {
      return true;
    }
  }

  if (
    src.includes('/an_webp/') ||
    /\/sb\d*\//i.test(src) ||
    src.includes('storyboard') ||
    (src.includes('ytimg.com/') && (src.includes('mqdefault_6s') || src.includes('hqdefault_custom')))
  ) {
    return true;
  }

  // Universal fallback: an untracked image layered inside a card alongside an active <video>
  // when another tracked/classified thumbnail already exists for that card.
  if (!elementToItemId.has(img) && typeof img.closest === 'function') {
    const card = img.closest(REPORT_MEDIA_CARD_SELECTOR);
    if (card) {
      const video = card.querySelector('video');
      const videoActive = Boolean(video && (!video.paused || video.currentTime > 0 || video.readyState >= 2 || video.currentSrc || video.src));
      if (videoActive) {
        const cardImgs = card.querySelectorAll('img');
        for (let i = 0; i < cardImgs.length; i++) {
          const sibling = cardImgs[i];
          if (sibling !== img && (elementToItemId.has(sibling) || processedImages.has(sibling))) {
            return true;
          }
        }
      }
    }
  }

  return false;
}

function rectContainsOrNearPoint(rect, x, y, margin = 8) {
  if (!rect || rect.width <= 0 || rect.height <= 0) return false;
  return x >= rect.left - margin && x <= rect.right + margin && y >= rect.top - margin && y <= rect.bottom + margin;
}

function getEffectiveImageHitRect(img) {
  if (!img || !img.isConnected) return null;
  const rect = typeof img.getBoundingClientRect === 'function' ? img.getBoundingClientRect() : null;
  if (rect && rect.width >= 16 && rect.height >= 16) {
    return rect;
  }
  // Walk upward through collapsed wrappers (e.g. display:none yt-image inside ytd-thumbnail)
  let cur = img.parentElement;
  for (let depth = 0; cur && depth < 6; depth += 1) {
    const isTight = typeof cur.matches === 'function' && cur.matches(REPORT_TIGHT_MEDIA_SELECTOR);
    if (isTight && typeof cur.getBoundingClientRect === 'function') {
      const tr = cur.getBoundingClientRect();
      if (tr && tr.width >= 16 && tr.height >= 16) return tr;
    }
    const isCard = typeof cur.matches === 'function' && cur.matches(REPORT_MEDIA_CARD_SELECTOR);
    if (isCard) {
      if (typeof cur.querySelector === 'function') {
        const video = cur.querySelector('video');
        if (video && typeof video.getBoundingClientRect === 'function') {
          const vr = video.getBoundingClientRect();
          if (vr && vr.width >= 16 && vr.height >= 16) return vr;
        }
      }
      if (typeof cur.getBoundingClientRect === 'function') {
        const cr = cur.getBoundingClientRect();
        if (cr && cr.width >= 16 && cr.height >= 16) return cr;
      }
    }
    cur = cur.parentElement;
  }
  return rect;
}

function scoreCandidateImage(img, x, y, zRank = 0, options = {}) {
  const allowHidden = Boolean(options && options.allowHidden);
  if (!img || !img.isConnected || img.tagName?.toLowerCase() !== 'img') return -Infinity;
  if (typeof img.closest === 'function' && img.closest('#fvf-community-report-backdrop')) return -Infinity;
  const rect = allowHidden
    ? getEffectiveImageHitRect(img)
    : (typeof img.getBoundingClientRect === 'function' ? img.getBoundingClientRect() : null);
  if (!rect) return -Infinity;

  const natW = img.naturalWidth || 0;
  const natH = img.naturalHeight || 0;
  const w = rect.width > 0 ? rect.width : natW;
  const h = rect.height > 0 ? rect.height : natH;

  // 1. Invisible or zero-size images / 1x1 tracking pixels
  if (w <= 0 || h <= 0) return -Infinity;
  if (natW === 1 && natH === 1) return -Infinity;
  if (!allowHidden && typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    try {
      const cs = window.getComputedStyle(img);
      const isTransparent = parseFloat(cs.opacity || '1') === 0;
      const hasBackdrop = isTransparent && typeof VE.hasVisibleBackdropLayer === 'function' && VE.hasVisibleBackdropLayer(img);
      if (cs.display === 'none' || cs.visibility === 'hidden' || (isTransparent && !hasBackdrop)) {
        return -Infinity;
      }
    } catch (_) {}
  }

  let score = 0;

  if (isHoverPreviewOverlayImage(img)) {
    score -= 1200;
  }

  // 2. Point containment
  const containsX = rect.left <= x && x <= rect.right;
  const containsY = rect.top <= y && y <= rect.bottom;
  if (containsX && containsY) {
    score += 500;
  } else {
    // If click was near bounds (e.g. edge or border margin)
    const distX = Math.max(0, rect.left - x, x - rect.right);
    const distY = Math.max(0, rect.top - y, y - rect.bottom);
    if (distX <= 12 && distY <= 12) {
      score += 250 - (distX + distY) * 10;
    } else {
      return -Infinity;
    }
  }

  // 3. Size / Content Prominence (filter out tiny icons/emojis/avatars)
  const minDim = Math.min(w, h);
  if (minDim < 20) {
    score -= 800; // Tiny icon / favicon
  } else if (minDim < 44) {
    score -= 150; // Small badge
  } else {
    score += Math.min(400, Math.round(Math.sqrt(w * h)));
  }

  // 4. Was this image tracked or scanned by FvF?
  const src = img.currentSrc || img.src || '';
  if (elementToItemId.has(img) || (src && seenImageUrls.has(src)) || processedImages.has(img)) {
    score += 250;
  }

  // 5. Cursor proximity to image center (normalized by image size)
  const centerX = rect.left + rect.width / 2;
  const centerY = rect.top + rect.height / 2;
  const distToCenter = Math.hypot(x - centerX, y - centerY);
  const maxDim = Math.max(w, h, 1);
  score += Math.max(0, 100 - (distToCenter / maxDim) * 100);

  // 6. Z-order rank (elements earlier in elementsFromPoint are closer to the user)
  score += Math.max(0, 50 - zRank * 5);

  return score;
}

function findTargetImageFromPoint(x, y, directTarget) {
  // If coordinates are invalid (e.g. keyboard Menu key invocation), fallback to directTarget inspection
  if (typeof x !== 'number' || typeof y !== 'number' || (x === 0 && y === 0 && (!directTarget || directTarget === document.body))) {
    if (directTarget) {
      if (directTarget.tagName?.toLowerCase() === 'img') return directTarget;
      const sub = directTarget.querySelector?.('img');
      if (sub) return sub;
    }
    return currentHoverEl && currentHoverEl.tagName?.toLowerCase() === 'img' ? currentHoverEl : null;
  }

  // Priority 1: Check if an element at/near this point has been classified and flagged (.ai-detected)
  // Check currentHoverEl first (actively maintained during hover with fvf-hover-active)
  if (currentHoverEl && currentHoverEl.isConnected && currentHoverEl.tagName?.toLowerCase() === 'img') {
    const r = currentHoverEl.getBoundingClientRect();
    if (x >= r.left - 8 && x <= r.right + 8 && y >= r.top - 8 && y <= r.bottom + 8) {
      return currentHoverEl;
    }
  }

  // Next, use document.elementsFromPoint(x, y) to penetrate all overlay elements
  let elements = [];
  if (typeof document.elementsFromPoint === 'function') {
    try {
      elements = document.elementsFromPoint(x, y) || [];
    } catch (_) {}
  }

  // First pass: Flagged elements (.ai-detected)
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (!el || !el.isConnected) continue;
    if (el.tagName && el.tagName.toLowerCase() === 'img') {
      if (el.classList.contains('ai-detected')) {
        return el;
      }
    } else {
      if (el.classList && el.classList.contains('ai-detected')) {
        const nestedImg = el.querySelector('img');
        if (nestedImg) return nestedImg;
      }
      if (typeof el.closest === 'function') {
        const flaggedAncestor = el.closest('.ai-detected');
        if (flaggedAncestor) {
          if (flaggedAncestor.tagName?.toLowerCase() === 'img') return flaggedAncestor;
          const nestedImg = flaggedAncestor.querySelector('img');
          if (nestedImg) return nestedImg;
        }
      }
      if (el.querySelectorAll) {
        const flaggedImgs = el.querySelectorAll('img.ai-detected');
        for (let j = 0; j < flaggedImgs.length; j++) {
          const cImg = flaggedImgs[j];
          const cr = cImg.getBoundingClientRect();
          if (x >= cr.left - 6 && x <= cr.right + 6 && y >= cr.top - 6 && y <= cr.bottom + 6) {
            return cImg;
          }
        }
      }
    }
  }

  // Check if any element in the stack has an itemId in itemResults with a positive image score
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (!el) continue;
    const itemId = elementToItemId.get(el);
    if (itemId && itemResults.has(itemId)) {
      const res = itemResults.get(itemId);
      if (res && res.modality === 'image') {
        if (el.tagName?.toLowerCase() === 'img') return el;
        const sub = el.querySelector?.('img');
        if (sub) return sub;
      }
    }
  }

  // Priority 2: Intelligent candidate selection for unflagged elements (False negative case)
  const candidateMap = new Map();

  const addCandidate = (img, zRank = 0) => {
    if (!img || !img.isConnected || img.tagName?.toLowerCase() !== 'img') return;
    if (candidateMap.has(img)) return;
    const score = scoreCandidateImage(img, x, y, zRank);
    if (Number.isFinite(score) && score > -500) {
      candidateMap.set(img, score);
    }
  };

  if (directTarget && directTarget.tagName?.toLowerCase() === 'img') {
    addCandidate(directTarget, 0);
  }

  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (!el) continue;
    if (el.tagName?.toLowerCase() === 'img') {
      addCandidate(el, i);
    } else {
      if (el.querySelectorAll) {
        const imgs = el.querySelectorAll('img');
        for (let j = 0; j < imgs.length; j++) {
          const img = imgs[j];
          const r = img.getBoundingClientRect();
          if (x >= r.left - 6 && x <= r.right + 6 && y >= r.top - 6 && y <= r.bottom + 6) {
            addCandidate(img, i + 1);
          }
        }
      }
    }
  }

  if (candidateMap.size > 0) {
    let bestImg = null;
    let bestScore = -Infinity;
    for (const [img, score] of candidateMap.entries()) {
      if (score > bestScore) {
        bestScore = score;
        bestImg = img;
      }
    }
    if (bestImg) return bestImg;
  }

  // Fallback to directTarget if it's an img
  if (directTarget && directTarget.tagName?.toLowerCase() === 'img') {
    return directTarget;
  }

  return null;
}

function findTargetTextFromPoint(x, y, directTarget) {
  let elements = [];
  if (typeof document.elementsFromPoint === 'function' && typeof x === 'number' && typeof y === 'number') {
    try {
      elements = document.elementsFromPoint(x, y) || [];
    } catch (_) {}
  }
  if (directTarget && !elements.includes(directTarget)) {
    elements.unshift(directTarget);
  }

  // Pass 1: Flagged text (.ai-detected-text)
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (!el || !el.isConnected) continue;
    if (el.classList && el.classList.contains('ai-detected-text')) {
      return el;
    }
    if (typeof el.closest === 'function') {
      const parent = el.closest('.ai-detected-text');
      if (parent) return parent;
    }
  }

  // Pass 2: Unflagged text element
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (!el || !el.isConnected) continue;
    const tag = el.tagName ? el.tagName.toLowerCase() : '';
    if (TU.isTextTagName(tag)) {
      return el;
    }
  }

  return null;
}

function getTextLabelFromElement(element, fallback = 'AI text') {
  if (!element?.title) return fallback;
  const match = element.title.match(/^(.+?)\s+\(/);
  return match ? match[1] : fallback;
}

function applyManualBlurStyles(itemId, element, manualEnsemble) {
  trackElement(itemId, element);
  pendingItemIds.delete(itemId);
  itemResults.set(itemId, {
    modality: manualEnsemble.modality,
    ensembles: {
      [manualEnsemble.id]: {
        score: 1.0,
        label: 'manual',
        displayLabel: 'Blur'
      }
    }
  });

  const currentEnsembles = getEnsembleConfigs();
  const hasManualEnsemble = currentEnsembles.some((e) => e.id === manualEnsemble.id);
  if (!hasManualEnsemble) {
    settings.ensembles = [...currentEnsembles, manualEnsemble];
  }

  applyStylesForItem(itemId);
  updateHoverHandlerAttachment();

  if (!hasManualEnsemble) {
    settings.ensembles = currentEnsembles;
  }
}

function sendContextMenuUpdate(payload) {
  const key = JSON.stringify(payload);
  if (key === lastContextMenuState) return;
  lastContextMenuState = key;
  ext.runtime.sendMessage({
    type: 'UPDATE_CONTEXT_MENU',
    ...payload
  }).catch(() => {});
}

window.addEventListener('pointerdown', (evt) => {
  if (evt && evt.button === 2) {
    lastRightPointerDown = {
      x: evt.clientX,
      y: evt.clientY,
      target: evt.target,
      at: Date.now()
    };
  }
}, { capture: true, passive: true });

window.addEventListener('contextmenu', (evt) => {
  lastContextMenuPoint = { x: evt.clientX, y: evt.clientY };
  lastContextMenuTarget = evt.target;
  const resolvedImg = findTargetImageFromPoint(evt.clientX, evt.clientY, evt.target);
  lastContextMenuResolvedImage = resolvedImg;
  lastContextMenuCandidates = collectReportCandidates(evt.clientX, evt.clientY, evt.target, null);

  if (resolvedImg) {
    const hasVisibleAiStyling = resolvedImg.classList.contains('ai-detected');
    let label = 'tag';

    if (hasVisibleAiStyling) {
      label = VE.getImageBadgeLabel(resolvedImg, 'tag');
    }

    sendContextMenuUpdate({
      hasAiTags: hasVisibleAiStyling,
      label: label,
      modality: 'image'
    });
  } else {
    const resolvedText = findTargetTextFromPoint(evt.clientX, evt.clientY, evt.target);
    lastContextMenuResolvedText = resolvedText;

    if (resolvedText) {
      const hasVisibleAiStyling = resolvedText.classList.contains('ai-detected-text');
      sendContextMenuUpdate({
        hasAiTags: hasVisibleAiStyling,
        label: hasVisibleAiStyling ? getTextLabelFromElement(resolvedText) : 'tag',
        modality: 'text'
      });
    } else if (evt.target && evt.target.tagName) {
      const tag = evt.target.tagName.toLowerCase();
      if (TU.isTextTagName(tag)) {
        sendContextMenuUpdate({
          hasAiTags: false,
          label: 'tag',
          modality: 'text'
        });
      }
    }
  }
}, true);

// Listen for streamed classification results
if (ext && ext.runtime && ext.runtime.onMessage) {
  ext.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.type) return false;

    if (message.type === 'ONBOARDING_DOWNLOAD_PROGRESS') {
      window.postMessage({
        source: 'fvf-extension-bridge',
        type: 'ONBOARDING_DOWNLOAD_PROGRESS',
        payload: message.payload
      }, '*');
      return false;
    }

    // Immediate single-item classification result from Native Host
    if (message.type === 'CLASSIFY_ITEM_RESULT') {
      if (!settings.enabled) return false;
      const payload = message.payload;
      if (payload && payload.pageId && payload.pageId !== currentPageId) {
        return false;
      }
      applyResultChunk(payload);
      return false;
    }

    // Immediate replacement image pushed right behind a matched `classifyItemResult`
    if (message.type === 'CLASSIFY_REPLACEMENT_IMAGE') {
      if (!settings.enabled) return false;
      const payload = message.payload;
      if (!payload || (payload.pageId && payload.pageId !== currentPageId)) {
        return false;
      }
      const libId = typeof payload.libraryId === 'string' ? payload.libraryId.trim() : '';
      const itemId = payload.itemId || '';
      if (libId && itemId) {
        const cacheKey = `${libId}|${itemId}`;
        clearReplacementPushTimer(cacheKey);
        replacementImageInFlight.delete(cacheKey);
        replacementQueuedMap.delete(cacheKey);
        if (payload.ok && payload.dataUrl && getActiveReplacementLibraryIds().has(libId)) {
          if (!replacementImageCache.has(cacheKey)) {
            setCachedReplacementDataUrl(cacheKey, payload.dataUrl);
            applyStylesForItem(itemId);
          }
        }
      }
      return false;
    }

    if (message.type === 'RECLASSIFY_ALL') {
      reloadSettingsAndRescan();
      if (typeof sendResponse === 'function') sendResponse({ success: true });
      return false;
    }

    if (message.type === 'TRIGGER_DOM_SCAN') {
      if (!isBellowsCollectorActive()) {
        loadSettings().then(() => {
          if (settings.enabled && !isBellowsCollectorActive()) {
            scanPaused = false;
            startDynamicDetection();
            performInitialExtraction();
          }
        }).catch(() => {});
      }
      if (typeof sendResponse === 'function') sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'CANCEL_ALL_CLASSIFICATIONS') {
      const cancelledIds = Array.from(pendingItemIds);
      pendingItemIds.clear();
      cancelledIds.forEach((cid) => {
        if (itemResults.has(cid)) {
          applyStylesForItem(cid);
        } else {
          getElementsForItem(cid).forEach((el) => {
            if (el && el.isConnected && el.dataset && el.dataset.fvfPendingDefault === '1') {
              delete el.dataset.fvfPendingDefault;
              if (el.tagName && el.tagName.toLowerCase() === 'img') {
                VE.clearImageStyles(el);
              } else {
                VE.clearTextStyles(el);
              }
            }
          });
        }
      });
      clearHoverPriority();
      updateHoverHandlerAttachment();

      ext.runtime.sendMessage({
        type: 'CANCEL_ALL'
      }).catch(() => {});

      console.log('[AI Detector] All classifications cancelled');
      if (typeof sendResponse === 'function') sendResponse({ success: true });
      return false;
    }

    if (message.type === 'TOGGLE_BLUR') {
      const srcUrl = message.srcUrl;
      const targetImage = (srcUrl ? Array.from(document.querySelectorAll('img')).find((img) => img.currentSrc === srcUrl || img.src === srcUrl) : null)
        || (lastContextMenuResolvedImage && lastContextMenuResolvedImage.isConnected ? lastContextMenuResolvedImage : null)
        || (lastContextMenuPoint ? findTargetImageFromPoint(lastContextMenuPoint.x, lastContextMenuPoint.y, lastContextMenuTarget) : null)
        || (lastContextMenuTarget && lastContextMenuTarget.tagName?.toLowerCase() === 'img' ? lastContextMenuTarget : null);

      if (targetImage) {
        const itemId = elementToItemId.get(targetImage) || targetImage.currentSrc || targetImage.src;
        const hasVisibleAiStyling = targetImage.classList.contains('ai-detected');

        if (hasVisibleAiStyling) {
          const badgeLabel = VE.getImageBadgeLabel(targetImage, 'AI');
          if (itemId) {
            itemResults.delete(itemId);
          }
          if (targetImage.classList.contains('ai-detected')) {
            aiDetectedImageCount = Math.max(0, aiDetectedImageCount - 1);
          }
          VE.clearImageStyles(targetImage);
          updateHoverHandlerAttachment();
          if (currentHoverEl === targetImage) {
            currentHoverEl = null;
          }
          if (typeof sendResponse === 'function') sendResponse({ hasAiTags: false, label: badgeLabel, modality: 'image' });
          return false;
        } else {
          applyManualBlurStyles(itemId, targetImage, {
            id: 'manual_blur',
            name: 'Manual Blur',
            modality: 'image',
            enabled: true,
            threshold: 0.5,
            classifiers: ['manual'],
            weights: null,
            styles: {
              image: {
                applyBlur: true,
                blurAmount: (settings.blurAmount ?? 4) * 2,
                blurMode: 'hover',
                applyBorder: false,
                borderMultiplier: (settings.borderMultiplier ?? 1) * 2,
                borderColor: '#808080',
                borderMode: 'off',
                applyBadge: true,
                badgeMode: 'always'
              }
            }
          });
          if (typeof sendResponse === 'function') sendResponse({ hasAiTags: true, label: 'Blur', modality: 'image' });
          return false;
        }
      }

      const targetText = (lastContextMenuResolvedText && lastContextMenuResolvedText.isConnected ? lastContextMenuResolvedText : null)
        || lastContextMenuTarget;
      if (targetText) {
        const tag = targetText.tagName ? targetText.tagName.toLowerCase() : '';
        if (TU.isTextTagName(tag) || targetText.classList.contains('ai-detected-text')) {
          const text = TU.normalizeElementText(targetText);
          const itemId = text.substring(0, 500);
          const hasVisibleAiStyling = targetText.classList.contains('ai-detected-text');

          if (hasVisibleAiStyling) {
            const label = getTextLabelFromElement(targetText);
            if (itemId) {
              itemResults.delete(itemId);
            }
            VE.clearTextStyles(targetText);
            if (typeof sendResponse === 'function') sendResponse({ hasAiTags: false, label: label, modality: 'text' });
            return false;
          } else {
            applyManualBlurStyles(itemId, targetText, {
              id: 'manual_blur_text',
              name: 'Manual Blur Text',
              modality: 'text',
              enabled: true,
              threshold: 0.5,
              classifiers: ['manual'],
              weights: null,
              styles: {
                text: {
                  applyBlur: true,
                  blurAmount: (settings.textBlurAmount ?? 2) * 2,
                  blurMode: 'hover',
                  applyStrikethrough: false,
                  applyUnderline: false,
                  applyHighlight: false
                }
              }
            });
            if (typeof sendResponse === 'function') sendResponse({ hasAiTags: true, label: 'Blur', modality: 'text' });
            return false;
          }
        }
      }
      if (typeof sendResponse === 'function') sendResponse({ hasAiTags: false, modality: 'image' });
      return false;
    }

    if (message.type === 'OPEN_COMMUNITY_REPORT_MODAL') {
      openCommunityReportModal(message.srcUrl || null);
      if (typeof sendResponse === 'function') sendResponse({ ok: true });
      return false;
    }

    if (message && message.type === 'ACTIVATE_BATCH_REPORT_MODE') {
      activateBatchReportMode(message);
      if (typeof sendResponse === 'function') sendResponse({ ok: true });
      return false;
    }

    if (message && message.type === 'COMMUNITY_REPORT_BATCH_PROGRESS') {
      updateBatchReportProgress(message);
      return false;
    }

    if (message && message.type === 'BELLOWS_ACTIVATE_COLLECTOR') {
      activateBellowsCollector(message);
      if (typeof sendResponse === 'function') sendResponse({ ok: true });
      return false;
    }

    if (message && (message.type === 'BELLOWS_PROGRESS' || message.type === 'BELLOWS_COLLECTOR_COUNTS' || message.type === 'ONBOARDING_DOWNLOAD_PROGRESS')) {
      window.postMessage({
        source: 'fvf-extension-bridge',
        type: message.type,
        payload: message.payload || message
      }, '*');
      return false;
    }

    return false;
  });
}

function updateBatchReportProgress(msg) {
  if (!msg || typeof activeBatchProgressHandler !== 'function') return;
  activeBatchProgressHandler(msg);
}

function batchReportApplyLabel(elToRecord, trackedEls, candidate, desiredLabel, mode = 'toggle') {
  if (!candidate || !candidate.el) return { action: 'none', label: null };
  const label = Number(desiredLabel) === 1 ? 1 : 0;
  const existing = elToRecord.get(candidate.el) || null;
  if (!existing) {
    elToRecord.set(candidate.el, {
      label,
      candidate
    });
    trackedEls.add(candidate.el);
    return { action: 'added', label };
  }
  if (mode !== 'set' && existing.label === label) {
    elToRecord.delete(candidate.el);
    trackedEls.delete(candidate.el);
    return { action: 'removed', label: null };
  }
  existing.label = label;
  existing.candidate = candidate;
  return { action: 'updated', label };
}

function _isBatchReportUiNode(node) {
  if (!node || typeof node.closest !== 'function') return false;
  return Boolean(
    node.closest('#fvf-report-mode-dock') ||
    node.closest('#fvf-report-mode-webpage-box') ||
    node.closest('#fvf-report-mode-hud') ||
    node.closest('#fvf-report-mode-picker-backdrop') ||
    node.closest('#fvf-report-mode-list-backdrop') ||
    node.closest('#fvf-report-mode-list-modal') ||
    node.closest('#fvf-report-mode-fx-layer')
  );
}

const FVF_BATCH_FX_PALETTES = {
  toolbar: ['#f97316', '#fb923c', '#ffaa44', '#ff4400'],
  ai: ['#ef4444', '#f87171', '#ff6622', '#ffaa44'],
  authentic: ['#10b981', '#34d399', '#6ee7b7', '#ffaa44']
};

function _batchReportEnsureFxLayer() {
  if (batchReportMode.fxLayerEl && batchReportMode.fxLayerEl.isConnected) {
    return batchReportMode.fxLayerEl;
  }
  const existing = document.getElementById('fvf-report-mode-fx-layer');
  if (existing) {
    batchReportMode.fxLayerEl = existing;
    return existing;
  }
  const layer = document.createElement('div');
  layer.id = 'fvf-report-mode-fx-layer';
  layer.setAttribute('aria-hidden', 'true');
  document.documentElement.appendChild(layer);
  batchReportMode.fxLayerEl = layer;
  return layer;
}

function _batchReportTriggerFlame(elOrRect, variant = 'toolbar', rectOverride = null) {
  if (settings.disableOptionParticles) return;
  if (typeof FvfFireEffects === 'undefined' || typeof FvfFireEffects.spawnComponentBurst !== 'function') return;
  const fxLayer = _batchReportEnsureFxLayer();
  const colors = FVF_BATCH_FX_PALETTES[variant] || FVF_BATCH_FX_PALETTES.toolbar;
  const el = elOrRect && typeof elOrRect.getBoundingClientRect === 'function' ? elOrRect : null;
  const rect = rectOverride || (el ? el.getBoundingClientRect() : (elOrRect && Number.isFinite(elOrRect.width) ? elOrRect : null));
  if (!rect || rect.width <= 0 || rect.height <= 0) return;
  FvfFireEffects.spawnComponentBurst(el, fxLayer, {
    colors,
    rectOverride: {
      left: rect.left,
      top: rect.top,
      width: Math.min(rect.width, window.innerWidth),
      height: Math.min(rect.height, window.innerHeight)
    },
    disabled: Boolean(settings.disableOptionParticles)
  });
}

function _batchReportTriggerSmoke(elOrRect, variant = 'toolbar', rectOverride = null) {
  if (settings.disableOptionParticles) return;
  if (typeof FvfFireEffects === 'undefined' || typeof FvfFireEffects.spawnSmokeBurst !== 'function') return;
  const fxLayer = _batchReportEnsureFxLayer();
  const colors = FVF_BATCH_FX_PALETTES[variant] || FVF_BATCH_FX_PALETTES.toolbar;
  const el = elOrRect && typeof elOrRect.getBoundingClientRect === 'function' ? elOrRect : null;
  const rect = rectOverride || (el ? el.getBoundingClientRect() : (elOrRect && Number.isFinite(elOrRect.width) ? elOrRect : null));
  if (!rect || rect.width <= 0 || rect.height <= 0) return;
  FvfFireEffects.spawnSmokeBurst(el, fxLayer, {
    colors,
    rectOverride: {
      left: rect.left,
      top: rect.top,
      width: Math.min(rect.width, window.innerWidth),
      height: Math.min(rect.height, window.innerHeight)
    },
    disabled: Boolean(settings.disableOptionParticles)
  });
}

function _batchReportNormalizedPageUrl() {
  try {
    return `${window.location.origin}${window.location.pathname}${window.location.search}`;
  } catch (_) {
    return String(window.location.href || '');
  }
}

function _batchReportHashString(str) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16)}${(h2 >>> 0).toString(16)}`;
}

function _batchReportComputeItemKey(candidate, el) {
  if (!candidate) return `item_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;
  if (candidate.kind === 'text') {
    const raw = String(candidate.text || el?.innerText || '').replace(/\s+/g, ' ').trim();
    return `txt:${_batchReportHashString(raw)}:${raw.length}`;
  }
  const srcUrl = String(candidate.src || (el && (el.currentSrc || el.src)) || '').trim();
  if (srcUrl && !srcUrl.startsWith('data:')) {
    const canon = typeof extractCanonicalResponsiveImageKey === 'function'
      ? (extractCanonicalResponsiveImageKey(srcUrl) || srcUrl)
      : srcUrl;
    return `img:${_batchReportHashString(canon)}:${canon.length}`;
  }
  if (srcUrl) {
    return `imgd:${_batchReportHashString(srcUrl)}:${srcUrl.length}`;
  }
  return `img_dom:${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;
}

function _batchReportSerializeCandidate(candidate, reportedLabel, key) {
  const el = candidate?.el || null;
  if (candidate?.kind === 'text') {
    const cleanText = String(candidate.text || el?.innerText || '').trim();
    const normText = cleanText.replace(/\s+/g, ' ').trim();
    const summary = candidate.summary || (el && typeof extractTextClassificationSummary === 'function'
      ? extractTextClassificationSummary(el, candidate.itemId || null)
      : {});
    return {
      key,
      modality: 'text',
      reportedLabel: Number(reportedLabel) === 1 ? 1 : 0,
      pageUrl: _batchReportNormalizedPageUrl(),
      text: cleanText,
      normText,
      itemId: candidate.itemId || (el && elementToItemId ? elementToItemId.get(el) : null) || '',
      modelId: summary?.modelId || 'unknown',
      modelScore: typeof summary?.modelScore === 'number' ? summary.modelScore : null,
      modelName: summary?.modelName || '',
      createdAt: Date.now()
    };
  }
  const srcUrl = String(candidate?.src || (el && (el.currentSrc || el.src)) || '').trim();
  const canonicalSrc = srcUrl && !srcUrl.startsWith('data:') && typeof extractCanonicalResponsiveImageKey === 'function'
    ? (extractCanonicalResponsiveImageKey(srcUrl) || srcUrl)
    : '';
  const summary = candidate?.summary || (el && typeof extractImageClassificationSummary === 'function'
    ? extractImageClassificationSummary(el, srcUrl || null)
    : {});
  let sanitizedDataUrl = '';
  if (el && typeof tryExtractCleanCanvasJpegDataUrl === 'function') {
    sanitizedDataUrl = tryExtractCleanCanvasJpegDataUrl(el, 768, 0.85) || '';
  }
  const rect = el && typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
  const width = Number((el && (el.naturalWidth || el.videoWidth)) || (rect ? Math.round(rect.width) : 0) || 0);
  const height = Number((el && (el.naturalHeight || el.videoHeight)) || (rect ? Math.round(rect.height) : 0) || 0);
  return {
    key,
    modality: 'image',
    reportedLabel: Number(reportedLabel) === 1 ? 1 : 0,
    pageUrl: _batchReportNormalizedPageUrl(),
    srcUrl,
    canonicalSrc,
    itemId: candidate?.itemId || (el && elementToItemId ? elementToItemId.get(el) : null) || srcUrl || '',
    sanitizedDataUrl,
    width,
    height,
    modelId: summary?.modelId || 'unknown',
    modelScore: typeof summary?.modelScore === 'number' ? summary.modelScore : null,
    modelName: summary?.modelName || '',
    createdAt: Date.now()
  };
}

function _batchReportPushSessionUpsert(item) {
  if (!item || !item.key || !ext?.runtime?.sendMessage) return;
  ext.runtime.sendMessage({
    type: 'UPSERT_BATCH_REPORT_ITEM',
    key: item.key,
    item
  }).catch(() => {});
}

function _batchReportPushSessionRemove(key) {
  if (!key || !ext?.runtime?.sendMessage) return;
  ext.runtime.sendMessage({
    type: 'REMOVE_BATCH_REPORT_ITEM',
    key
  }).catch(() => {});
}

function _batchReportApplyLabelAndSync(candidate, desiredLabel, { mode = 'toggle', fxTargetEl = null } = {}) {
  if (!candidate || !candidate.el) return { action: 'none', label: null };
  const label = Number(desiredLabel) === 1 ? 1 : 0;
  const existingKey = batchReportMode.elToKey.get(candidate.el);
  const key = existingKey || _batchReportComputeItemKey(candidate, candidate.el);
  const existing = batchReportMode.itemsByKey.get(key) || null;
  const targetForFx = fxTargetEl || candidate.el;

  if (!existing) {
    const serialized = _batchReportSerializeCandidate(candidate, label, key);
    batchReportMode.itemsByKey.set(key, serialized);
    batchReportMode.elToKey.set(candidate.el, key);
    batchReportMode.keyToEl.set(key, candidate.el);
    _batchReportPushSessionUpsert(serialized);
    _batchReportTriggerFlame(targetForFx, label === 1 ? 'ai' : 'authentic');
    _batchReportSyncOverlays();
    if (batchReportMode.listModalEl) _batchReportRenderListModalBody();
    return { action: 'added', label, key };
  }

  if (mode !== 'set' && existing.reportedLabel === label) {
    _batchReportRemoveItemByKey(key, targetForFx);
    return { action: 'removed', label: null, key };
  }

  existing.reportedLabel = label;
  batchReportMode.elToKey.set(candidate.el, key);
  batchReportMode.keyToEl.set(key, candidate.el);
  _batchReportPushSessionUpsert(existing);
  _batchReportTriggerFlame(targetForFx, label === 1 ? 'ai' : 'authentic');
  _batchReportSyncOverlays();
  if (batchReportMode.listModalEl) _batchReportRenderListModalBody();
  return { action: 'updated', label, key };
}

function _batchReportSetItemLabelByKey(key, nextLabel, fxTargetEl = null) {
  const item = batchReportMode.itemsByKey.get(key);
  if (!item) return;
  const label = Number(nextLabel) === 1 ? 1 : 0;
  item.reportedLabel = label;
  _batchReportPushSessionUpsert(item);
  const linkedEl = batchReportMode.keyToEl.get(key);
  if (fxTargetEl) {
    _batchReportTriggerFlame(fxTargetEl, label === 1 ? 'ai' : 'authentic');
  }
  if (linkedEl && linkedEl.isConnected) {
    _batchReportTriggerFlame(linkedEl, label === 1 ? 'ai' : 'authentic');
  }
  _batchReportSyncOverlays();
  if (batchReportMode.listModalEl) _batchReportRenderListModalBody();
}

function _batchReportRemoveItemByKey(key, fxTargetEl = null) {
  const item = batchReportMode.itemsByKey.get(key);
  if (!item) return;
  const linkedEl = batchReportMode.keyToEl.get(key);
  const variant = item.reportedLabel === 1 ? 'ai' : 'authentic';
  if (fxTargetEl) _batchReportTriggerSmoke(fxTargetEl, variant);
  if (linkedEl && linkedEl.isConnected) {
    if (linkedEl !== fxTargetEl) _batchReportTriggerSmoke(linkedEl, variant);
    batchReportMode.elToKey.delete(linkedEl);
  }
  batchReportMode.keyToEl.delete(key);
  batchReportMode.itemsByKey.delete(key);
  const staleOverlay = batchReportMode.overlayRefs.get(key);
  if (staleOverlay && staleOverlay.parentNode) staleOverlay.parentNode.removeChild(staleOverlay);
  batchReportMode.overlayRefs.delete(key);
  _batchReportPushSessionRemove(key);
  _batchReportSyncOverlays();
  if (batchReportMode.listModalEl) _batchReportRenderListModalBody();
}

function _batchReportRebindDomElements() {
  if (!batchReportMode.active || batchReportMode.itemsByKey.size === 0) return;

  const unboundImages = [];
  const unboundTexts = [];
  for (const [key, item] of batchReportMode.itemsByKey.entries()) {
    const curEl = batchReportMode.keyToEl.get(key);
    if (curEl && curEl.isConnected) {
      batchReportMode.elToKey.set(curEl, key);
      continue;
    }
    if (curEl) {
      batchReportMode.keyToEl.delete(key);
    }
    if (item.modality === 'text') unboundTexts.push(item);
    else unboundImages.push(item);
  }

  if (unboundImages.length > 0) {
    const imgs = document.querySelectorAll('img');
    for (let i = 0; i < imgs.length && unboundImages.length > 0; i++) {
      const img = imgs[i];
      if (!img || !img.isConnected || batchReportMode.elToKey.has(img)) continue;
      if (_isBatchReportUiNode(img)) continue;
      const imgSrc = String(img.currentSrc || img.src || '').trim();
      if (!imgSrc) continue;
      const imgCanon = typeof extractCanonicalResponsiveImageKey === 'function'
        ? extractCanonicalResponsiveImageKey(imgSrc)
        : '';
      const mappedId = elementToItemId ? elementToItemId.get(img) : null;

      let matchedIdx = -1;
      for (let j = 0; j < unboundImages.length; j++) {
        const item = unboundImages[j];
        if (
          (item.srcUrl && item.srcUrl === imgSrc) ||
          (item.itemId && mappedId && item.itemId === mappedId) ||
          (item.canonicalSrc && imgCanon && item.canonicalSrc === imgCanon) ||
          (item.srcUrl && typeof isSameResponsiveImageAsset === 'function' && isSameResponsiveImageAsset(item.srcUrl, imgSrc, img))
        ) {
          matchedIdx = j;
          break;
        }
      }
      if (matchedIdx >= 0) {
        const matchedItem = unboundImages.splice(matchedIdx, 1)[0];
        batchReportMode.elToKey.set(img, matchedItem.key);
        batchReportMode.keyToEl.set(matchedItem.key, img);
      }
    }
  }

  if (unboundTexts.length > 0) {
    const candidates = document.querySelectorAll('p, article, blockquote, li, span, div, h1, h2, h3, h4');
    for (let i = 0; i < candidates.length && unboundTexts.length > 0; i++) {
      const el = candidates[i];
      if (!el || !el.isConnected || batchReportMode.elToKey.has(el)) continue;
      if (_isBatchReportUiNode(el)) continue;
      if (el.children && el.children.length > 8 && el.tagName === 'DIV') continue;
      const txt = String(el.innerText || '').replace(/\s+/g, ' ').trim();
      if (txt.length < 10) continue;
      const mappedId = elementToItemId ? elementToItemId.get(el) : null;
      let matchedIdx = -1;
      for (let j = 0; j < unboundTexts.length; j++) {
        const item = unboundTexts[j];
        if (item.normText ? (txt === item.normText) : Boolean(item.itemId && mappedId && item.itemId === mappedId)) {
          matchedIdx = j;
          break;
        }
      }
      if (matchedIdx >= 0) {
        const matchedItem = unboundTexts.splice(matchedIdx, 1)[0];
        batchReportMode.elToKey.set(el, matchedItem.key);
        batchReportMode.keyToEl.set(matchedItem.key, el);
      }
    }
  }
}

function _batchReportScheduleRebindSoon() {
  if (!batchReportMode.active || batchReportMode.rebindTimer) return;
  batchReportMode.rebindTimer = setTimeout(() => {
    batchReportMode.rebindTimer = null;
    if (!batchReportMode.active) return;
    _batchReportRebindDomElements();
    _batchReportSyncOverlays();
  }, 140);
}

function _batchReportClearHoverOutlines() {
  for (const el of batchReportMode.hoverOutlineEls) {
    if (el && el.parentNode) el.parentNode.removeChild(el);
  }
  batchReportMode.hoverOutlineEls = [];
  batchReportMode.lastHoverCandidates = [];
}

function _batchReportRenderHoverOutlines(candidates, forceAmbiguous = false) {
  for (const el of batchReportMode.hoverOutlineEls) {
    if (el && el.parentNode) el.parentNode.removeChild(el);
  }
  batchReportMode.hoverOutlineEls = [];
  batchReportMode.lastHoverCandidates = Array.isArray(candidates) ? candidates : [];
  if (!candidates || candidates.length === 0) return;

  const isAmbiguous = forceAmbiguous || candidates.length > 1;
  const visibleSlice = candidates.slice(0, 6);
  const letters = 'ABCDEF';

  for (let i = 0; i < visibleSlice.length; i++) {
    const c = visibleSlice[i];
    if (!c || !c.el || !c.el.isConnected) continue;
    const rect = c.el.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) continue;
    const box = document.createElement('div');
    box.className = `fvf-report-mode-hover-outline${isAmbiguous ? ' is-ambiguous' : ''}`;
    box.style.left = `${Math.max(0, rect.left)}px`;
    box.style.top = `${Math.max(0, rect.top)}px`;
    box.style.width = `${Math.max(8, Math.min(rect.width, window.innerWidth))}px`;
    box.style.height = `${Math.max(8, Math.min(rect.height, window.innerHeight))}px`;

    if (isAmbiguous) {
      const tag = document.createElement('span');
      tag.className = 'fvf-report-mode-candidate-tag';
      const kindLabel = c.kind === 'text' ? 'Text' : 'Image';
      tag.textContent = `${letters[i] || String(i + 1)} · ${kindLabel}`;
      box.appendChild(tag);
    }
    document.documentElement.appendChild(box);
    batchReportMode.hoverOutlineEls.push(box);
  }
}

function _batchReportUpdateHudCounts() {
  let aiCount = 0;
  let authenticCount = 0;
  for (const item of batchReportMode.itemsByKey.values()) {
    if (!item) continue;
    if (Number(item.reportedLabel) === 1) aiCount += 1;
    else if (Number(item.reportedLabel) === 0) authenticCount += 1;
  }
  if (batchReportMode.aiCountEl) {
    batchReportMode.aiCountEl.textContent = `${aiCount} AI`;
  }
  if (batchReportMode.authenticCountEl) {
    batchReportMode.authenticCountEl.textContent = `${authenticCount} Auth`;
  }
  const total = aiCount + authenticCount;
  if (batchReportMode.submitBtnEl && !batchReportMode.submitting) {
    batchReportMode.submitBtnEl.disabled = total === 0;
    batchReportMode.submitBtnEl.textContent = 'Submit';
  }
}

function _batchReportSyncOverlays() {
  for (const [key, staleOverlay] of Array.from(batchReportMode.overlayRefs.entries())) {
    const item = batchReportMode.itemsByKey.get(key);
    const el = batchReportMode.keyToEl.get(key);
    if (!item || !el || !el.isConnected) {
      if (staleOverlay && staleOverlay.parentNode) staleOverlay.parentNode.removeChild(staleOverlay);
      batchReportMode.overlayRefs.delete(key);
      if (el && !el.isConnected) {
        batchReportMode.keyToEl.delete(key);
      }
    }
  }

  for (const [key, item] of batchReportMode.itemsByKey.entries()) {
    const el = batchReportMode.keyToEl.get(key);
    if (!el || !el.isConnected) {
      continue;
    }

    const rect = el.getBoundingClientRect();
    let overlay = batchReportMode.overlayRefs.get(key);
    if (!overlay) {
      overlay = document.createElement('div');
      const badge = document.createElement('span');
      badge.className = 'fvf-report-mode-badge';
      overlay.appendChild(badge);
      document.documentElement.appendChild(overlay);
      batchReportMode.overlayRefs.set(key, overlay);
    }

    const isVisibleInViewport =
      rect.width >= 4 &&
      rect.height >= 4 &&
      rect.bottom > 0 &&
      rect.right > 0 &&
      rect.top < window.innerHeight &&
      rect.left < window.innerWidth;

    if (!isVisibleInViewport) {
      overlay.style.display = 'none';
      continue;
    }

    const isAi = Number(item.reportedLabel) === 1;
    overlay.style.display = 'block';
    overlay.className = `fvf-report-mode-overlay ${isAi ? 'is-ai' : 'is-authentic'}`;
    overlay.style.left = `${rect.left}px`;
    overlay.style.top = `${rect.top}px`;
    overlay.style.width = `${rect.width}px`;
    overlay.style.height = `${rect.height}px`;
    const badge = overlay.querySelector('.fvf-report-mode-badge');
    if (badge) {
      badge.textContent = isAi ? 'AI' : 'Authentic';
    }
  }
  _batchReportUpdateHudCounts();
}

function _batchReportScheduleOverlaySync() {
  if (batchReportMode.repositionRaf != null) return;
  batchReportMode.repositionRaf = requestAnimationFrame(() => {
    batchReportMode.repositionRaf = null;
    if (!batchReportMode.active) return;
    _batchReportSyncOverlays();
    if (batchReportMode.lastHoverCandidates.length > 0) {
      _batchReportRenderHoverOutlines(batchReportMode.lastHoverCandidates, batchReportMode.frozenAmbiguousHover);
    }
  });
}

function _batchReportGetTargetCandidatesAtPoint(x, y) {
  const direct = document.elementFromPoint(x, y);
  if (!direct || _isBatchReportUiNode(direct)) return [];
  const srcUrl = (direct.tagName === 'IMG') ? (direct.currentSrc || direct.src || null) : null;
  if (typeof collectReportCandidates === 'function') {
    const found = collectReportCandidates(x, y, direct, srcUrl);
    if (Array.isArray(found) && found.length > 0) {
      return found;
    }
  }
  return [];
}

function _batchReportCloseAmbiguityPicker() {
  batchReportMode.frozenAmbiguousHover = false;
  if (batchReportMode.pickerBackdropEl && batchReportMode.pickerBackdropEl.parentNode) {
    batchReportMode.pickerBackdropEl.parentNode.removeChild(batchReportMode.pickerBackdropEl);
  }
  batchReportMode.pickerBackdropEl = null;
  _batchReportClearHoverOutlines();
}

function _batchReportOpenAmbiguityPicker(candidates, desiredLabel) {
  _batchReportCloseAmbiguityPicker();
  batchReportMode.frozenAmbiguousHover = true;
  _batchReportRenderHoverOutlines(candidates, true);

  const visibleCandidates = candidates.slice(0, 6);
  const labelWord = desiredLabel === 1 ? 'AI' : 'Authentic';
  const letters = 'ABCDEF';

  const backdrop = document.createElement('div');
  backdrop.id = 'fvf-report-mode-picker-backdrop';
  backdrop.className = 'fvf-report-modal-backdrop';

  const modal = document.createElement('div');
  modal.className = `fvf-report-modal${visibleCandidates.length >= 4 ? ' is-picker-multirow' : ''}`;

  const header = document.createElement('div');
  header.className = 'fvf-report-header';

  const headerLeft = document.createElement('div');
  headerLeft.className = 'fvf-report-header-left';
  const title = document.createElement('h3');
  title.className = 'fvf-report-title';
  title.textContent = 'Select Element to Mark';
  headerLeft.appendChild(title);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'fvf-report-close';
  closeBtn.textContent = '✕';
  closeBtn.title = 'Cancel';
  closeBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    _batchReportTriggerFlame(closeBtn, 'toolbar');
    _batchReportCloseAmbiguityPicker();
  });

  header.appendChild(headerLeft);
  header.appendChild(closeBtn);
  modal.appendChild(header);

  const wrap = document.createElement('div');
  wrap.className = 'fvf-report-picker-wrap';

  const sub = document.createElement('p');
  sub.className = 'fvf-report-picker-subtitle';
  sub.appendChild(document.createTextNode('Multiple outlined elements match here. Pick one to mark as '));
  const markWord = document.createElement('strong');
  markWord.style.color = desiredLabel === 1 ? '#fca5a5' : '#6ee7b7';
  markWord.textContent = labelWord;
  sub.appendChild(markWord);
  sub.appendChild(document.createTextNode(':'));
  wrap.appendChild(sub);

  const list = document.createElement('div');
  list.className = 'fvf-report-picker-list';
  list.dataset.count = String(visibleCandidates.length);

  visibleCandidates.forEach((cand, idx) => {
    const letter = letters[idx] || String(idx + 1);
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'fvf-report-picker-card';

    const existingKey = cand.el ? batchReportMode.elToKey.get(cand.el) : null;
    const existing = existingKey ? batchReportMode.itemsByKey.get(existingKey) : null;
    const head = document.createElement('div');
    head.className = 'fvf-report-picker-head';

    const pill = document.createElement('span');
    pill.className = `fvf-report-modality-pill ${cand.kind === 'text' ? 'is-text' : ''}`;
    pill.textContent = `${letter} · ${cand.kind === 'text' ? 'Text' : 'Image'}`;

    const state = document.createElement('span');
    state.className = `fvf-report-picker-state ${existing?.reportedLabel === 1 ? 'is-flagged' : ''}`;
    if (existing) {
      state.textContent = existing.reportedLabel === 1 ? 'Marked: AI' : 'Marked: Auth';
      if (existing.reportedLabel === 0) state.style.color = '#6ee7b7';
    } else if (cand.kind === 'image' && cand.el) {
      const r = cand.el.getBoundingClientRect();
      state.textContent = r && r.width > 0 ? `${Math.round(r.width)}×${Math.round(r.height)}px` : 'Image';
    } else {
      const rawTxt = String(cand.text || cand.el?.innerText || '').trim();
      state.textContent = rawTxt ? `${rawTxt.length} chars` : 'Text';
    }

    head.appendChild(pill);
    head.appendChild(state);

    const previewBody = document.createElement('div');
    previewBody.className = 'fvf-report-picker-body';

    if (cand.kind === 'image') {
      const thumbUrl = cand.src || (cand.el && (cand.el.currentSrc || cand.el.src)) || '';
      if (thumbUrl) {
        const img = document.createElement('img');
        img.className = 'fvf-report-picker-thumb';
        img.src = thumbUrl;
        img.alt = `Option ${letter} image`;
        previewBody.appendChild(img);
      } else {
        const snippet = document.createElement('div');
        snippet.className = 'fvf-report-picker-snippet';
        snippet.textContent = 'Image element';
        previewBody.appendChild(snippet);
      }
    } else {
      const snippet = document.createElement('div');
      snippet.className = 'fvf-report-picker-snippet';
      snippet.textContent = String(cand.text || cand.el?.innerText || '').trim();
      previewBody.appendChild(snippet);
    }

    card.appendChild(head);
    card.appendChild(previewBody);

    card.addEventListener('mouseenter', () => {
      _batchReportRenderHoverOutlines([cand], false);
    });
    card.addEventListener('mouseleave', () => {
      _batchReportRenderHoverOutlines(candidates, true);
    });
    card.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      _batchReportCloseAmbiguityPicker();
      _batchReportApplyLabelAndSync(cand, desiredLabel, { mode: 'toggle' });
    });
    list.appendChild(card);
  });

  wrap.appendChild(list);
  modal.appendChild(wrap);
  backdrop.appendChild(modal);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) {
      e.preventDefault();
      e.stopPropagation();
      _batchReportCloseAmbiguityPicker();
    }
  });
  document.documentElement.appendChild(backdrop);
  batchReportMode.pickerBackdropEl = backdrop;
}

function _batchReportHandleInteractionClick(x, y, desiredLabel) {
  if (batchReportMode.submitting) return;
  const candidates = _batchReportGetTargetCandidatesAtPoint(x, y);
  if (candidates.length === 0) return;
  if (candidates.length === 1) {
    _batchReportApplyLabelAndSync(candidates[0], desiredLabel, { mode: 'toggle' });
    return;
  }
  _batchReportOpenAmbiguityPicker(candidates, desiredLabel);
}

function _startBatchReportEmbers(canvas) {
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  let w = 0;
  let h = 0;
  function resize() {
    w = window.innerWidth;
    h = window.innerHeight;
    canvas.width = Math.max(1, Math.floor(w * dpr));
    canvas.height = Math.max(1, Math.floor(h * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  resize();
  const particles = Array.from({ length: 40 }, () => ({
    x: Math.random() * w,
    y: Math.random() * h,
    r: 1.1 + Math.random() * 2.2,
    vy: 0.3 + Math.random() * 0.75,
    vx: (Math.random() - 0.5) * 0.35,
    alpha: 0.16 + Math.random() * 0.36,
    phase: Math.random() * Math.PI * 2,
    warmHue: 10 + Math.random() * 32
  }));

  function tick() {
    if (!batchReportMode.active) return;
    ctx.clearRect(0, 0, w, h);
    for (const p of particles) {
      p.phase += 0.025;
      p.y -= p.vy;
      p.x += p.vx + Math.sin(p.phase) * 0.2;
      if (p.y < -12) {
        p.y = h + 12;
        p.x = Math.random() * w;
      }
      if (p.x < -12) p.x = w + 12;
      if (p.x > w + 12) p.x = -12;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fillStyle = `hsla(${p.warmHue}, 95%, 58%, ${p.alpha})`;
      ctx.fill();
    }
    batchReportMode.emberRaf = requestAnimationFrame(tick);
  }
  window.addEventListener('resize', resize);
  batchReportMode.cleanupFns.push(() => window.removeEventListener('resize', resize));
  batchReportMode.emberRaf = requestAnimationFrame(tick);
}

function applyReportedFlagOnPage(cand, reportedLabel, extraPayload = null) {
  const targetEl = cand?.el;
  if (!settings.enabled || !targetEl || !targetEl.isConnected) return null;
  const modality = cand.kind === 'text' ? 'text' : 'image';
  const activeEnsembles = (modality === 'text' ? getEnsemblesByModality().text : getEnsemblesByModality().image) || [];
  const activeFvfEnsembles = activeEnsembles.filter(
    (ens) => Array.isArray(ens.classifiers) && ens.classifiers.some((cid) => /^fvf_/i.test(String(cid)))
  );
  if (!activeFvfEnsembles.length) return null;

  const targetItemId = modality === 'text'
    ? ((elementToItemId && elementToItemId.get(targetEl)) || cand.itemId || (extraPayload && extraPayload.text ? extraPayload.text.substring(0, 500) : cand.text.substring(0, 500)))
    : ((elementToItemId && elementToItemId.get(targetEl)) || targetEl.currentSrc || targetEl.src || cand.src);
  if (!targetItemId) return null;

  trackElement(targetItemId, targetEl);
  if (modality === 'image' && typeof processedImages !== 'undefined') {
    processedImages.add(targetEl);
  } else if (modality === 'text' && typeof processedTextElements !== 'undefined') {
    processedTextElements.add(targetEl);
  }
  pendingItemIds.delete(targetItemId);
  const entry = itemResults.get(targetItemId) || { modality, ensembles: {} };
  entry.modality = modality;
  const summary = cand.summary || { modelId: 'fvf_community_report', modelName: 'FvF Community' };
  const classifierSpecs = [];
  let cacheDisplayLabel = reportedLabel === 1 ? (modality === 'text' ? 'AI text' : 'AI generated') : 'Human';

  if (reportedLabel === 1) {
    const targetEns =
      activeFvfEnsembles.find((ens) => Array.isArray(ens.classifiers) && ens.classifiers.includes(summary.modelId)) ||
      activeFvfEnsembles[0];
    const primaryCid =
      (targetEns.classifiers || []).find((cid) => /^fvf_/i.test(String(cid))) ||
      (targetEns.classifiers || [])[0] ||
      'fvf_community_report';
    const rawCategoryName = typeof targetEns.name === 'string' ? targetEns.name.trim() : '';
    const looksLikeRawModelName = !rawCategoryName
      || rawCategoryName === primaryCid
      || rawCategoryName === summary.modelName
      || /^(fvf[\s_-]+)?(heimdall|m[ií]mir|huginn|bragi)\b/i.test(rawCategoryName)
      || /^category\s+\d+$/i.test(rawCategoryName);
    const fallbackSuggestedLabel = /^res_net50_spider$/i.test(primaryCid)
      ? 'Spider'
      : (modality === 'text' ? 'AI text' : 'AI generated');
    const displayLabel = looksLikeRawModelName ? fallbackSuggestedLabel : rawCategoryName;
    cacheDisplayLabel = displayLabel;
    const ensArgs = (targetEns.classifierArgs && typeof targetEns.classifierArgs === 'object') ? targetEns.classifierArgs : {};
    (targetEns.classifiers || [primaryCid]).forEach((cid) => {
      if (cid) {
        classifierSpecs.push({
          id: cid,
          args: (ensArgs[cid] && typeof ensArgs[cid] === 'object') ? ensArgs[cid] : null
        });
      }
    });
    entry.ensembles[targetEns.id] = {
      score: 1.0,
      label: 'ai',
      displayLabel,
      classifiers: {
        [primaryCid]: {
          score: 1.0,
          label: displayLabel,
          model_name: summary.modelName || displayLabel
        }
      }
    };
  } else {
    activeFvfEnsembles.forEach((ens) => {
      const ensArgs = (ens.classifierArgs && typeof ens.classifierArgs === 'object') ? ens.classifierArgs : {};
      (ens.classifiers || []).forEach((cid) => {
        if (cid) {
          classifierSpecs.push({
            id: cid,
            args: (ensArgs[cid] && typeof ensArgs[cid] === 'object') ? ensArgs[cid] : null
          });
        }
      });
      if (entry.ensembles[ens.id]) {
        entry.ensembles[ens.id] = {
          score: 0.0,
          label: 'human',
          displayLabel: 'Human',
          classifiers: {}
        };
      }
    });
  }

  itemResults.set(targetItemId, entry);
  applyStylesForItem(targetItemId);
  updateHoverHandlerAttachment();

  if (!classifierSpecs.length) return null;

  const rawAliases = modality === 'image'
    ? [targetItemId, targetEl.currentSrc, targetEl.src, cand.src]
    : [targetItemId, cand.itemId];
  const itemIds = [];
  for (let i = 0; i < rawAliases.length; i++) {
    const val = rawAliases[i];
    if (typeof val === 'string' && val.length > 0 && val.length <= 2048 && !val.startsWith('data:') && !itemIds.includes(val)) {
      itemIds.push(val);
    }
  }
  const cacheEntry = {
    modality,
    itemId: targetItemId.length <= 2048 ? targetItemId : '',
    itemIds,
    reportedLabel: Number(reportedLabel) === 1 ? 1 : 0,
    classifierSpecs,
    displayLabel: cacheDisplayLabel,
    modelName: summary.modelName || cacheDisplayLabel
  };
  if (modality === 'text') {
    cacheEntry.text = String((extraPayload && extraPayload.text) || cand.text || targetEl.innerText || '').trim();
  } else {
    cacheEntry.sanitizedDataUrl = String((extraPayload && extraPayload.sanitizedDataUrl) || '');
  }
  return cacheEntry;
}

async function _batchReportPrepareItemsPayload() {
  const payload = [];
  const markedEntries = [];
  const itemsList = Array.from(batchReportMode.itemsByKey.values());
  const isLargeBatch = itemsList.length > 5;
  const imgMaxDim = isLargeBatch ? 768 : 1024;
  const imgQuality = isLargeBatch ? 0.85 : 0.92;

  for (const item of itemsList) {
    if (!item) continue;
    const reportedLabel = Number(item.reportedLabel) === 1 ? 1 : 0;
    const linkedEl = batchReportMode.keyToEl.get(item.key);
    const liveEl = linkedEl && linkedEl.isConnected ? linkedEl : null;

    if (item.modality === 'text') {
      const cleanText = String(item.text || (liveEl && liveEl.innerText) || '').trim();
      if (cleanText.length < 10) continue;
      const pItem = {
        key: item.key,
        modality: 'text',
        text: cleanText,
        reportedLabel,
        modelId: item.modelId || 'unknown',
        modelScore: typeof item.modelScore === 'number' ? item.modelScore : null
      };
      payload.push(pItem);
      const cand = liveEl ? { kind: 'text', el: liveEl, text: cleanText, itemId: item.itemId || '' } : null;
      markedEntries.push({ key: item.key, item, candidate: cand, reportedLabel, payloadItem: pItem });
    } else {
      const srcUrl = item.srcUrl || (liveEl ? (liveEl.currentSrc || liveEl.src || '') : '');
      let sanitizedDataUrl = item.sanitizedDataUrl || '';
      if (!sanitizedDataUrl && liveEl && typeof tryExtractCleanCanvasJpegDataUrl === 'function') {
        sanitizedDataUrl = tryExtractCleanCanvasJpegDataUrl(liveEl, imgMaxDim, imgQuality) || '';
      }
      if (!sanitizedDataUrl && !srcUrl) continue;
      const pItem = {
        key: item.key,
        modality: 'image',
        sanitizedDataUrl,
        srcUrl,
        width: Number(item.width || (liveEl && (liveEl.naturalWidth || liveEl.videoWidth)) || 0),
        height: Number(item.height || (liveEl && (liveEl.naturalHeight || liveEl.videoHeight)) || 0),
        reportedLabel,
        modelId: item.modelId || 'unknown',
        modelScore: typeof item.modelScore === 'number' ? item.modelScore : null
      };
      payload.push(pItem);
      const cand = liveEl ? { kind: 'image', el: liveEl, src: srcUrl } : null;
      markedEntries.push({ key: item.key, item, candidate: cand, reportedLabel, payloadItem: pItem });
    }
  }
  return { payload, markedEntries };
}

async function _openBatchSubmitProgressPopup(payload, markedEntries = []) {
  const existing = document.getElementById('fvf-community-report-backdrop');
  if (existing) existing.remove();

  const imagePreview = payload.find((item) => item && item.modality === 'image' && (item.sanitizedDataUrl || item.srcUrl));
  const textPreview = !imagePreview ? payload.find((item) => item && item.modality === 'text' && item.text) : null;

  const backdrop = document.createElement('div');
  backdrop.id = 'fvf-community-report-backdrop';
  backdrop.className = 'fvf-report-modal-backdrop is-minimized';

  const modal = document.createElement('div');
  modal.className = 'fvf-report-modal is-minimized';

  const header = document.createElement('div');
  header.className = 'fvf-report-header';
  const headerLeft = document.createElement('div');
  headerLeft.className = 'fvf-report-header-left';
  const titleEl = document.createElement('h3');
  titleEl.className = 'fvf-report-title';
  titleEl.textContent = 'Report Incorrect Classification';
  headerLeft.appendChild(titleEl);
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'fvf-report-close';
  closeBtn.setAttribute('aria-label', 'Close');
  closeBtn.textContent = '✕';
  header.appendChild(headerLeft);
  header.appendChild(closeBtn);
  modal.appendChild(header);

  const mainRow = document.createElement('div');
  mainRow.className = 'fvf-report-main-row';

  const previewWrap = document.createElement('div');
  previewWrap.className = 'fvf-report-preview-wrap';
  if (imagePreview) {
    const previewImg = document.createElement('img');
    previewImg.className = 'fvf-report-preview-img';
    previewImg.src = imagePreview.sanitizedDataUrl || imagePreview.srcUrl;
    previewImg.alt = 'Image preview';
    previewWrap.appendChild(previewImg);
  } else if (textPreview) {
    const box = document.createElement('div');
    box.className = 'fvf-report-preview-text-box';
    const textEl = document.createElement('div');
    textEl.className = 'fvf-report-preview-text';
    textEl.textContent = textPreview.text;
    box.appendChild(textEl);
    previewWrap.appendChild(box);
  }

  const choiceCol = document.createElement('div');
  choiceCol.className = 'fvf-report-choice-col';
  const minThankYou = document.createElement('div');
  minThankYou.className = 'fvf-report-min-thankyou';
  const minThankTitle = document.createElement('div');
  minThankTitle.className = 'fvf-report-thankyou-title';
  minThankTitle.textContent = 'Thank you!';
  const minThankSub = document.createElement('div');
  minThankSub.className = 'fvf-report-thankyou-sub';
  minThankSub.textContent = `Uploading ${payload.length} report${payload.length === 1 ? '' : 's'}…`;
  minThankYou.appendChild(minThankTitle);
  minThankYou.appendChild(minThankSub);
  choiceCol.appendChild(minThankYou);

  mainRow.appendChild(previewWrap);
  mainRow.appendChild(choiceCol);

  const progressWrap = document.createElement('div');
  progressWrap.className = 'fvf-report-progress-wrap';
  const progressBar = document.createElement('div');
  progressBar.className = 'fvf-report-progress-bar';
  const progressFill = document.createElement('div');
  progressFill.className = 'fvf-report-progress-fill';
  progressFill.style.width = '0%';
  progressBar.appendChild(progressFill);
  const progressText = document.createElement('div');
  progressText.className = 'fvf-report-progress-text';
  progressText.hidden = true;
  progressWrap.appendChild(progressBar);
  progressWrap.appendChild(progressText);

  modal.appendChild(mainRow);
  modal.appendChild(progressWrap);
  backdrop.appendChild(modal);
  document.documentElement.appendChild(backdrop);

  const batchId = `batch-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  let currentPct = 0;
  const setProgress = (pct) => {
    const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
    if (clamped > currentPct) currentPct = clamped;
    progressFill.style.width = `${currentPct}%`;
  };
  setProgress(8);

  let progressTimer = setInterval(() => {
    if (currentPct < 88) setProgress(Math.min(88, currentPct + 2));
  }, 250);
  let autoCloseTimer = null;

  const cleanupPopup = () => {
    if (autoCloseTimer) {
      clearTimeout(autoCloseTimer);
      autoCloseTimer = null;
    }
    if (progressTimer) {
      clearInterval(progressTimer);
      progressTimer = null;
    }
    if (activeBatchProgressHandler === progressHandler) {
      activeBatchProgressHandler = null;
    }
    backdrop.remove();
  };

  const progressHandler = (msg) => {
    if (!msg || msg.batchId !== batchId) return;
    setProgress(msg.percent);
  };
  activeBatchProgressHandler = progressHandler;
  closeBtn.addEventListener('click', cleanupPopup);

  try {
    const res = await ext.runtime.sendMessage({
      type: 'SUBMIT_COMMUNITY_REPORT_BATCH',
      batchId,
      reports: payload
    });
    if (progressTimer) {
      clearInterval(progressTimer);
      progressTimer = null;
    }
    if (!backdrop.isConnected) return;
    if (res && res.ok) {
      if (Array.isArray(markedEntries)) {
        const cacheItems = [];
        for (let i = 0; i < markedEntries.length; i++) {
          const entryRec = markedEntries[i];
          if (entryRec && entryRec.candidate) {
            try {
              const cacheEntry = applyReportedFlagOnPage(entryRec.candidate, entryRec.reportedLabel, entryRec.payloadItem || null);
              if (cacheEntry) cacheItems.push(cacheEntry);
            } catch (_) {}
          } else if (entryRec && entryRec.item && entryRec.item.itemId) {
            try {
              const offItem = entryRec.item;
              const mod = offItem.modality === 'text' ? 'text' : 'image';
              const ensList = (mod === 'text' ? getEnsemblesByModality().text : getEnsemblesByModality().image) || [];
              const targetEns = ensList.find((e) => Array.isArray(e.classifiers) && e.classifiers.some((cid) => /^fvf_/i.test(String(cid)))) || ensList[0];
              if (targetEns && Array.isArray(targetEns.classifiers) && targetEns.classifiers.length > 0) {
                const ensArgs = (targetEns.classifierArgs && typeof targetEns.classifierArgs === 'object') ? targetEns.classifierArgs : {};
                const specs = targetEns.classifiers.filter(Boolean).map((cid) => ({
                  id: cid,
                  args: (ensArgs[cid] && typeof ensArgs[cid] === 'object') ? ensArgs[cid] : null
                }));
                if (specs.length > 0) {
                  const lbl = Number(entryRec.reportedLabel) === 1 ? (mod === 'text' ? 'AI text' : 'AI generated') : 'Human';
                  const cacheEntry = {
                    modality: mod,
                    itemId: String(offItem.itemId).slice(0, 2048),
                    itemIds: [String(offItem.itemId).slice(0, 2048)],
                    reportedLabel: Number(entryRec.reportedLabel) === 1 ? 1 : 0,
                    classifierSpecs: specs,
                    displayLabel: lbl,
                    modelName: offItem.modelName || lbl
                  };
                  if (mod === 'text') cacheEntry.text = String(offItem.text || '');
                  else cacheEntry.sanitizedDataUrl = String((entryRec.payloadItem && entryRec.payloadItem.sanitizedDataUrl) || offItem.sanitizedDataUrl || '');
                  cacheItems.push(cacheEntry);
                }
              }
            } catch (_) {}
          }
        }
        if (cacheItems.length > 0) {
          ext.runtime.sendMessage({
            type: 'CACHE_REPORTED_CLASSIFICATIONS',
            items: cacheItems
          }).catch(() => {});
        }
      }
      setProgress(100);
      minThankSub.textContent = 'Upload complete';
      modal.classList.remove('fvf-report-thankyou-flash');
      void modal.offsetWidth;
      modal.classList.add('fvf-report-thankyou-flash');
      autoCloseTimer = setTimeout(() => {
        autoCloseTimer = null;
        if (backdrop.isConnected) cleanupPopup();
      }, 500);
    } else {
      minThankTitle.textContent = 'Upload failed';
      minThankSub.textContent = res?.error || 'Could not submit batch report.';
      progressText.hidden = false;
      progressText.style.color = '#f87171';
      progressText.textContent = res?.error || 'Could not submit batch report.';
    }
  } catch (err) {
    if (progressTimer) {
      clearInterval(progressTimer);
      progressTimer = null;
    }
    if (!backdrop.isConnected) return;
    minThankTitle.textContent = 'Upload failed';
    minThankSub.textContent = err?.message || 'Upload error.';
    progressText.hidden = false;
    progressText.style.color = '#f87171';
    progressText.textContent = err?.message || 'Upload error.';
  }
}

async function _batchReportSubmitAll() {
  if (!batchReportMode.active || batchReportMode.submitting) return;
  const { payload, markedEntries } = await _batchReportPrepareItemsPayload();
  if (payload.length === 0) return;

  batchReportMode.submitting = true;
  const submitRect = batchReportMode.submitBtnEl ? batchReportMode.submitBtnEl.getBoundingClientRect() : null;
  if (batchReportMode.submitBtnEl) batchReportMode.submitBtnEl.disabled = true;
  if (submitRect) _batchReportTriggerFlame(null, 'toolbar', submitRect);

  // Keep session alive until upload completes cleanly in background (background clears on ok: true)
  exitBatchReportMode({ skipNotify: true, keepFxLayer: true });
  _openBatchSubmitProgressPopup(payload, markedEntries);
}

function _batchReportCancelListHoverClose() {
  if (batchReportMode.listHoverTimer) {
    clearTimeout(batchReportMode.listHoverTimer);
    batchReportMode.listHoverTimer = null;
  }
}

function _batchReportScheduleListHoverClose() {
  _batchReportCancelListHoverClose();
  if (batchReportMode.listPinned) return;
  batchReportMode.listHoverTimer = setTimeout(() => {
    batchReportMode.listHoverTimer = null;
    if (!batchReportMode.listPinned) {
      _batchReportCloseListPopup();
    }
  }, 180);
}

function _batchReportCloseListPopup() {
  _batchReportCancelListHoverClose();
  batchReportMode.listPinned = false;
  batchReportMode.listFilterLabel = null;
  if (batchReportMode.listBackdropEl && batchReportMode.listBackdropEl.parentNode) {
    batchReportMode.listBackdropEl.parentNode.removeChild(batchReportMode.listBackdropEl);
  }
  batchReportMode.listBackdropEl = null;
  batchReportMode.listModalEl = null;
  _batchReportClearHoverOutlines();
}

function _batchReportDescribeItem(item) {
  if (!item) return { title: 'Marked element', meta: '' };
  const isOnPage = Boolean(batchReportMode.keyToEl.get(item.key)?.isConnected);
  const offSuffix = isOnPage ? '' : ' · Off this page';
  if (item.modality === 'text') {
    const clean = String(item.text || item.normText || '').replace(/\s+/g, ' ').trim();
    const preview = clean.length > 72 ? `${clean.slice(0, 72)}…` : (clean || 'Text selection');
    return {
      title: preview,
      meta: `Text · ${clean.length} chars${offSuffix}`
    };
  }
  let name = 'Image';
  try {
    if (item.srcUrl && !item.srcUrl.startsWith('data:')) {
      const u = new URL(item.srcUrl);
      const lastSeg = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '');
      name = lastSeg ? `${u.hostname} / ${lastSeg}` : u.hostname;
    } else if (item.srcUrl?.startsWith('data:')) {
      name = 'Inline image';
    }
  } catch (_) {}
  const dims = (item.width > 0 && item.height > 0) ? `${item.width}×${item.height}px` : 'Image';
  return {
    title: name,
    meta: `${dims}${offSuffix}`
  };
}

function _batchReportRenderListModalBody() {
  const modal = batchReportMode.listModalEl;
  if (!modal || !modal.isConnected) return;
  const subtitleEl = modal.querySelector('.fvf-report-list-subtitle');
  const scrollEl = modal.querySelector('.fvf-report-list-scroll');
  if (!scrollEl) return;

  const items = Array.from(batchReportMode.itemsByKey.values()).reverse();
  const aiCount = items.filter((it) => Number(it.reportedLabel) === 1).length;
  const authCount = items.length - aiCount;
  if (subtitleEl) {
    subtitleEl.textContent = `${aiCount} AI · ${authCount} Authentic`;
  }

  scrollEl.innerHTML = '';
  if (items.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'fvf-report-list-empty';
    empty.textContent = 'No elements marked yet.';
    scrollEl.appendChild(empty);
    return;
  }

  for (const item of items) {
    const isAi = Number(item.reportedLabel) === 1;
    const row = document.createElement('div');
    row.className = 'fvf-report-list-row';

    const preview = document.createElement('div');
    preview.className = 'fvf-report-list-preview';
    if (item.modality === 'image') {
      const thumbSrc = item.sanitizedDataUrl || item.srcUrl || '';
      if (thumbSrc) {
        const img = document.createElement('img');
        img.className = 'fvf-report-list-thumb';
        img.src = thumbSrc;
        img.alt = 'Marked image';
        preview.appendChild(img);
      } else {
        const badge = document.createElement('span');
        badge.className = 'fvf-report-list-text-badge';
        badge.textContent = 'IMG';
        preview.appendChild(badge);
      }
    } else {
      const badge = document.createElement('span');
      badge.className = 'fvf-report-list-text-badge';
      badge.textContent = 'TXT';
      preview.appendChild(badge);
    }

    const { title, meta } = _batchReportDescribeItem(item);
    const info = document.createElement('div');
    info.className = 'fvf-report-list-info';
    const titleEl = document.createElement('div');
    titleEl.className = 'fvf-report-list-item-title';
    titleEl.textContent = title;
    const metaEl = document.createElement('div');
    metaEl.className = 'fvf-report-list-item-meta';
    metaEl.textContent = meta;
    info.appendChild(titleEl);
    info.appendChild(metaEl);

    const controls = document.createElement('div');
    controls.className = 'fvf-report-list-controls';

    const aiBtn = document.createElement('button');
    aiBtn.type = 'button';
    aiBtn.className = `fvf-report-list-mark-btn is-ai${isAi ? ' is-selected' : ''}`;
    aiBtn.textContent = 'AI';
    aiBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      _batchReportSetItemLabelByKey(item.key, 1, row);
    });

    const authBtn = document.createElement('button');
    authBtn.type = 'button';
    authBtn.className = `fvf-report-list-mark-btn is-authentic${!isAi ? ' is-selected' : ''}`;
    authBtn.textContent = 'Auth';
    authBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      _batchReportSetItemLabelByKey(item.key, 0, row);
    });

    const remBtn = document.createElement('button');
    remBtn.type = 'button';
    remBtn.className = 'fvf-report-list-remove-btn';
    remBtn.textContent = '×';
    remBtn.title = 'Remove mark';
    remBtn.setAttribute('aria-label', 'Remove mark');
    remBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const rowRect = row.getBoundingClientRect();
      _batchReportRemoveItemByKey(item.key, null);
      _batchReportTriggerSmoke(null, isAi ? 'ai' : 'authentic', rowRect);
    });

    controls.appendChild(aiBtn);
    controls.appendChild(authBtn);
    controls.appendChild(remBtn);

    row.appendChild(preview);
    row.appendChild(info);
    row.appendChild(controls);

    row.addEventListener('mouseenter', () => {
      const linkedEl = batchReportMode.keyToEl.get(item.key);
      if (linkedEl && linkedEl.isConnected) {
        _batchReportRenderHoverOutlines([{ el: linkedEl, kind: item.modality }], false);
      }
    });
    row.addEventListener('mouseleave', () => {
      _batchReportClearHoverOutlines();
    });

    scrollEl.appendChild(row);
  }
}

function _batchReportOpenListPopup({ pinned = false } = {}) {
  _batchReportCancelListHoverClose();

  if (batchReportMode.listBackdropEl && batchReportMode.listBackdropEl.isConnected) {
    if (pinned) {
      batchReportMode.listPinned = true;
      batchReportMode.listBackdropEl.classList.add('is-pinned');
    }
    _batchReportRenderListModalBody();
    return;
  }

  batchReportMode.listPinned = Boolean(pinned);

  const backdrop = document.createElement('div');
  backdrop.id = 'fvf-report-mode-list-backdrop';
  if (batchReportMode.listPinned) {
    backdrop.classList.add('is-pinned');
  }

  const modal = document.createElement('div');
  modal.id = 'fvf-report-mode-list-modal';

  const header = document.createElement('div');
  header.className = 'fvf-report-list-header';

  const titleWrap = document.createElement('div');
  titleWrap.className = 'fvf-report-list-title-wrap';
  const title = document.createElement('div');
  title.className = 'fvf-report-list-title';
  title.textContent = 'Marked Elements';
  const sub = document.createElement('div');
  sub.className = 'fvf-report-list-subtitle';
  titleWrap.appendChild(title);
  titleWrap.appendChild(sub);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'fvf-report-list-close';
  closeBtn.textContent = '×';
  closeBtn.title = 'Close list';
  closeBtn.setAttribute('aria-label', 'Close marked elements list');
  closeBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const closeRect = closeBtn.getBoundingClientRect();
    _batchReportTriggerFlame(null, 'toolbar', closeRect);
    _batchReportCloseListPopup();
  });

  header.appendChild(titleWrap);
  header.appendChild(closeBtn);

  const scroll = document.createElement('div');
  scroll.className = 'fvf-report-list-scroll';

  modal.appendChild(header);
  modal.appendChild(scroll);
  backdrop.appendChild(modal);

  modal.addEventListener('mouseenter', () => {
    _batchReportCancelListHoverClose();
  });
  modal.addEventListener('mouseleave', () => {
    if (!batchReportMode.listPinned) {
      _batchReportScheduleListHoverClose();
    }
  });

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop && batchReportMode.listPinned) {
      e.preventDefault();
      e.stopPropagation();
      _batchReportCloseListPopup();
    }
  });

  document.documentElement.appendChild(backdrop);
  batchReportMode.listBackdropEl = backdrop;
  batchReportMode.listModalEl = modal;
  _batchReportRenderListModalBody();
}

function _batchReportSetUseWebpageMode(enabled, fxEl = null) {
  batchReportMode.useWebpageMode = Boolean(enabled);
  if (batchReportMode.useWebpageMode) {
    _batchReportClearHoverOutlines();
  }
  if (batchReportMode.webpageBtnEl) {
    batchReportMode.webpageBtnEl.classList.toggle('is-active', batchReportMode.useWebpageMode);
    batchReportMode.webpageBtnEl.setAttribute('aria-pressed', batchReportMode.useWebpageMode ? 'true' : 'false');
  }
  if (fxEl) {
    _batchReportTriggerFlame(fxEl, 'toolbar');
  }
  if (ext?.runtime?.sendMessage) {
    ext.runtime.sendMessage({
      type: 'SET_BATCH_REPORT_USE_WEBPAGE',
      useWebpageMode: batchReportMode.useWebpageMode
    }).catch(() => {});
  }
}

async function _batchReportSyncSessionFromBackground() {
  if (!ext?.runtime?.sendMessage) return;
  if (isBellowsCollectorActive()) return;
  if (document.documentElement && document.documentElement.dataset.fvfOnboarding === 'true') return;
  try {
    const res = await ext.runtime.sendMessage({ type: 'GET_BATCH_REPORT_SESSION' });
    if (res && res.active && res.session) {
      activateBatchReportMode({
        sourceTabId: res.session.sourceTabId ?? null,
        session: res.session
      });
    } else if ((!res || !res.active) && batchReportMode.active) {
      exitBatchReportMode({ skipNotify: true });
    }
  } catch (_) {}
}

function exitBatchReportMode({ skipNotify = false, keepFxLayer = false } = {}) {
  if (!batchReportMode.active) return;
  batchReportMode.active = false;
  batchReportMode.submitting = false;
  batchReportMode.useWebpageMode = false;

  if (!skipNotify && ext?.runtime?.sendMessage) {
    ext.runtime.sendMessage({ type: 'EXIT_BATCH_REPORT_MODE' }).catch(() => {});
  }

  if (batchReportMode.emberRaf != null) {
    cancelAnimationFrame(batchReportMode.emberRaf);
    batchReportMode.emberRaf = null;
  }
  if (batchReportMode.hoverRaf != null) {
    cancelAnimationFrame(batchReportMode.hoverRaf);
    batchReportMode.hoverRaf = null;
  }
  if (batchReportMode.repositionRaf != null) {
    cancelAnimationFrame(batchReportMode.repositionRaf);
    batchReportMode.repositionRaf = null;
  }
  if (batchReportMode.rebindTimer != null) {
    clearTimeout(batchReportMode.rebindTimer);
    batchReportMode.rebindTimer = null;
  }
  if (batchReportMode.rebindObserver) {
    try { batchReportMode.rebindObserver.disconnect(); } catch (_) {}
    batchReportMode.rebindObserver = null;
  }

  while (batchReportMode.cleanupFns.length > 0) {
    const fn = batchReportMode.cleanupFns.pop();
    try { fn(); } catch (_) {}
  }

  _batchReportCloseAmbiguityPicker();
  _batchReportCloseListPopup();

  for (const overlay of batchReportMode.overlayRefs.values()) {
    if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
  }
  batchReportMode.overlayRefs.clear();
  batchReportMode.itemsByKey.clear();
  batchReportMode.keyToEl.clear();
  batchReportMode.elToKey = new WeakMap();

  for (const el of [batchReportMode.frameEl, batchReportMode.emberCanvas, batchReportMode.dockEl, batchReportMode.hudEl]) {
    if (el && el.parentNode) el.parentNode.removeChild(el);
  }
  if (!keepFxLayer && batchReportMode.fxLayerEl && batchReportMode.fxLayerEl.parentNode) {
    const staleFx = batchReportMode.fxLayerEl;
    setTimeout(() => {
      if (!batchReportMode.active && staleFx.parentNode && staleFx.childElementCount === 0) {
        staleFx.parentNode.removeChild(staleFx);
      }
    }, 1250);
  }

  batchReportMode.frameEl = null;
  batchReportMode.emberCanvas = null;
  batchReportMode.dockEl = null;
  batchReportMode.webpageBoxEl = null;
  batchReportMode.webpageBtnEl = null;
  batchReportMode.hudEl = null;
  batchReportMode.aiCountEl = null;
  batchReportMode.authenticCountEl = null;
  batchReportMode.countersEl = null;
  batchReportMode.submitBtnEl = null;
  batchReportMode.closeBtnEl = null;

  if (settingsLoaded && settings.enabled && typeof performInitialExtraction === 'function') {
    performInitialExtraction();
  }
}

function activateBatchReportMode(config = {}) {
  if (isBellowsCollectorActive()) return;
  const session = config.session && typeof config.session === 'object' ? config.session : null;

  if (batchReportMode.active) {
    batchReportMode.sourceTabId = config.sourceTabId ?? batchReportMode.sourceTabId;
    if (session) {
      batchReportMode.useWebpageMode = Boolean(session.useWebpageMode);
      if (batchReportMode.webpageBtnEl) {
        batchReportMode.webpageBtnEl.classList.toggle('is-active', batchReportMode.useWebpageMode);
        batchReportMode.webpageBtnEl.setAttribute('aria-pressed', batchReportMode.useWebpageMode ? 'true' : 'false');
      }
      if (Array.isArray(session.items)) {
        batchReportMode.itemsByKey.clear();
        batchReportMode.keyToEl.clear();
        batchReportMode.elToKey = new WeakMap();
        for (const it of session.items) {
          if (it && it.key) batchReportMode.itemsByKey.set(it.key, it);
        }
        _batchReportRebindDomElements();
        _batchReportSyncOverlays();
        if (batchReportMode.listModalEl) _batchReportRenderListModalBody();
      }
    }
    return;
  }

  batchReportMode.active = true;
  batchReportMode.submitting = false;
  batchReportMode.useWebpageMode = Boolean(session?.useWebpageMode);
  batchReportMode.sourceTabId = config.sourceTabId ?? null;
  batchReportMode.elToKey = new WeakMap();
  batchReportMode.keyToEl = new Map();
  batchReportMode.itemsByKey = new Map();
  if (session && Array.isArray(session.items)) {
    for (const it of session.items) {
      if (it && it.key) batchReportMode.itemsByKey.set(it.key, it);
    }
  }
  batchReportMode.overlayRefs = new Map();
  batchReportMode.cleanupFns = [];

  _batchReportEnsureFxLayer();

  const frame = document.createElement('div');
  frame.id = 'fvf-report-mode-frame';
  document.documentElement.appendChild(frame);
  batchReportMode.frameEl = frame;

  const canvas = document.createElement('canvas');
  canvas.id = 'fvf-report-mode-embers';
  document.documentElement.appendChild(canvas);
  batchReportMode.emberCanvas = canvas;
  _startBatchReportEmbers(canvas);

  const dock = document.createElement('div');
  dock.id = 'fvf-report-mode-dock';

  const webpageBox = document.createElement('div');
  webpageBox.id = 'fvf-report-mode-webpage-box';
  const webpageBtn = document.createElement('button');
  webpageBtn.type = 'button';
  webpageBtn.className = `fvf-report-mode-webpage-btn${batchReportMode.useWebpageMode ? ' is-active' : ''}`;
  webpageBtn.textContent = 'Use webpage';
  webpageBtn.setAttribute('aria-pressed', batchReportMode.useWebpageMode ? 'true' : 'false');
  webpageBtn.title = 'Temporarily pause marking so left and right clicks work normally on the webpage';
  webpageBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    _batchReportSetUseWebpageMode(!batchReportMode.useWebpageMode, webpageBtn);
  });
  webpageBox.appendChild(webpageBtn);
  batchReportMode.webpageBoxEl = webpageBox;
  batchReportMode.webpageBtnEl = webpageBtn;

  const hud = document.createElement('div');
  hud.id = 'fvf-report-mode-hud';

  const leftSection = document.createElement('div');
  leftSection.className = 'fvf-report-mode-left';

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'fvf-report-mode-close-x';
  closeBtn.textContent = '×';
  closeBtn.title = 'Exit reporting mode';
  closeBtn.setAttribute('aria-label', 'Exit reporting mode');
  closeBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const closeRect = closeBtn.getBoundingClientRect();
    _batchReportTriggerFlame(null, 'toolbar', closeRect);
    exitBatchReportMode({ keepFxLayer: true });
  });
  batchReportMode.closeBtnEl = closeBtn;

  const primaryInst = document.createElement('div');
  primaryInst.className = 'fvf-report-mode-instructions-primary';
  primaryInst.textContent = 'Left click to mark as AI, right click to mark as Authentic';
  const secondaryInst = document.createElement('div');
  secondaryInst.className = 'fvf-report-mode-instructions-secondary';
  secondaryInst.textContent = 'If you are unsure for any content, do not submit. If you only want to report one misclassification, use the right-click menu without entering misclassification mode. Thank you for helping improve accuracy.';

  leftSection.appendChild(closeBtn);
  leftSection.appendChild(primaryInst);
  leftSection.appendChild(secondaryInst);

  const rightSection = document.createElement('div');
  rightSection.className = 'fvf-report-mode-right';

  const counters = document.createElement('div');
  counters.className = 'fvf-report-mode-counters';
  counters.title = 'Hover to preview marked elements, click to edit marks';
  const aiCountEl = document.createElement('div');
  aiCountEl.className = 'fvf-report-mode-count is-ai';
  aiCountEl.textContent = '0 AI';
  const authCountEl = document.createElement('div');
  authCountEl.className = 'fvf-report-mode-count is-authentic';
  authCountEl.textContent = '0 Auth';
  counters.appendChild(aiCountEl);
  counters.appendChild(authCountEl);
  counters.addEventListener('mouseenter', () => {
    _batchReportCancelListHoverClose();
    if (!batchReportMode.listPinned) {
      _batchReportOpenListPopup({ pinned: false });
    }
  });
  counters.addEventListener('mouseleave', () => {
    if (!batchReportMode.listPinned) {
      _batchReportScheduleListHoverClose();
    }
  });
  counters.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    _batchReportTriggerFlame(counters, 'toolbar');
    _batchReportOpenListPopup({ pinned: true });
  });
  batchReportMode.countersEl = counters;
  batchReportMode.aiCountEl = aiCountEl;
  batchReportMode.authenticCountEl = authCountEl;

  const submitBtn = document.createElement('button');
  submitBtn.type = 'button';
  submitBtn.className = 'fvf-report-mode-submit-btn';
  submitBtn.textContent = 'Submit';
  submitBtn.disabled = true;
  submitBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    _batchReportSubmitAll();
  });
  batchReportMode.submitBtnEl = submitBtn;

  rightSection.appendChild(counters);
  rightSection.appendChild(submitBtn);

  hud.appendChild(leftSection);
  hud.appendChild(rightSection);

  dock.appendChild(webpageBox);
  dock.appendChild(hud);

  document.documentElement.appendChild(dock);
  batchReportMode.dockEl = dock;
  batchReportMode.hudEl = hud;

  _batchReportRebindDomElements();
  _batchReportSyncOverlays();

  [300, 900, 2000].forEach((ms) => {
    const tid = setTimeout(() => {
      if (batchReportMode.active && batchReportMode.itemsByKey.size > 0) {
        _batchReportRebindDomElements();
        _batchReportSyncOverlays();
      }
    }, ms);
    batchReportMode.cleanupFns.push(() => clearTimeout(tid));
  });

  if (typeof MutationObserver === 'function' && document.body) {
    const mo = new MutationObserver(() => {
      if (batchReportMode.active && batchReportMode.itemsByKey.size > 0) {
        _batchReportScheduleRebindSoon();
      }
    });
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'srcset'] });
    batchReportMode.rebindObserver = mo;
  }

  const onMouseMove = (e) => {
    if (!batchReportMode.active) return;
    if (batchReportMode.useWebpageMode) {
      _batchReportClearHoverOutlines();
      return;
    }
    if (batchReportMode.pickerBackdropEl || batchReportMode.listBackdropEl) return;
    if (_isBatchReportUiNode(e.target)) {
      _batchReportClearHoverOutlines();
      return;
    }
    const cx = e.clientX;
    const cy = e.clientY;
    if (batchReportMode.hoverRaf != null) return;
    batchReportMode.hoverRaf = requestAnimationFrame(() => {
      batchReportMode.hoverRaf = null;
      if (!batchReportMode.active || batchReportMode.useWebpageMode || batchReportMode.pickerBackdropEl || batchReportMode.listBackdropEl) return;
      const cands = _batchReportGetTargetCandidatesAtPoint(cx, cy);
      _batchReportRenderHoverOutlines(cands, false);
    });
  };

  const onClick = (e) => {
    if (!batchReportMode.active) return;
    if (_isBatchReportUiNode(e.target)) return;
    if (batchReportMode.useWebpageMode) return;
    if (batchReportMode.listPinned && batchReportMode.listBackdropEl) return;
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
    _batchReportHandleInteractionClick(e.clientX, e.clientY, 1);
  };

  const onContextMenu = (e) => {
    if (!batchReportMode.active) return;
    if (_isBatchReportUiNode(e.target)) {
      e.preventDefault();
      return;
    }
    if (batchReportMode.useWebpageMode) return;
    if (batchReportMode.listPinned && batchReportMode.listBackdropEl) return;
    e.preventDefault();
    e.stopPropagation();
    if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
    if (Date.now() < batchReportMode.suppressNextContextUntil) return;
    batchReportMode.suppressNextContextUntil = Date.now() + 80;
    _batchReportHandleInteractionClick(e.clientX, e.clientY, 0);
  };

  const onKeyDown = (e) => {
    if (!batchReportMode.active) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (batchReportMode.pickerBackdropEl) {
        _batchReportCloseAmbiguityPicker();
      } else if (batchReportMode.listBackdropEl) {
        _batchReportCloseListPopup();
      } else {
        exitBatchReportMode();
      }
    }
  };

  const onScroll = () => _batchReportScheduleOverlaySync();
  const onResize = () => _batchReportScheduleOverlaySync();

  window.addEventListener('mousemove', onMouseMove, true);
  window.addEventListener('click', onClick, true);
  window.addEventListener('contextmenu', onContextMenu, true);
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', onResize, true);

  batchReportMode.cleanupFns.push(
    () => window.removeEventListener('mousemove', onMouseMove, true),
    () => window.removeEventListener('click', onClick, true),
    () => window.removeEventListener('contextmenu', onContextMenu, true),
    () => window.removeEventListener('keydown', onKeyDown, true),
    () => window.removeEventListener('scroll', onScroll, true),
    () => window.removeEventListener('resize', onResize, true)
  );
}

// ============================================================================
// FvF BELLOWS — INTERACTIVE DATASET GATHERING MODE HELPERS
// ============================================================================

function _extractBellowsImageDataUrl(img) {
  return new Promise((resolve) => {
    const src = img.currentSrc || img.src || '';
    if (src.startsWith('data:image/')) {
      resolve({ dataUrl: src, url: null });
      return;
    }
    try {
      const w = Math.min(320, img.naturalWidth || img.clientWidth || 256);
      const h = Math.min(320, img.naturalHeight || img.clientHeight || 256);
      if (w >= 48 && h >= 48) {
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        const du = c.toDataURL('image/jpeg', 0.88);
        resolve({ dataUrl: du, url: null });
        return;
      }
    } catch (_) {
      // Cross-origin tainted canvas: hand URL to background script for CORS-free fetch
    }
    resolve({ dataUrl: null, url: src });
  });
}

function _repositionBellowsOverlays() {
  for (const [el, ov] of bellowsCollector.overlayRefs.entries()) {
    if (!document.contains(el)) {
      ov.remove();
      bellowsCollector.overlayRefs.delete(el);
      continue;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width < 12 || rect.height < 12 || rect.bottom < 0 || rect.top > window.innerHeight) {
      ov.style.display = 'none';
      continue;
    }
    ov.style.display = 'flex';
    ov.style.left = `${rect.left}px`;
    ov.style.top = `${rect.top}px`;
    ov.style.width = `${rect.width}px`;
    ov.style.height = `${rect.height}px`;
  }
}

function _applyBellowsItemVisual(el, kind, sampleId) {
  bellowsCollector.elToRecord.set(el, { kind, sampleId });
  bellowsCollector.trackedEls.add(el);
  el.setAttribute('data-fvf-bellows-state', kind);

  let ov = bellowsCollector.overlayRefs.get(el);
  if (!ov) {
    ov = document.createElement('div');
    document.body.appendChild(ov);
    bellowsCollector.overlayRefs.set(el, ov);
  }
  ov.className = `fvf-bellows-item-overlay ${kind === 'positive' ? 'is-positive' : 'is-hard-neg'}`;
  ov.innerHTML = `<span class="fvf-bellows-overlay-pill">${kind === 'positive' ? '✓ Target (Saved)' : '✕ Hard Negative'}</span>`;
  _repositionBellowsOverlays();
}

function _clearBellowsItemVisual(el) {
  bellowsCollector.elToRecord.delete(el);
  bellowsCollector.trackedEls.delete(el);
  el.removeAttribute('data-fvf-bellows-state');
  const ov = bellowsCollector.overlayRefs.get(el);
  if (ov) {
    ov.remove();
    bellowsCollector.overlayRefs.delete(el);
  }
}

function _updateBellowsHud() {
  if (!bellowsCollector.hudEl) return;
  const pos = bellowsCollector.counts.positives || 0;
  const hn = bellowsCollector.counts.hard_negatives || 0;
  const goalMax = bellowsCollector.modality === 'image' ? 300 : 150;
  const minNeed = bellowsCollector.modality === 'image' ? 40 : 30;
  const solidNeed = bellowsCollector.modality === 'image' ? 120 : 80;
  const pct = Math.min(100, Math.round((pos / goalMax) * 100));

  let tierLabel = `Need ${Math.max(0, minNeed - pos)} more for minimum`;
  if (pos >= goalMax) tierLabel = 'High-Precision Dataset Ready!';
  else if (pos >= solidNeed) tierLabel = 'Strong Dataset (keep going or Done)';
  else if (pos >= minNeed) tierLabel = 'Usable Minimum Reached (more = better)';

  const posPill = bellowsCollector.hudEl.querySelector('[data-bellows-pos]');
  const hnPill = bellowsCollector.hudEl.querySelector('[data-bellows-hn]');
  const fill = bellowsCollector.hudEl.querySelector('.fvf-bellows-hud-fill');
  const statusLbl = bellowsCollector.hudEl.querySelector('[data-bellows-tier]');
  if (posPill) posPill.textContent = `✓ ${pos} Targets`;
  if (hnPill) hnPill.textContent = `✕ ${hn} Hard Negatives`;
  if (fill) fill.style.width = `${pct}%`;
  if (statusLbl) statusLbl.textContent = tierLabel;
}

async function _captureBellowsElements(elements, kind = 'positive') {
  if (!elements.length || !bellowsCollector.active) return;

  if (bellowsCollector.modality === 'image') {
    const dataPayloads = [];
    const urlPayloads = [];
    for (const el of elements) {
      const res = await _extractBellowsImageDataUrl(el);
      if (res.dataUrl) {
        dataPayloads.push({ el, dataUrl: res.dataUrl });
      } else if (res.url && /^https?:\/\//i.test(res.url)) {
        urlPayloads.push({ el, url: res.url });
      }
    }
    if (dataPayloads.length > 0) {
      const resp = await ext.runtime.sendMessage({
        type: 'BELLOWS_ADD_SAMPLES',
        jobId: bellowsCollector.jobId,
        modality: 'image',
        kind,
        samples: dataPayloads.map((p) => p.dataUrl)
      }).catch(() => null);
      if (resp && resp.ok) {
        const ids = resp.addedIds || [];
        dataPayloads.forEach((p, idx) => _applyBellowsItemVisual(p.el, kind, ids[idx] || ''));
        if (resp.counts) bellowsCollector.counts = resp.counts;
      }
    }
    for (const p of urlPayloads) {
      const resp = await ext.runtime.sendMessage({
        type: 'BELLOWS_CAPTURE_IMAGE_URL',
        jobId: bellowsCollector.jobId,
        kind,
        url: p.url
      }).catch(() => null);
      if (resp && resp.ok) {
        const sid = (resp.addedIds && resp.addedIds[0]) || '';
        _applyBellowsItemVisual(p.el, kind, sid);
        if (resp.counts) bellowsCollector.counts = resp.counts;
      }
    }
  } else {
    const pairs = elements
      .map((el) => ({ el, text: (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim() }))
      .filter((x) => x.text.length >= 50 && x.text.length <= 2400);
    if (pairs.length > 0) {
      const resp = await ext.runtime.sendMessage({
        type: 'BELLOWS_ADD_SAMPLES',
        jobId: bellowsCollector.jobId,
        modality: 'text',
        kind,
        samples: pairs.map((x) => ({ text: x.text }))
      }).catch(() => null);
      if (resp && resp.ok) {
        const ids = resp.addedIds || [];
        pairs.forEach((p, idx) => _applyBellowsItemVisual(p.el, kind, ids[idx] || ''));
        if (resp.counts) bellowsCollector.counts = resp.counts;
      }
    }
  }
  _updateBellowsHud();
}

function _getVisibleEligibleElements() {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (bellowsCollector.modality === 'image') {
    return Array.from(document.querySelectorAll('img')).filter((img) => {
      if (bellowsCollector.hudEl && bellowsCollector.hudEl.contains(img)) return false;
      const r = img.getBoundingClientRect();
      return r.width >= 64 && r.height >= 64 && r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw;
    });
  }
  return Array.from(document.querySelectorAll('p, [data-testid="tweetText"], shreddit-post p, ytd-comment-renderer #content-text')).filter((el) => {
    if (bellowsCollector.hudEl && bellowsCollector.hudEl.contains(el)) return false;
    const r = el.getBoundingClientRect();
    const txt = (el.innerText || el.textContent || '').trim();
    return txt.length >= 55 && txt.length <= 2400 && r.height >= 16 && r.bottom > 0 && r.top < vh;
  });
}

function _findCollectorTarget(target) {
  if (!target || (bellowsCollector.hudEl && bellowsCollector.hudEl.contains(target))) return null;
  if (bellowsCollector.modality === 'image') {
    const img = target.tagName && target.tagName.toLowerCase() === 'img'
      ? target
      : target.closest?.('a, div, figure')?.querySelector?.('img');
    if (img) {
      const r = img.getBoundingClientRect();
      if (r.width >= 56 && r.height >= 56) return img;
    }
    return null;
  }
  const el = target.closest?.('p, [data-testid="tweetText"], #content-text, blockquote');
  if (el) {
    const txt = (el.innerText || el.textContent || '').trim();
    if (txt.length >= 50 && txt.length <= 2400) return el;
  }
  return null;
}

function _startGreenEmbers() {
  const canvas = document.createElement('canvas');
  canvas.id = 'fvf-bellows-collector-embers';
  document.documentElement.appendChild(canvas);
  bellowsCollector.emberCanvas = canvas;
  const ctx = canvas.getContext('2d');
  const resize = () => {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  };
  resize();
  window.addEventListener('resize', resize, { passive: true });
  const embers = Array.from({ length: 42 }, () => ({
    x: Math.random() * canvas.width,
    y: Math.random() * canvas.height,
    vx: (Math.random() - 0.3) * 0.65,
    vy: -0.4 - Math.random() * 0.75,
    r: 1.4 + Math.random() * 2.6,
    a: 0.25 + Math.random() * 0.55
  }));
  const tick = () => {
    if (!bellowsCollector.active) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const p of embers) {
      p.x += p.vx;
      p.y += p.vy;
      if (p.y < -12) { p.y = canvas.height + 10; p.x = Math.random() * canvas.width; }
      if (p.x > canvas.width + 12) p.x = -10;
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 4);
      g.addColorStop(0, `rgba(110, 231, 183, ${p.a})`);
      g.addColorStop(0.5, `rgba(16, 185, 129, ${p.a * 0.45})`);
      g.addColorStop(1, 'rgba(16, 185, 129, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r * 4, 0, Math.PI * 2);
      ctx.fill();
    }
    bellowsCollector.emberRaf = requestAnimationFrame(tick);
  };
  bellowsCollector.emberRaf = requestAnimationFrame(tick);
}

function activateBellowsCollector(opts = {}) {
  if (bellowsCollector.active) {
    if (opts.counts) {
      bellowsCollector.counts = opts.counts;
      _updateBellowsHud();
    }
    return;
  }
  bellowsCollector.active = true;
  bellowsCollector.jobId = opts.jobId;
  bellowsCollector.modality = opts.modality === 'text' ? 'text' : 'image';
  bellowsCollector.prompt = opts.prompt || '';
  bellowsCollector.counts = opts.counts || { positives: 0, hard_negatives: 0, base_negatives: 0 };
  window.__FVF_BELLOWS_COLLECTOR_ACTIVE = true;
  resetObservers();
  resetState();
  try {
    document.querySelectorAll('.ai-detected').forEach((el) => VE.clearImageStyles(el));
    document.querySelectorAll('.ai-detected-text').forEach((el) => VE.clearTextStyles(el));
  } catch (_) {}

  _startGreenEmbers();
  const frame = document.createElement('div');
  frame.id = 'fvf-bellows-collector-frame';
  document.documentElement.appendChild(frame);
  bellowsCollector.frameEl = frame;

  const marquee = document.createElement('div');
  marquee.id = 'fvf-bellows-marquee';
  document.documentElement.appendChild(marquee);
  bellowsCollector.marqueeEl = marquee;

  const hud = document.createElement('div');
  hud.id = 'fvf-bellows-collector-hud';
  const minT = bellowsCollector.modality === 'image' ? 40 : 30;
  const solidT = bellowsCollector.modality === 'image' ? 120 : 80;
  const strongT = bellowsCollector.modality === 'image' ? 300 : 150;
  hud.innerHTML = `
    <div class="fvf-bellows-hud-top">
      <div class="fvf-bellows-hud-title">
        <span>🟢 FvF Bellows Dataset Gathering Mode</span>
        <span style="font-weight:500;color:#a7f3d0;">— Left-click: Target • Right-click: Hard Negative • Drag/Shift+Drag: Box Select</span>
      </div>
      <div class="fvf-bellows-hud-counts">
        <span class="fvf-bellows-count-pill" data-bellows-pos>✓ 0 Targets</span>
        <span class="fvf-bellows-count-pill is-hn" data-bellows-hn>✕ 0 Hard Negatives</span>
      </div>
    </div>
    <div class="fvf-bellows-hud-progress-wrap">
      <div class="fvf-bellows-hud-bar"><div class="fvf-bellows-hud-fill" style="width:0%"></div></div>
      <div class="fvf-bellows-hud-ticks">
        <span data-bellows-tier>Loading...</span>
        <span>${minT} Min • ${solidT} Strong • ${strongT}+ High-Precision</span>
      </div>
    </div>
    <div class="fvf-bellows-hud-actions">
      <div class="fvf-bellows-hud-btns">
        <button type="button" class="fvf-bellows-btn" id="fvf-bellows-box-btn">⬚ Box Select</button>
        <button type="button" class="fvf-bellows-btn" id="fvf-bellows-all-btn">Select All Visible</button>
        <button type="button" class="fvf-bellows-btn" id="fvf-bellows-pause-btn">Pause Capture (Browse)</button>
      </div>
      <button type="button" class="fvf-bellows-btn is-done" id="fvf-bellows-done-btn">Done — Return to FvF Bellows →</button>
    </div>
  `;
  document.documentElement.appendChild(hud);
  bellowsCollector.hudEl = hud;
  _updateBellowsHud();

  const boxBtn = hud.querySelector('#fvf-bellows-box-btn');
  const allBtn = hud.querySelector('#fvf-bellows-all-btn');
  const pauseBtn = hud.querySelector('#fvf-bellows-pause-btn');
  const doneBtn = hud.querySelector('#fvf-bellows-done-btn');

  boxBtn.addEventListener('click', () => {
    bellowsCollector.boxMode = !bellowsCollector.boxMode;
    boxBtn.classList.toggle('is-active', bellowsCollector.boxMode);
  });

  pauseBtn.addEventListener('click', () => {
    bellowsCollector.paused = !bellowsCollector.paused;
    pauseBtn.classList.toggle('is-active', bellowsCollector.paused);
    pauseBtn.textContent = bellowsCollector.paused ? 'Resume Capture' : 'Pause Capture (Browse)';
  });

  allBtn.addEventListener('click', async () => {
    const visible = _getVisibleEligibleElements().filter((el) => !bellowsCollector.elToRecord.has(el));
    await _captureBellowsElements(visible, 'positive');
  });

  doneBtn.addEventListener('click', () => {
    ext.runtime.sendMessage({ type: 'BELLOWS_STOP_COLLECTOR', jobId: bellowsCollector.jobId }).catch(() => {});
  });

  document.addEventListener('click', async (e) => {
    if (!bellowsCollector.active || bellowsCollector.paused || e.button !== 0) return;
    if (bellowsCollector.hudEl && bellowsCollector.hudEl.contains(e.target)) return;
    const hit = _findCollectorTarget(e.target);
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();

    const existing = bellowsCollector.elToRecord.get(hit);
    if (existing) {
      if (existing.sampleId) {
        const resp = await ext.runtime.sendMessage({
          type: 'BELLOWS_REMOVE_SAMPLE',
          jobId: bellowsCollector.jobId,
          modality: bellowsCollector.modality,
          sampleId: existing.sampleId
        }).catch(() => null);
        if (resp && resp.counts) bellowsCollector.counts = resp.counts;
      }
      _clearBellowsItemVisual(hit);
      _updateBellowsHud();
      return;
    }
    await _captureBellowsElements([hit], 'positive');
  }, true);

  document.addEventListener('contextmenu', async (e) => {
    if (!bellowsCollector.active || bellowsCollector.paused) return;
    if (bellowsCollector.hudEl && bellowsCollector.hudEl.contains(e.target)) return;
    const hit = _findCollectorTarget(e.target);
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();
    const existing = bellowsCollector.elToRecord.get(hit);
    if (existing && existing.kind === 'hard_negative') {
      if (existing.sampleId) {
        const resp = await ext.runtime.sendMessage({
          type: 'BELLOWS_REMOVE_SAMPLE',
          jobId: bellowsCollector.jobId,
          modality: bellowsCollector.modality,
          sampleId: existing.sampleId
        }).catch(() => null);
        if (resp && resp.counts) bellowsCollector.counts = resp.counts;
      }
      _clearBellowsItemVisual(hit);
      _updateBellowsHud();
      return;
    }
    await _captureBellowsElements([hit], 'hard_negative');
  }, true);

  document.addEventListener('pointerdown', (e) => {
    if (!bellowsCollector.active || bellowsCollector.paused || e.button !== 0) return;
    if (!(bellowsCollector.boxMode || e.shiftKey)) return;
    if (bellowsCollector.hudEl && bellowsCollector.hudEl.contains(e.target)) return;
    bellowsCollector.dragStart = { x: e.clientX, y: e.clientY };
    marquee.style.display = 'block';
    marquee.style.left = `${e.clientX}px`;
    marquee.style.top = `${e.clientY}px`;
    marquee.style.width = '0px';
    marquee.style.height = '0px';
    e.preventDefault();
  }, true);

  document.addEventListener('pointermove', (e) => {
    if (!bellowsCollector.dragStart) return;
    const x1 = Math.min(bellowsCollector.dragStart.x, e.clientX);
    const y1 = Math.min(bellowsCollector.dragStart.y, e.clientY);
    const w = Math.abs(e.clientX - bellowsCollector.dragStart.x);
    const h = Math.abs(e.clientY - bellowsCollector.dragStart.y);
    marquee.style.left = `${x1}px`;
    marquee.style.top = `${y1}px`;
    marquee.style.width = `${w}px`;
    marquee.style.height = `${h}px`;
  }, true);

  document.addEventListener('pointerup', async (e) => {
    if (!bellowsCollector.dragStart) return;
    const x1 = Math.min(bellowsCollector.dragStart.x, e.clientX);
    const y1 = Math.min(bellowsCollector.dragStart.y, e.clientY);
    const x2 = Math.max(bellowsCollector.dragStart.x, e.clientX);
    const y2 = Math.max(bellowsCollector.dragStart.y, e.clientY);
    bellowsCollector.dragStart = null;
    marquee.style.display = 'none';
    if ((x2 - x1) < 16 || (y2 - y1) < 16) return;

    const hits = _getVisibleEligibleElements().filter((el) => {
      if (bellowsCollector.elToRecord.has(el)) return false;
      const r = el.getBoundingClientRect();
      return !(r.right < x1 || r.left > x2 || r.bottom < y1 || r.top > y2);
    });
    if (hits.length > 0) {
      await _captureBellowsElements(hits, 'positive');
    }
  }, true);

  window.addEventListener('scroll', _repositionBellowsOverlays, { passive: true });
  window.addEventListener('resize', _repositionBellowsOverlays, { passive: true });
}

if (ext && ext.runtime && ext.runtime.sendMessage) {
  ext.runtime.sendMessage({ type: 'BELLOWS_QUERY_COLLECTOR_TAB' }).then((resp) => {
    if (resp && resp.active) {
      activateBellowsCollector(resp);
    }
  }).catch(() => {});
}

// ---------------------------------------------------------------------------
// Live reload when options change (no page reload needed)
// ---------------------------------------------------------------------------

function reapplyVisualEffects() {
  const gen = ++reapplyEffectsGen;
  const viewportIds = [];
  const deferredIds = [];

  itemResults.forEach((_value, itemId) => {
    const els = getElementsForItem(itemId);
    const hasConnectedEl = els.some((el) => el && el.isConnected);
    const indexed = !hasConnectedEl ? imageBySrcIndex.get(itemId) : null;
    if (!hasConnectedEl && (!indexed || indexed.size === 0)) {
      return;
    }
    if (els.some((el) => el && el.isConnected && isElementInViewport(el))) {
      viewportIds.push(itemId);
    } else {
      deferredIds.push(itemId);
    }
  });

  // Apply visible viewport items immediately so toggling or switching libraries feels instant.
  for (let i = 0; i < viewportIds.length; i++) {
    try {
      applyStylesForItem(viewportIds[i], { skipDomFallback: true });
    } catch (err) {
      if (settings.verboseLogs) console.warn('[AI Detector] Failed to reapply styles:', err);
    }
  }

  if (!deferredIds.length) return;

  const CHUNK_SIZE = 24;
  let cursor = 0;
  const runChunk = () => {
    if (gen !== reapplyEffectsGen || isBellowsCollectorActive()) return;
    const end = Math.min(deferredIds.length, cursor + CHUNK_SIZE);
    while (cursor < end) {
      try {
        applyStylesForItem(deferredIds[cursor], { skipDomFallback: true });
      } catch (err) {
        if (settings.verboseLogs) console.warn('[AI Detector] Failed to reapply deferred styles:', err);
      }
      cursor += 1;
    }
    if (cursor < deferredIds.length) {
      setTimeout(runChunk, 0);
    }
  };
  setTimeout(runChunk, 0);
}

let settingsUpdateGeneration = 0;
let rescanGeneration = 0;

function recalculateEnsembleScoresForAllItems() {
  itemResults.forEach((entry) => {
    Object.entries(entry.ensembles || {}).forEach(([ensembleId, storedResult]) => {
      const cfg = getEnsembleById(ensembleId);
      if (cfg && storedResult && storedResult.classifiers) {
        entry.ensembles[ensembleId] = recomputeWeightedEnsembleResult(cfg, storedResult);
      }
    });
  });
}

async function applyLatestVisualSettings({ recalculateScores = false } = {}) {
  const generation = ++settingsUpdateGeneration;
  cancelPendingReplacementRequests();
  await loadSettings();
  if (generation !== settingsUpdateGeneration) return;
  pruneReplacementCacheForActiveLibraries();

  if (recalculateScores) {
    recalculateEnsembleScoresForAllItems();
    if (generation !== settingsUpdateGeneration) return;
  }

  reapplyVisualEffects();
}

function resetObservers() {
  if (mutationObserver) {
    mutationObserver.disconnect();
    mutationObserver = null;
  }
  if (intersectionObserver) {
    intersectionObserver.disconnect();
    intersectionObserver = null;
  }
  if (scanIntervalId) {
    clearInterval(scanIntervalId);
    scanIntervalId = null;
  }
  if (mutationFlushTimer) {
    clearTimeout(mutationFlushTimer);
    mutationFlushTimer = null;
  }
  pendingMutations = [];
  clearAllStreamingTextElements();
  if (typeof timingFlushTimer !== 'undefined' && timingFlushTimer) {
    clearTimeout(timingFlushTimer);
    timingFlushTimer = null;
  }
  pendingTimingResults = [];
  detachGlobalHoverHandler();
}

function resetState() {
  clearHoverPriority();
  // Drop any queued items on the Native Host for the previous page state before rescanning
  try {
    ext.runtime.sendMessage({
      type: 'DROP_PAGE_CONTEXT',
      pageId: currentPageId
    }).catch(() => {});
  } catch (_) {}

  currentPageId = 'page-' + Math.random().toString(16).slice(2, 10) + '-' + Date.now();
  cachedImages = [];
  cachedTextSections = [];
  elementMap.clear();
  elementToItemId = new WeakMap();
  imageBySrcIndex.clear();
  elementIndexedSrcs = new WeakMap();
  pendingUnloadedImages.clear();
  if (pendingUnloadedImagesTimer) {
    clearInterval(pendingUnloadedImagesTimer);
    pendingUnloadedImagesTimer = null;
  }
  lastFullDomScanAt = 0;
  processedImages = new WeakSet();
  provisionalAiElements = new WeakSet();
  processedTextElements = new WeakSet();
  clearAllStreamingTextElements();
  elementClassifiedMeta = new WeakMap();
  seenTextContent.clear();
  textItemFullContent.clear();
  seenImageUrls.clear();
  itemResults.clear();
  pendingItemIds.clear();
  safeFlashedItemIds.clear();
  cancelPendingReplacementRequests();
  replacementImageCache.clear();
  aiDetectedImageCount = 0;
  currentHoverEl = null;
  lastContextMenuState = null;
  lastContextMenuTarget = null;
  lastContextMenuPoint = null;
  lastContextMenuResolvedImage = null;
  lastContextMenuResolvedText = null;
  lastContextMenuCandidates = [];
  lastRightPointerDown = null;
  updateHoverHandlerAttachment();
}

async function reloadSettingsAndRescan() {
  if (isBellowsCollectorActive()) return;
  const generation = ++rescanGeneration;
  ++settingsUpdateGeneration;
  await loadSettings();
  if (generation !== rescanGeneration) return;
  resetObservers();
  resetState();
  if (!settings.enabled) {
    try {
      document.querySelectorAll('.ai-detected').forEach((el) => VE.clearImageStyles(el));
      document.querySelectorAll('.ai-detected-text').forEach((el) => VE.clearTextStyles(el));
    } catch (_) {}
    return;
  }
  startDynamicDetection();
  performInitialExtraction();
}

if (ext && ext.storage && ext.storage.onChanged) {
  ext.storage.onChanged.addListener((changes) => {
    const classificationKeys = ['enabled', 'altTextOnly', 'ignoreSmallImages', 'investigator', 'minImageDimension', 'minTextLength'];
    const visualKeys = ['blurAmount', 'borderMultiplier', 'borderColor', 'textBlurAmount', 'textStrikethroughEnabled', 'imageAiThreshold', 'textAiThreshold', 'cornerDockedBadge'];
    const performanceKeys = ['classificationDelay', 'verboseLogs', 'lazyLoad', 'imageCaptureQuality', 'miniBatchSize', 'disableOptionParticles'];

    const ensembleChanged = Object.prototype.hasOwnProperty.call(changes, 'ensembleConfigsV2');
    let handledByEnsemble = false;

    if (ensembleChanged) {
      const prevSig = lastEnsembleSignature;
      const prevStyleSig = lastEnsembleStyleSignature;
      const newEnsembles = Array.isArray(changes.ensembleConfigsV2?.newValue)
        ? changes.ensembleConfigsV2.newValue
        : [];
      const newSig = computeEnsembleSignature(newEnsembles, false);
      const newStyleSig = computeEnsembleSignature(newEnsembles, true);
      const classifierChanged = prevSig !== newSig;
      const styleChanged = prevStyleSig !== newStyleSig;

      if (classifierChanged) {
        reloadSettingsAndRescan();
        return;
      }

      if (styleChanged) {
        applyLatestVisualSettings({ recalculateScores: true });
        return;
      }

      handledByEnsemble = true;
    }

    const needsReclassify = classificationKeys.some((k) => Object.prototype.hasOwnProperty.call(changes, k));
    const needsVisualUpdate = visualKeys.some((k) => Object.prototype.hasOwnProperty.call(changes, k));
    const needsSimpleReload = performanceKeys.some((k) => Object.prototype.hasOwnProperty.call(changes, k));

    if (needsReclassify) {
      reloadSettingsAndRescan();
    } else if (needsVisualUpdate) {
      applyLatestVisualSettings();
    } else if (needsSimpleReload && !handledByEnsemble) {
      ++settingsUpdateGeneration;
      loadSettings();
    }
  });
}

// ============================================================================
// OPT-IN NON-ANONYMOUS COMMUNITY MISCLASSIFICATION REPORT MODAL
// ============================================================================

function getResolvedReportImageSrc(imgEl, fallbackSrcUrl = '') {
  if (imgEl && imgEl.dataset && imgEl.dataset.fvfShowingReplacement === '1' && imgEl.dataset.fvfOriginalSrc) {
    return imgEl.dataset.fvfOriginalSrc;
  }
  const trackedId = imgEl ? elementToItemId.get(imgEl) : '';
  if (trackedId && itemResults.get(trackedId)?.modality === 'image') {
    return trackedId;
  }
  const elSrc = imgEl ? (imgEl.dataset?.fvfOriginalSrc || imgEl.currentSrc || imgEl.src || '') : '';
  if (elSrc && imgEl && !isHoverPreviewOverlayImage(imgEl, elSrc)) {
    return elSrc;
  }
  if (trackedId) return trackedId;
  return fallbackSrcUrl || elSrc || '';
}

function findReportTargetImageElement(srcUrl) {
  if (lastContextMenuPoint) {
    const candidates = findReportImageCandidates(lastContextMenuPoint.x, lastContextMenuPoint.y, lastContextMenuTarget, srcUrl);
    if (candidates.length > 0) {
      return candidates[0].el;
    }
  }
  if (lastContextMenuResolvedImage && lastContextMenuResolvedImage.isConnected && !isHoverPreviewOverlayImage(lastContextMenuResolvedImage)) {
    return lastContextMenuResolvedImage;
  }
  if (srcUrl) {
    const imgs = Array.from(document.querySelectorAll('img'));
    const match = imgs.find((im) => (im.currentSrc === srcUrl || im.src === srcUrl) && !isHoverPreviewOverlayImage(im));
    if (match) return match;
  }
  if (currentHoverEl && currentHoverEl.isConnected && currentHoverEl.tagName?.toLowerCase() === 'img' && !isHoverPreviewOverlayImage(currentHoverEl)) {
    return currentHoverEl;
  }
  return null;
}

function findReportImageCandidates(x, y, directTarget, srcUrl) {
  const hasCoords = typeof x === 'number' && typeof y === 'number' && !(x === 0 && y === 0 && (!directTarget || directTarget === document.body));
  const scoredByImg = new Map();

  const registerImg = (img, zRank, allowHidden) => {
    if (!img || !img.isConnected || img.tagName?.toLowerCase() !== 'img') return;
    if (typeof img.closest === 'function' && img.closest('#fvf-community-report-backdrop')) return;
    let score = hasCoords
      ? scoreCandidateImage(img, x, y, zRank, { allowHidden })
      : 100;
    if (!Number.isFinite(score) || score <= -500) return;

    const trackedId = elementToItemId.get(img);
    const trackedEntry = trackedId ? itemResults.get(trackedId) : null;
    if (trackedEntry && trackedEntry.modality === 'image') {
      score += 450; // Prefer thumbnails FvF actually classified
    }
    if (img.classList && img.classList.contains('ai-detected')) {
      score += 200;
    }

    const prev = scoredByImg.get(img);
    if (prev === undefined || score > prev) {
      scoredByImg.set(img, score);
    }
  };

  // Plan 2 (Universal Geometry & Card-Container Hit-Testing):
  // Test all FvF-tracked images and their tight media/video wrappers against (x, y),
  // even when covered by <video> or hidden/faded out during hover autoplay.
  if (hasCoords) {
    for (const [itemId, entry] of elementMap.entries()) {
      const res = itemResults.get(itemId);
      const isImageTracked = (res && res.modality === 'image') || pendingItemIds.has(itemId);
      if (!isImageTracked) continue;
      if (entry instanceof Set) {
        for (const el of entry) {
          if (el && el.tagName?.toLowerCase() === 'img') {
            registerImg(el, 0, true);
          }
        }
      } else if (entry && entry.tagName?.toLowerCase() === 'img') {
        registerImg(entry, 0, true);
      }
    }
  }

  // Visible DOM stack at (x, y) for unclassified (false negative) images
  let hitOverlaySurface = false;
  if (hasCoords && typeof document.elementsFromPoint === 'function') {
    let elements = [];
    try {
      elements = document.elementsFromPoint(x, y) || [];
    } catch (_) {}
    for (let i = 0; i < elements.length; i++) {
      const el = elements[i];
      if (!el || !el.isConnected) continue;
      const tag = el.tagName ? el.tagName.toLowerCase() : '';
      if (
        tag === 'video' ||
        tag === 'canvas' ||
        tag === 'ytd-video-preview' ||
        el.id === 'video-preview' ||
        el.id === 'mouseover-overlay'
      ) {
        hitOverlaySurface = true;
      }
      if (tag === 'img') {
        registerImg(el, i, false);
      } else if (el.querySelectorAll) {
        const imgs = el.querySelectorAll('img');
        for (let j = 0; j < imgs.length; j++) {
          const im = imgs[j];
          const r = getEffectiveImageHitRect(im);
          if (rectContainsOrNearPoint(r, x, y, 8)) {
            const isTight = typeof im.closest === 'function' && Boolean(im.closest(REPORT_TIGHT_MEDIA_SELECTOR));
            const allowHiddenImg = elementToItemId.has(im) || processedImages.has(im) || isTight;
            registerImg(im, i + 1, allowHiddenImg);
          }
        }
      }
    }
  }

  // Universal fallback: if an overlay (<video>, <canvas>, floating #video-preview) hid or detached
  // the underlying <img> from elementsFromPoint (e.g. display:none thumbnail), test all <img> bounds at (x, y).
  if (hasCoords && (hitOverlaySurface || scoredByImg.size === 0) && typeof document.querySelectorAll === 'function') {
    const allImgs = document.querySelectorAll('img');
    for (let i = 0; i < allImgs.length; i++) {
      const im = allImgs[i];
      if (!im || !im.isConnected || scoredByImg.has(im)) continue;
      const r = getEffectiveImageHitRect(im);
      if (rectContainsOrNearPoint(r, x, y, 8)) {
        registerImg(im, 4, true);
      }
    }
  }

  if (currentHoverEl && currentHoverEl.isConnected && currentHoverEl.tagName?.toLowerCase() === 'img') {
    const r = getEffectiveImageHitRect(currentHoverEl);
    if (!hasCoords || rectContainsOrNearPoint(r, x, y, 8)) {
      registerImg(currentHoverEl, 0, true);
    }
  }

  if (directTarget && directTarget.isConnected) {
    if (directTarget.tagName?.toLowerCase() === 'img') {
      registerImg(directTarget, 0, false);
    } else if (typeof directTarget.closest === 'function') {
      const card = directTarget.closest(REPORT_MEDIA_CARD_SELECTOR);
      if (card) {
        const imgs = card.querySelectorAll('img');
        for (let i = 0; i < imgs.length; i++) {
          const im = imgs[i];
          const r = getEffectiveImageHitRect(im);
          if (!hasCoords || rectContainsOrNearPoint(r, x, y, 8)) {
            registerImg(im, 2, elementToItemId.has(im) || processedImages.has(im));
          }
        }
      }
    }
  }

  if (scoredByImg.size === 0 && srcUrl) {
    const imgs = Array.from(document.querySelectorAll('img'));
    const match = imgs.find((im) => (im.currentSrc === srcUrl || im.src === srcUrl) && !isHoverPreviewOverlayImage(im));
    if (match) scoredByImg.set(match, 100);
  }

  const sorted = Array.from(scoredByImg.entries())
    .sort((a, b) => b[1] - a[1]);

  // Filter out hover-preview overlays whenever a real classified/static thumbnail exists
  const hasRealThumbnail = sorted.some(([im]) => !isHoverPreviewOverlayImage(im));
  const filtered = hasRealThumbnail
    ? sorted.filter(([im]) => !isHoverPreviewOverlayImage(im))
    : sorted;

  const deduped = [];
  const seenSrcs = new Set();
  for (const [img, score] of filtered) {
    const resolvedSrc = getResolvedReportImageSrc(img, srcUrl);
    if (!resolvedSrc || seenSrcs.has(resolvedSrc)) continue;
    seenSrcs.add(resolvedSrc);
    deduped.push({
      kind: 'image',
      el: img,
      src: resolvedSrc,
      score,
      summary: extractImageClassificationSummary(img, resolvedSrc)
    });
    if (deduped.length >= 3) break;
  }

  // Only keep multiple image candidates if they are distinct large overlapping images (avoid avatar+thumbnail clutter)
  if (deduped.length > 1) {
    const top = deduped[0];
    return [
      top,
      ...deduped.slice(1).filter((cand) => {
        const r = getEffectiveImageHitRect(cand.el);
        const minSide = r ? Math.min(r.width, r.height) : 0;
        return minSide >= 64 && cand.score >= top.score - 450;
      })
    ];
  }

  return deduped;
}

function getNormalizedTextFromElement(el) {
  if (!el) return '';
  const trackedId = elementToItemId.get(el);
  if (trackedId && textItemFullContent.has(trackedId)) {
    return textItemFullContent.get(trackedId) || '';
  }
  const normalized = typeof TU.normalizeElementText === 'function'
    ? TU.normalizeElementText(el)
    : String(el.textContent || '').replace(/\s+/g, ' ').trim();
  return normalized;
}

function findReportTextCandidates(x, y, directTarget) {
  const hasCoords = typeof x === 'number' && typeof y === 'number' && !(x === 0 && y === 0 && (!directTarget || directTarget === document.body));
  const candidates = [];
  const seenKeys = new Set();

  const pushTextCandidate = (text, el, itemIdOverride = null, score = 100) => {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (clean.length < 10) return;
    const key = clean.substring(0, 500);
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    const summary = extractTextClassificationSummary(el, key);
    const isClassified = summary.modelScore !== null || summary.wasFlagged;
    // Ignore tiny unclassified UI labels/timestamps unless user explicitly selected text or element is >= 20 chars
    if (!isClassified && itemIdOverride !== '__selection__' && clean.length < 20) return;
    candidates.push({
      kind: 'text',
      el: el || null,
      itemId: itemIdOverride === '__selection__' ? key : (itemIdOverride || (el && elementToItemId.get(el)) || key),
      text: clean,
      isClassified,
      isSelection: itemIdOverride === '__selection__',
      score: score + (isClassified ? 300 : 0) + (summary.wasFlagged ? 150 : 0),
      summary
    });
  };

  // 0. Active non-empty text selection by the user
  try {
    const sel = typeof window !== 'undefined' && typeof window.getSelection === 'function' ? window.getSelection() : null;
    const selStr = sel ? String(sel.toString() || '').trim() : '';
    if (selStr.length >= 10) {
      let anchorEl = sel.anchorNode ? (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement) : null;
      if (anchorEl && typeof anchorEl.closest === 'function' && anchorEl.closest('#fvf-community-report-backdrop')) {
        anchorEl = null;
      }
      if (anchorEl || selStr.length >= 20) {
        pushTextCandidate(selStr, anchorEl, '__selection__', 500);
      }
    }
  } catch (_) {}

  // 1. Tracked text elements whose bounding box contains (x, y)
  if (hasCoords) {
    for (const [itemId, entry] of elementMap.entries()) {
      const res = itemResults.get(itemId);
      const isTextTracked = (res && res.modality === 'text') || textItemFullContent.has(itemId);
      if (!isTextTracked) continue;
      const els = entry instanceof Set ? Array.from(entry) : [entry];
      let bestEl = null;
      let bestHitRank = 0;
      for (const el of els) {
        if (!el || !el.isConnected) continue;
        if (typeof el.closest === 'function' && el.closest('#fvf-community-report-backdrop')) continue;
        const containsDirect = Boolean(
          directTarget && (el === directTarget || (typeof el.contains === 'function' && el.contains(directTarget)))
        );
        const r = el.getBoundingClientRect();
        const exactHit = rectContainsOrNearPoint(r, x, y, 0);
        const nearHit = !exactHit && rectContainsOrNearPoint(r, x, y, 4);
        if (!containsDirect && !exactHit && !nearHit) continue;
        const rank = (containsDirect ? 4 : 0) + (exactHit ? 2 : 1);
        if (rank > bestHitRank) {
          bestHitRank = rank;
          bestEl = el;
          if (rank === 6) break;
        }
      }
      if (bestEl) {
        const elText = els.length > 1
          ? getNormalizedTextFromElement(bestEl)
          : (textItemFullContent.get(itemId) || getNormalizedTextFromElement(bestEl));
        pushTextCandidate(elText, bestEl, itemId, 420);
      }
    }
  }

  // 2. DOM elements at (x, y) (flagged text or standard text tags / comment blocks)
  let elements = [];
  if (hasCoords && typeof document.elementsFromPoint === 'function') {
    try {
      elements = document.elementsFromPoint(x, y) || [];
    } catch (_) {}
  }
  if (directTarget && !elements.includes(directTarget)) {
    elements.unshift(directTarget);
  }

  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (!el || !el.isConnected) continue;
    if (typeof el.closest === 'function' && el.closest('#fvf-community-report-backdrop')) continue;

    // Never extract random UI text when hovering a video preview overlay container
    if (typeof el.closest === 'function' && el.closest('#video-preview, ytd-video-preview, #mouseover-overlay')) {
      continue;
    }

    const flaggedAncestor = (el.classList && el.classList.contains('ai-detected-text'))
      ? el
      : (typeof el.closest === 'function' ? el.closest('.ai-detected-text') : null);
    if (flaggedAncestor) {
      const txt = getNormalizedTextFromElement(flaggedAncestor);
      pushTextCandidate(txt, flaggedAncestor, elementToItemId.get(flaggedAncestor) || null, 380 - i * 5);
      continue;
    }

    const tag = el.tagName ? el.tagName.toLowerCase() : '';
    if (typeof TU.isTextTagName === 'function' && TU.isTextTagName(tag)) {
      const txt = getNormalizedTextFromElement(el);
      pushTextCandidate(txt, el, elementToItemId.get(el) || null, 240 - i * 5);
      continue;
    }

    if (typeof el.closest === 'function') {
      const textAncestor = el.closest('p, li, pre, blockquote, h1, h2, h3, h4, h5, h6, [data-testid="tweetText"], shreddit-comment, ytd-comment-renderer, ytd-expander');
      if (textAncestor && !textAncestor.closest('#fvf-community-report-backdrop')) {
        const r = textAncestor.getBoundingClientRect();
        if (!hasCoords || rectContainsOrNearPoint(r, x, y, 4)) {
          const txt = getNormalizedTextFromElement(textAncestor);
          pushTextCandidate(txt, textAncestor, elementToItemId.get(textAncestor) || null, 220 - i * 5);
        }
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates.slice(0, 2);
}

const REPORT_ENCLOSING_CARD_SELECTOR = [
  'ytd-rich-item-renderer',
  'ytd-video-renderer',
  'ytd-compact-video-renderer',
  'ytd-grid-video-renderer',
  'ytd-reel-item-renderer',
  'ytd-playlist-panel-video-renderer',
  'yt-lockup-view-model',
  'article',
  'figure',
  '[role="article"]'
].join(', ');

function findEnclosingCardPrimaryImage(directTarget, x, y) {
  const hasCoords = typeof x === 'number' && typeof y === 'number' && !(x === 0 && y === 0);
  const probeNodes = [];
  if (directTarget && directTarget.isConnected) probeNodes.push(directTarget);
  if (hasCoords && typeof document.elementsFromPoint === 'function') {
    try {
      const stack = document.elementsFromPoint(x, y) || [];
      for (let i = 0; i < Math.min(stack.length, 8); i++) {
        if (stack[i] && !probeNodes.includes(stack[i])) probeNodes.push(stack[i]);
      }
    } catch (_) {}
  }

  let card = null;
  for (let i = 0; i < probeNodes.length; i++) {
    const node = probeNodes[i];
    if (!node || typeof node.closest !== 'function') continue;
    const found = node.closest(REPORT_ENCLOSING_CARD_SELECTOR);
    if (!found || found.closest('#fvf-community-report-backdrop')) continue;
    const cr = typeof found.getBoundingClientRect === 'function' ? found.getBoundingClientRect() : null;
    // Skip giant full-page <article> wrappers; only treat compact media cards as card-scoped
    if (cr && cr.width > 0 && cr.height > 0 && cr.height <= 950 && cr.width <= 1300) {
      card = found;
      break;
    }
  }
  if (!card || typeof card.querySelectorAll !== 'function') return null;

  const imgs = card.querySelectorAll('img');
  let best = null;
  let bestScore = -Infinity;

  for (let i = 0; i < imgs.length; i++) {
    const im = imgs[i];
    if (!im || !im.isConnected || isHoverPreviewOverlayImage(im)) continue;
    const r = getEffectiveImageHitRect(im);
    const w = (r && r.width > 0 ? r.width : 0) || im.naturalWidth || 0;
    const h = (r && r.height > 0 ? r.height : 0) || im.naturalHeight || 0;
    // Ignore tiny icons and channel avatars (<= 64px)
    if (w < 96 || h < 54) continue;

    if (hasCoords && r && r.width > 0 && r.height > 0) {
      const distY = Math.max(0, r.top - y, y - r.bottom);
      const distX = Math.max(0, r.left - x, x - r.right);
      if (distY > 360 || distX > 420) continue;
    }

    const resolvedSrc = getResolvedReportImageSrc(im, '');
    if (!resolvedSrc) continue;

    let score = Math.min(400, Math.round(Math.sqrt(w * h)));
    const trackedId = elementToItemId.get(im);
    if (trackedId && itemResults.get(trackedId)?.modality === 'image') score += 450;
    if (im.classList && im.classList.contains('ai-detected')) score += 200;
    if (processedImages.has(im)) score += 120;

    if (score > bestScore) {
      bestScore = score;
      best = {
        kind: 'image',
        el: im,
        src: resolvedSrc,
        score,
        summary: extractImageClassificationSummary(im, resolvedSrc)
      };
    }
  }

  return best;
}

function collectReportCandidates(x, y, directTarget, srcUrl) {
  const imageCandidates = findReportImageCandidates(x, y, directTarget, srcUrl);
  let textCandidates = findReportTextCandidates(x, y, directTarget);

  // Card-aware Slide 1: if the user right-clicked a video title / card footer (where the
  // browser context menu always opens cleanly), include the enclosing card's primary thumbnail
  // so Slide 1 lets them pick either the thumbnail or the text in one click.
  if (imageCandidates.length === 0) {
    const cardImage = findEnclosingCardPrimaryImage(directTarget, x, y);
    if (cardImage) {
      imageCandidates.push(cardImage);
    }
  }

  // If an image is available and the text is shorter than the global minTextLength filter
  // (and wasn't classified or explicitly highlighted), skip Slide 1 and go straight to the image.
  if (imageCandidates.length > 0 && textCandidates.length > 0) {
    const minLen = getMinTextLength();
    textCandidates = textCandidates.filter(
      (c) => c.isClassified || c.isSelection || (c.text && c.text.length >= minLen)
    );
  }

  // Merge keeping top distinct targets; when both image and text exist under the cursor,
  // both are returned so Slide 1 asks the user to clarify.
  const combined = [...imageCandidates, ...textCandidates];
  combined.sort((a, b) => b.score - a.score);
  return combined;
}

function extractClassificationSummaryFromResult(entry, wasFlagged, defaultModelId, defaultModelName) {
  let modelId = defaultModelId;
  let modelName = defaultModelName;
  let modelScore = null;

  if (entry && entry.ensembles && typeof entry.ensembles === 'object') {
    const entries = Object.entries(entry.ensembles);
    for (const [ensId, ensVal] of entries) {
      if (!ensVal || typeof ensVal.score !== 'number') continue;
      if (modelScore === null || ensVal.score > modelScore) {
        modelScore = ensVal.score;
        const clfs = ensVal.classifiers && typeof ensVal.classifiers === 'object'
          ? Object.entries(ensVal.classifiers)
          : [];
        if (clfs.length > 0) {
          const [bestCid, bestCInfo] = clfs[0];
          modelId = bestCid || ensId;
          modelName = bestCInfo?.model_name || bestCid || defaultModelName;
          if (typeof bestCInfo?.score === 'number') modelScore = bestCInfo.score;
        } else {
          modelId = ensId;
          modelName = ensVal.displayLabel || ensId;
        }
      }
    }
  }

  return { modelId, modelName, modelScore, wasFlagged };
}

function extractImageClassificationSummary(imgEl, srcUrl) {
  const itemId = (imgEl && elementToItemId.get(imgEl)) || (imgEl && (imgEl.dataset?.fvfOriginalSrc || imgEl.currentSrc || imgEl.src)) || srcUrl || '';
  const entry = itemId ? itemResults.get(itemId) : null;
  const wasFlagged = Boolean(imgEl && imgEl.classList && imgEl.classList.contains('ai-detected'));
  return extractClassificationSummaryFromResult(entry, wasFlagged, 'fvf_heimdall04_b', 'FvF Heimdall');
}

function extractTextClassificationSummary(textEl, itemIdFallback) {
  const itemId = (textEl && elementToItemId.get(textEl)) || itemIdFallback || '';
  const entry = itemId ? itemResults.get(itemId) : null;
  const wasFlagged = Boolean(textEl && textEl.classList && textEl.classList.contains('ai-detected-text'));
  return extractClassificationSummaryFromResult(entry, wasFlagged, 'fvf_mimir_03_b', 'FvF Mimir');
}

function tryExtractCleanCanvasJpegDataUrl(imgEl, maxDim = 1024, quality = 0.92) {
  if (!imgEl || typeof document === 'undefined') return null;
  try {
    const natW = imgEl.naturalWidth || imgEl.width || 0;
    const natH = imgEl.naturalHeight || imgEl.height || 0;
    if (natW < 32 || natH < 32) return null;
    let w = natW;
    let h = natH;
    if (w > maxDim || h > maxDim) {
      if (w >= h) {
        h = Math.max(1, Math.round((h * maxDim) / w));
        w = maxDim;
      } else {
        w = Math.max(1, Math.round((w * maxDim) / h));
        h = maxDim;
      }
    }
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(imgEl, 0, 0, w, h);
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    canvas.width = 0;
    canvas.height = 0;
    return dataUrl && dataUrl.startsWith('data:image/jpeg;base64,') ? dataUrl : null;
  } catch (_) {
    return null;
  }
}

async function openCommunityReportModal(srcUrl) {
  const existing = document.getElementById('fvf-community-report-backdrop');
  if (existing) existing.remove();

  const effectivePoint = lastContextMenuPoint
    || (lastRightPointerDown && (Date.now() - lastRightPointerDown.at < 10000) ? lastRightPointerDown : null)
    || (lastPointerState ? { x: lastPointerState.clientX, y: lastPointerState.clientY } : null);
  const effectiveTarget = lastContextMenuTarget
    || (lastRightPointerDown ? lastRightPointerDown.target : null)
    || (lastPointerState ? lastPointerState.target : null);

  let candidates = effectivePoint
    ? collectReportCandidates(effectivePoint.x, effectivePoint.y, effectiveTarget, srcUrl)
    : [];
  if (candidates.length === 0 && Array.isArray(lastContextMenuCandidates) && lastContextMenuCandidates.length > 0) {
    candidates = lastContextMenuCandidates.filter((c) => !c.el || c.el.isConnected);
  }
  if (candidates.length === 0) {
    const fallbackImg = findReportTargetImageElement(srcUrl);
    const fallbackSrc = fallbackImg ? getResolvedReportImageSrc(fallbackImg, srcUrl) : (srcUrl || '');
    if (fallbackSrc) {
      candidates = [{
        kind: 'image',
        el: fallbackImg,
        src: fallbackSrc,
        score: 100,
        summary: extractImageClassificationSummary(fallbackImg, fallbackSrc)
      }];
    }
  } else if (srcUrl && !candidates.some((c) => c.kind === 'image')) {
    const imgs = Array.from(document.querySelectorAll('img'));
    const match = imgs.find((im) => (im.currentSrc === srcUrl || im.src === srcUrl) && !isHoverPreviewOverlayImage(im));
    if (match) {
      const resolved = getResolvedReportImageSrc(match, srcUrl);
      candidates.unshift({
        kind: 'image',
        el: match,
        src: resolved,
        score: 100,
        summary: extractImageClassificationSummary(match, resolved)
      });
    }
  }

  const backdrop = document.createElement('div');
  backdrop.id = 'fvf-community-report-backdrop';
  backdrop.className = 'fvf-report-modal-backdrop';

  const modal = document.createElement('div');
  modal.className = 'fvf-report-modal';
  modal.innerHTML = `
    <div class="fvf-report-header">
      <div class="fvf-report-header-left">
        <button type="button" class="fvf-report-back" id="fvf-report-back-btn" hidden>← Back</button>
        <h3 class="fvf-report-title" id="fvf-report-title-el">Report Incorrect Classification</h3>
      </div>
      <button type="button" class="fvf-report-close" id="fvf-report-close-btn" aria-label="Close">✕</button>
    </div>
    <div id="fvf-report-body"></div>
  `;
  backdrop.appendChild(modal);
  document.documentElement.appendChild(backdrop);

  const titleEl = modal.querySelector('#fvf-report-title-el');
  const backBtn = modal.querySelector('#fvf-report-back-btn');
  const bodyEl = modal.querySelector('#fvf-report-body');

  let activeProgressListener = null;
  let activeProgressTimer = null;
  let autoCloseTimer = null;
  let renderSeq = 0;

  const clearTimersAndListeners = () => {
    if (autoCloseTimer) {
      clearTimeout(autoCloseTimer);
      autoCloseTimer = null;
    }
    if (activeProgressTimer) {
      clearInterval(activeProgressTimer);
      activeProgressTimer = null;
    }
    if (activeProgressListener && ext.runtime && ext.runtime.onMessage && ext.runtime.onMessage.removeListener) {
      try { ext.runtime.onMessage.removeListener(activeProgressListener); } catch (_) {}
      activeProgressListener = null;
    }
  };

  const closeModal = () => {
    clearTimersAndListeners();
    document.removeEventListener('keydown', onKeyDown, true);
    backdrop.remove();
  };
  const onKeyDown = (e) => {
    if (e.key === 'Escape' && !backdrop.classList.contains('is-minimized')) {
      e.preventDefault();
      e.stopPropagation();
      closeModal();
    }
  };
  document.addEventListener('keydown', onKeyDown, true);
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop && !backdrop.classList.contains('is-minimized')) closeModal();
  });
  modal.querySelector('#fvf-report-close-btn')?.addEventListener('click', closeModal);

  const showCenterMessage = (text, withOptionsActions = false) => {
    bodyEl.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = 'fvf-report-center-state';
    const msg = document.createElement('p');
    msg.style.margin = '0';
    msg.style.color = '#e2e8f0';
    msg.textContent = text;
    wrap.appendChild(msg);
    if (withOptionsActions) {
      const btnRow = document.createElement('div');
      btnRow.className = 'fvf-report-actions';
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'fvf-report-btn-secondary';
      cancelBtn.textContent = 'Close';
      cancelBtn.addEventListener('click', closeModal);
      const optsBtn = document.createElement('button');
      optsBtn.type = 'button';
      optsBtn.className = 'fvf-report-btn-primary';
      optsBtn.textContent = 'Open Fire vs Fire Options';
      optsBtn.addEventListener('click', () => {
        ext.runtime.sendMessage({ type: 'OPEN_OPTIONS_FULLPAGE' }).catch(() => {});
        closeModal();
      });
      btnRow.appendChild(cancelBtn);
      btnRow.appendChild(optsBtn);
      wrap.appendChild(btnRow);
    }
    bodyEl.appendChild(wrap);
  };

  if (candidates.length === 0) {
    showCenterMessage('Could not locate an image or text element under the cursor to report.');
    return;
  }

  const prepareCandidate = async (cand) => {
    if (cand._prep && cand._prep.ok) return cand._prep;
    if (cand.kind === 'text') {
      const prep = await ext.runtime.sendMessage({
        type: 'PREPARE_COMMUNITY_REPORT_TEXT',
        text: cand.text
      });
      if (prep && prep.ok) cand._prep = prep;
      return prep;
    }

    let candidateSrc = cand.src;
    if (candidateSrc.startsWith('blob:') && cand.el) {
      const fallbackUrl = tryExtractCleanCanvasJpegDataUrl(cand.el, 1024, 0.92);
      if (fallbackUrl) candidateSrc = fallbackUrl;
    }
    let prep = await ext.runtime.sendMessage({
      type: 'PREPARE_COMMUNITY_REPORT_IMAGE',
      srcUrl: candidateSrc
    });
    if ((!prep || !prep.ok) && cand.el && !candidateSrc.startsWith('data:')) {
      const fallbackUrl = tryExtractCleanCanvasJpegDataUrl(cand.el, 1024, 0.92);
      if (fallbackUrl) {
        try {
          prep = await ext.runtime.sendMessage({
            type: 'PREPARE_COMMUNITY_REPORT_IMAGE',
            srcUrl: fallbackUrl
          });
        } catch (_) {}
      }
    }
    if (prep && prep.ok) cand._prep = prep;
    return prep;
  };

  const formatCandidateStateLabel = (summary) => {
    if (!summary) return 'Unclassified';
    if (summary.wasFlagged) {
      const pct = typeof summary.modelScore === 'number' ? ` (${Math.round(summary.modelScore * 100)}%)` : '';
      return `Flagged AI${pct}`;
    }
    if (typeof summary.modelScore === 'number') {
      return `Classified authentic (${Math.round(summary.modelScore * 100)}%)`;
    }
    return 'Unclassified';
  };

  const showClarificationSlide = () => {
    const seq = ++renderSeq;
    clearTimersAndListeners();
    if (seq !== renderSeq || !backdrop.isConnected) return;

    titleEl.textContent = 'Select Element to Report';
    backBtn.hidden = true;
    backBtn.onclick = null;
    bodyEl.innerHTML = '';

    const wrap = document.createElement('div');
    wrap.className = 'fvf-report-picker-wrap';

    const sub = document.createElement('p');
    sub.className = 'fvf-report-picker-subtitle';
    sub.textContent = 'Multiple elements were detected under your cursor. Choose which one you want to report:';
    wrap.appendChild(sub);

    const visibleClarifyCandidates = candidates.slice(0, 6);
    if (visibleClarifyCandidates.length >= 4) {
      modal.classList.add('is-picker-multirow');
    }
    const list = document.createElement('div');
    list.className = 'fvf-report-picker-list';
    list.dataset.count = String(visibleClarifyCandidates.length);

    visibleClarifyCandidates.forEach((cand) => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'fvf-report-picker-card';

      const head = document.createElement('div');
      head.className = 'fvf-report-picker-head';

      const pill = document.createElement('span');
      pill.className = `fvf-report-modality-pill ${cand.kind === 'text' ? 'is-text' : ''}`;
      pill.textContent = cand.kind === 'text' ? 'Text' : 'Image';

      const state = document.createElement('span');
      state.className = `fvf-report-picker-state ${cand.summary?.wasFlagged ? 'is-flagged' : ''}`;
      state.textContent = formatCandidateStateLabel(cand.summary);

      head.appendChild(pill);
      head.appendChild(state);

      const previewBody = document.createElement('div');
      previewBody.className = 'fvf-report-picker-body';

      if (cand.kind === 'image') {
        const img = document.createElement('img');
        img.className = 'fvf-report-picker-thumb';
        img.src = cand.src;
        img.alt = 'Candidate image';
        previewBody.appendChild(img);
      } else {
        const snippet = document.createElement('div');
        snippet.className = 'fvf-report-picker-snippet';
        snippet.textContent = cand.text;
        previewBody.appendChild(snippet);
      }

      card.appendChild(head);
      card.appendChild(previewBody);
      card.addEventListener('click', () => {
        showReportSlide(cand, true);
      });
      list.appendChild(card);
    });

    wrap.appendChild(list);
    bodyEl.appendChild(wrap);
  };

  const showReportSlide = async (cand, fromPicker = false) => {
    const seq = ++renderSeq;
    clearTimersAndListeners();
    titleEl.textContent = 'Report Incorrect Classification';
    backBtn.hidden = !fromPicker;
    backBtn.onclick = fromPicker ? () => showClarificationSlide() : null;

    showCenterMessage(cand.kind === 'text' ? 'Preparing text…' : 'Loading image…');

    let prep = null;
    try {
      prep = await prepareCandidate(cand);
    } catch (err) {
      if (seq !== renderSeq || !backdrop.isConnected) return;
      showCenterMessage(`Error preparing ${cand.kind}: ${err?.message || err}`);
      return;
    }
    if (seq !== renderSeq || !backdrop.isConnected) return;

    if (!prep || !prep.ok) {
      showCenterMessage(`Failed to prepare ${cand.kind}: ${prep?.error || 'Unknown error'}`);
      return;
    }

    if (!prep.hasToken || !prep.username) {
      showCenterMessage(
        'Link and verify your Hugging Face account in Fire vs Fire Options before submitting non-anonymous community reports.',
        true
      );
      return;
    }

    const hfRepoUrl = prep.hfRepoUrl || 'https://huggingface.co/datasets/LuckyCow/fvf-community-reports';
    const summary = cand.summary || (cand.kind === 'text'
      ? { modelId: 'fvf_mimir_03_b', modelName: 'FvF Mimir', modelScore: null, wasFlagged: false }
      : { modelId: 'fvf_heimdall04_b', modelName: 'FvF Heimdall', modelScore: null, wasFlagged: false });

    bodyEl.innerHTML = '';

    const mainRow = document.createElement('div');
    mainRow.className = 'fvf-report-main-row';

    const previewWrap = document.createElement('div');
    previewWrap.className = 'fvf-report-preview-wrap';

    if (cand.kind === 'text') {
      const box = document.createElement('div');
      box.className = 'fvf-report-preview-text-box';

      const meta = document.createElement('div');
      meta.className = 'fvf-report-preview-meta';
      const pill = document.createElement('span');
      pill.className = 'fvf-report-modality-pill is-text';
      pill.textContent = 'Text';
      const metaRight = document.createElement('span');
      metaRight.textContent = `${prep.charLength} chars · ${formatCandidateStateLabel(summary)}`;
      meta.appendChild(pill);
      meta.appendChild(metaRight);

      const textEl = document.createElement('div');
      textEl.className = 'fvf-report-preview-text';
      textEl.textContent = prep.text;

      box.appendChild(meta);
      box.appendChild(textEl);
      previewWrap.appendChild(box);
    } else {
      const previewImg = document.createElement('img');
      previewImg.className = 'fvf-report-preview-img';
      previewImg.src = prep.sanitizedDataUrl;
      previewImg.alt = 'Image preview';
      previewWrap.appendChild(previewImg);
    }

    const choiceCol = document.createElement('div');
    choiceCol.className = 'fvf-report-choice-col';

    const aiBtn = document.createElement('button');
    aiBtn.type = 'button';
    aiBtn.className = 'fvf-report-choice-btn is-ai';
    aiBtn.textContent = 'I think this is AI generated';

    const authBtn = document.createElement('button');
    authBtn.type = 'button';
    authBtn.className = 'fvf-report-choice-btn is-authentic';
    authBtn.textContent = 'I think this is authentic';

    choiceCol.appendChild(aiBtn);
    choiceCol.appendChild(authBtn);

    const minThankYou = document.createElement('div');
    minThankYou.className = 'fvf-report-min-thankyou';
    minThankYou.hidden = true;
    const minThankTitle = document.createElement('div');
    minThankTitle.className = 'fvf-report-thankyou-title';
    minThankTitle.textContent = 'Thank you!';
    const minThankSub = document.createElement('div');
    minThankSub.className = 'fvf-report-thankyou-sub';
    minThankSub.textContent = 'Uploading report…';
    minThankYou.appendChild(minThankTitle);
    minThankYou.appendChild(minThankSub);
    choiceCol.appendChild(minThankYou);

    mainRow.appendChild(previewWrap);
    mainRow.appendChild(choiceCol);

    const progressWrap = document.createElement('div');
    progressWrap.className = 'fvf-report-progress-wrap';
    progressWrap.hidden = true;

    const progressBar = document.createElement('div');
    progressBar.className = 'fvf-report-progress-bar';
    const progressFill = document.createElement('div');
    progressFill.className = 'fvf-report-progress-fill';
    progressFill.style.width = '0%';
    progressBar.appendChild(progressFill);

    const progressText = document.createElement('div');
    progressText.className = 'fvf-report-progress-text';

    progressWrap.appendChild(progressBar);
    progressWrap.appendChild(progressText);

    const footer = document.createElement('div');
    footer.className = 'fvf-report-footer';
    footer.appendChild(document.createTextNode(`Submitting as @${prep.username} to `));
    const repoLink = document.createElement('a');
    repoLink.href = hfRepoUrl;
    repoLink.target = '_blank';
    repoLink.rel = 'noopener noreferrer';
    repoLink.textContent = hfRepoUrl;
    footer.appendChild(repoLink);

    let currentPct = 0;
    const setProgress = (pct) => {
      const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
      if (clamped > currentPct) currentPct = clamped;
      progressFill.style.width = `${currentPct}%`;
    };

    const startSubmit = async (reportedLabel) => {
      aiBtn.disabled = true;
      authBtn.disabled = true;
      aiBtn.hidden = true;
      authBtn.hidden = true;
      backBtn.hidden = true;
      minThankYou.hidden = false;
      minThankTitle.textContent = 'Thank you!';
      minThankSub.textContent = 'Uploading report…';

      backdrop.classList.add('is-minimized');
      modal.classList.add('is-minimized');
      footer.hidden = true;

      currentPct = 0;
      progressFill.style.width = '0%';
      progressWrap.hidden = false;
      progressText.hidden = true;
      progressText.textContent = '';

      const reportId = `report_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      setProgress(8);

      if (activeProgressListener && ext.runtime?.onMessage?.removeListener) {
        try { ext.runtime.onMessage.removeListener(activeProgressListener); } catch (_) {}
      }
      if (ext.runtime?.onMessage?.addListener) {
        activeProgressListener = (msg) => {
          if (msg && msg.type === 'COMMUNITY_REPORT_PROGRESS' && msg.reportId === reportId) {
            setProgress(msg.percent);
          }
        };
        ext.runtime.onMessage.addListener(activeProgressListener);
      }

      if (activeProgressTimer) clearInterval(activeProgressTimer);
      activeProgressTimer = setInterval(() => {
        if (currentPct < 88) {
          setProgress(Math.min(88, currentPct + 2));
        }
      }, 250);

      const restoreOnError = (errMsg) => {
        backdrop.classList.remove('is-minimized');
        modal.classList.remove('is-minimized');
        footer.hidden = false;
        backBtn.hidden = !fromPicker;
        minThankYou.hidden = true;
        aiBtn.hidden = false;
        authBtn.hidden = false;
        aiBtn.disabled = false;
        authBtn.disabled = false;
        progressText.hidden = false;
        progressText.style.color = '#f87171';
        progressText.textContent = errMsg;
      };

      try {
        const reportPayload = cand.kind === 'text'
          ? {
              modality: 'text',
              text: prep.text,
              reportedLabel,
              modelId: summary.modelId,
              modelScore: summary.modelScore
            }
          : {
              modality: 'image',
              sanitizedDataUrl: prep.sanitizedDataUrl,
              width: prep.width,
              height: prep.height,
              reportedLabel,
              modelId: summary.modelId,
              modelScore: summary.modelScore
            };

        const res = await ext.runtime.sendMessage({
          type: 'SUBMIT_COMMUNITY_REPORT',
          reportId,
          report: reportPayload
        });
        if (activeProgressTimer) {
          clearInterval(activeProgressTimer);
          activeProgressTimer = null;
        }
        if (res && res.ok) {
          try {
            const cacheEntry = applyReportedFlagOnPage(cand, reportedLabel, prep);
            if (cacheEntry) {
              ext.runtime.sendMessage({
                type: 'CACHE_REPORTED_CLASSIFICATIONS',
                items: [cacheEntry]
              }).catch(() => {});
            }
          } catch (_) {}
        }
        if (!backdrop.isConnected) return;
        if (res && res.ok) {
          setProgress(100);
          minThankSub.textContent = 'Upload complete';

          modal.classList.remove('fvf-report-thankyou-flash');
          void modal.offsetWidth;
          modal.classList.add('fvf-report-thankyou-flash');

          autoCloseTimer = setTimeout(() => {
            autoCloseTimer = null;
            if (backdrop.isConnected) closeModal();
          }, 500);
        } else {
          restoreOnError(res?.error || 'Upload failed.');
        }
      } catch (err) {
        if (activeProgressTimer) {
          clearInterval(activeProgressTimer);
          activeProgressTimer = null;
        }
        if (!backdrop.isConnected) return;
        restoreOnError(err?.message || 'Upload error.');
      }
    };

    aiBtn.addEventListener('click', () => startSubmit(1));
    authBtn.addEventListener('click', () => startSubmit(0));

    bodyEl.appendChild(mainRow);
    bodyEl.appendChild(progressWrap);
    bodyEl.appendChild(footer);
  };

  if (candidates.length > 1) {
    showClarificationSlide();
  } else {
    showReportSlide(candidates[0], false);
  }
}

}
