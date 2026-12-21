// ============================================================================
// DYNAMIC BASE CLASSIFIER SOURCE FETCHER
// ============================================================================

let latestBaseClassifierSource = '';

const PY_KEYWORDS = new Set([
  'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break',
  'class', 'continue', 'def', 'del', 'elif', 'else', 'except', 'finally',
  'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda', 'nonlocal',
  'not', 'or', 'pass', 'raise', 'return', 'try', 'while', 'with', 'yield'
]);

const PY_BUILTINS_AND_TYPES = new Set([
  'ABC', 'Any', 'Callable', 'Dict', 'Exception', 'ImportError', 'List',
  'Optional', 'Path', 'Set', 'Tuple', 'TypeError', 'Union', 'ValueError',
  'bool', 'dict', 'enumerate', 'float', 'getattr', 'hasattr', 'int',
  'isinstance', 'len', 'list', 'max', 'min', 'print', 'range', 'round',
  'set', 'str', 'super', 'tuple', 'type', 'zip'
]);

function escapeHtmlForCode(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function highlightPythonCode(source) {
  const normalized = String(source || '').replace(/\r\n?/g, '\n');
  const lines = [[]];
  const pushSpan = (cls, text) => {
    const parts = text.split('\n');
    for (let i = 0; i < parts.length; i += 1) {
      if (i > 0) lines.push([]);
      if (parts[i]) {
        const escaped = escapeHtmlForCode(parts[i]);
        lines[lines.length - 1].push(cls ? `<span class="${cls}">${escaped}</span>` : escaped);
      }
    }
  };

  // Single-pass Python tokenizer covering docstrings, strings, comments, decorators, numbers, identifiers, and operators.
  const tokenRe = /(#[^\n]*)|((?:[furbFURB]{0,2})(?:"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'))|(@[A-Za-z_][A-Za-z0-9_.]*)|(\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|(\b[A-Za-z_][A-Za-z0-9_]*\b)|(->|==|!=|<=|>=|:=|\*\*|\/\/|[()[\]{}.,:;=+\-*/%&|^~<>!@])|(\s+)/g;

  let lastIdx = 0;
  let expectDefName = null;
  let match;
  while ((match = tokenRe.exec(normalized)) !== null) {
    if (match.index > lastIdx) {
      pushSpan('', normalized.slice(lastIdx, match.index));
    }
    lastIdx = tokenRe.lastIndex;

    const [, comment, strLit, decorator, numLit, ident, op, ws] = match;
    if (ws) {
      pushSpan('', ws);
      continue;
    }
    if (comment) {
      pushSpan('py-tok-com', comment);
      expectDefName = null;
    } else if (strLit) {
      pushSpan('py-tok-str', strLit);
      expectDefName = null;
    } else if (decorator) {
      pushSpan('py-tok-dec', decorator);
      expectDefName = null;
    } else if (numLit) {
      pushSpan('py-tok-num', numLit);
      expectDefName = null;
    } else if (ident) {
      if (expectDefName) {
        pushSpan(expectDefName === 'class' ? 'py-tok-cls' : 'py-tok-fn', ident);
        expectDefName = null;
      } else if (ident === 'True' || ident === 'False' || ident === 'None') {
        pushSpan('py-tok-num', ident);
      } else if (PY_KEYWORDS.has(ident)) {
        pushSpan('py-tok-kw', ident);
        if (ident === 'def' || ident === 'class') {
          expectDefName = ident;
        }
      } else if (ident === 'self' || ident === 'cls') {
        pushSpan('py-tok-self', ident);
      } else if (PY_BUILTINS_AND_TYPES.has(ident)) {
        pushSpan('py-tok-type', ident);
      } else {
        // Peek ahead for call syntax `foo(...)`
        const rest = normalized.slice(lastIdx);
        if (/^\s*\(/.test(rest)) {
          pushSpan('py-tok-fn', ident);
        } else {
          pushSpan('', ident);
        }
      }
    } else if (op) {
      pushSpan('py-tok-op', op);
      if (op !== '.') expectDefName = null;
    }
  }
  if (lastIdx < normalized.length) {
    pushSpan('', normalized.slice(lastIdx));
  }

  return lines
    .map((chunks, idx) => `<span class="py-code-line"><span class="py-ln">${idx + 1}</span><span class="py-lc">${chunks.join('') || ' '}</span></span>`)
    .join('');
}

function renderBaseClassifierCode(codeEl, sourceText) {
  if (!codeEl || !sourceText) return;
  latestBaseClassifierSource = String(sourceText).replace(/\r\n?/g, '\n');
  codeEl.innerHTML = highlightPythonCode(latestBaseClassifierSource);
}

function bindBaseClassifierCopyButton() {
  const copyBtn = document.getElementById('copy-base-classifier-btn');
  if (!copyBtn || copyBtn.dataset.bound === '1') return;
  copyBtn.dataset.bound = '1';
  const defaultLabel = copyBtn.textContent || 'Copy BaseClassifier Code';
  copyBtn.addEventListener('click', async () => {
    const codeEl = document.getElementById('base-classifier-code') || document.querySelector('.byo-classifier-card pre code');
    const raw = latestBaseClassifierSource || (codeEl ? codeEl.textContent : '');
    if (!raw) return;
    try {
      await navigator.clipboard.writeText(raw);
      copyBtn.textContent = 'Copied!';
      setTimeout(() => { copyBtn.textContent = defaultLabel; }, 1500);
    } catch (_) {}
  });
}

async function loadBaseClassifierCode() {
  const codeEl = document.getElementById('base-classifier-code') || document.querySelector('.byo-classifier-card pre code');
  if (!codeEl) return;
  bindBaseClassifierCopyButton();
  renderBaseClassifierCode(codeEl, codeEl.textContent || '');
  const urls = [
    'https://raw.githubusercontent.com/LuckyCowMoo/Fire-vs-Fire/FVF-clean/native/classifiers/base_classifier.py',
    'https://raw.githubusercontent.com/LuckyCowMoo/Fire-vs-Fire/main/native/classifiers/base_classifier.py',
    '../native/classifiers/base_classifier.py'
  ];
  for (const url of urls) {
    try {
      const resp = await fetch(`${url}?_t=${Date.now()}`, { cache: 'no-store' });
      if (resp && resp.ok) {
        const text = await resp.text();
        if (text && text.trim().length > 50) {
          renderBaseClassifierCode(codeEl, text);
          return;
        }
      }
    } catch (_) {}
  }
}

// Call on startup
loadBaseClassifierCode().catch(() => {});
/**
 * Fire vs Fire — Interactive Onboarding & Model Hub
 * Connects seamlessly to the Browser Extension & Local Native Host (V2)
 */

const ext = typeof browser !== 'undefined' ? browser : (typeof chrome !== 'undefined' ? chrome : null);

const RAW_GITHUB_CATALOG_URL =
  'https://raw.githubusercontent.com/LuckyCowMoo/Fire-vs-Fire/FVF-clean/native/official_models.json';

// Embedded Fallback Catalog: Guarantees full UI works immediately offline or on file:/// URLs
const FALLBACK_CATALOG = {
  catalog_version: 2,
  repository: 'LuckyCowMoo/Fire-vs-Fire',
  branch: 'main',
  author: 'LuckyCowMoo',
  updated_at: '2026-11-08T21:30:00Z',
  models: [
    {
      id: 'fvf_heimdall02',
      name: 'FvF Heimdall 2',
      version: '2.1.0',
      modality: 'image',
      status: 'available',
      recommended: false,
      is_ai_detector: true,
      category_name: 'FvF Heimdall 2',
      label: 'AI generated',
      default_threshold: 0.75,
      default_color: '#FF4D1C',
      size_mb: 93.8,
      download_size: '94 MB',
      ram_size: '1.2 GB VRAM / RAM',
      tagline: 'local AI Image classifier',
      description: 'Our flagship first-party AI image classifier.'
    },
    {
      id: 'fvf_heimdall03',
      name: 'FvF Heimdall 3',
      version: '3.0.0-preview',
      modality: 'image',
      status: 'available',
      recommended: false,
      is_ai_detector: true,
      category_name: 'FvF Heimdall 3',
      label: 'AI generated',
      default_threshold: 0.75,
      default_color: '#FF2E00',
      size_mb: 101.2,
      download_size: '101 MB',
      ram_size: '1.5 GB VRAM / RAM',
      tagline: '24-Ch FFT + ForensicNeXt Image Classifier',
      description: 'Next-gen 24-channel FFT & ForensicNeXt AI image classifier with ConvNeXt-V2 Base.'
    },
    {
      id: 'fvf_heimdall04_b',
      name: 'FvF Heimdall 4.3',
      version: '4.3.0',
      modality: 'image',
      status: 'available',
      recommended: true,
      is_ai_detector: true,
      category_name: 'FvF Heimdall 4.3',
      label: 'AI generated',
      default_threshold: 0.75,
      default_color: '#FF0055',
      size_mb: 116.2,
      download_size: '116 MB',
      ram_size: '1.2 GB VRAM / RAM',
      tagline: 'Calibrated Anti-False-Positive AI Detector',
      description: 'FvF Heimdall 4.3 (v4.3.0, Epoch 13) trained with Wild-Web CDN distortion invariance and 590 community misclassification reports.'
    },
    {
      id: 'res_net50_spider',
      name: 'FvF Spider',
      version: '1.0.0',
      modality: 'image',
      status: 'available',
      is_ai_detector: false,
      category_name: 'FvF Spider',
      label: 'Spider',
      default_threshold: 0.75,
      default_color: '#FFB020',
      size_mb: 22.6,
      download_size: '23 MB',
      ram_size: '450 MB VRAM / RAM',
      tagline: 'Detects spiders',
      description: 'Detects real and illustrated spiders on web pages.'
    },
    {
      id: 'fvf_mimir_03_b',
      name: 'FvF Mímir 3',
      version: '3.0.0',
      modality: 'text',
      status: 'available',
      recommended: true,
      is_ai_detector: true,
      category_name: 'FvF Mímir 3',
      label: 'AI text',
      default_threshold: 0.5,
      default_color: '#FF6218',
      download_size: '260 MB',
      ram_size: '380 MB RAM',
      tagline: 'Unified Multi-LLM Generalist AI Text Classifier',
      description: 'Single unified neural head combining ELECTRA-base, debiased distilgpt2 curvature, and normalized stylometrics with AFPL calibration.'
    },
    {
      id: 'fvf_mimir_02',
      name: 'FvF Mímir 2',
      version: '2.2.0',
      modality: 'text',
      status: 'available',
      recommended: false,
      is_ai_detector: true,
      category_name: 'FvF Mímir 2',
      label: 'AI text',
      default_threshold: 0.75,
      default_color: '#FF6218',
      download_size: '167 MB',
      ram_size: '420 MB RAM',
      tagline: 'Hardware-Accelerated Dual-Channel AI Text Classifier',
      description: 'Dual-channel AI text detector combining a calibrated DistilRoBERTa-AFPL encoder with Causal LM perplexity curvature and length-normalized Mindner stylometrics.'
    },
    {
      id: 'fvf_huginn_01',
      name: 'FvF Huginn 1',
      version: '1.0.0-preview',
      modality: 'video',
      status: 'coming_soon',
      recommended: true,
      is_ai_detector: true,
      special_badge: 'Coming Soon',
      category_name: 'FvF Huginn 1',
      label: 'AI video',
      default_threshold: 0.75,
      default_color: '#FF4D1C',
      download_size: '520 MB',
      ram_size: '1.5 GB VRAM / RAM',
      tagline: 'Local AI Video Classifier',
      description: 'Analyzes video streams for temporal flicker and deepfakes.'
    },
    {
      id: 'fvf_bragi_01',
      name: 'FvF Bragi 1',
      version: '1.0.0-preview',
      modality: 'audio',
      status: 'coming_soon',
      recommended: true,
      is_ai_detector: true,
      special_badge: 'Coming Soon',
      category_name: 'FvF Bragi 1',
      label: 'AI audio',
      default_threshold: 0.75,
      default_color: '#FF4D1C',
      download_size: '210 MB',
      ram_size: '600 MB RAM',
      tagline: 'Voice Clone & Synthetic Audio Detector',
      description: 'Detects synthetic speech, voice cloning, and AI audio.'
    }
  ]
};

// ============================================================================
// STATE
// ============================================================================

let currentScreen = 1;
let extensionConnected = false;
let nativeHostConnected = false;
let officialCatalog = FALLBACK_CATALOG;
let installedModels = new Set();
let activeDownloads = new Set();
let activeHolds = new Set();

// ============================================================================
// EXTENSION BRIDGE (Supports Direct Extension Context + GitHub Pages postMessage)
// ============================================================================

const pendingBridgeCalls = new Map();

window.addEventListener('message', (event) => {
  if (event.source !== window) return;
  const data = event.data;
  if (!data || data.source !== 'fvf-extension-bridge') return;

  if (data.type === 'ONBOARDING_DOWNLOAD_PROGRESS' && data.payload) {
    handleDownloadProgressEvent(data.payload);
    return;
  }

  if (data.type === 'IMAGE_LIBRARY_PROGRESS' && data.payload) {
    handleImageLibraryProgressEvent(data.payload);
    return;
  }

  if (data.requestId && pendingBridgeCalls.has(data.requestId)) {
    const { resolve, timer } = pendingBridgeCalls.get(data.requestId);
    clearTimeout(timer);
    pendingBridgeCalls.delete(data.requestId);
    resolve(data.response);
  }
});

if (ext && ext.runtime && ext.runtime.onMessage) {
  try {
    ext.runtime.onMessage.addListener((msg) => {
      if (msg && msg.type === 'ONBOARDING_DOWNLOAD_PROGRESS' && msg.payload) {
        handleDownloadProgressEvent(msg.payload);
      } else if (msg && msg.type === 'IMAGE_LIBRARY_PROGRESS' && msg.payload) {
        handleImageLibraryProgressEvent(msg.payload);
      }
    });
  } catch (_) {}
}

function sendBridgeMessage(action, payload = {}, timeoutMs = 10000) {
  const hasFirefoxApi =
    typeof browser !== 'undefined' &&
    browser.runtime &&
    browser.runtime.id &&
    typeof browser.runtime.sendMessage === 'function';
  if (hasFirefoxApi) {
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve({ ok: false, error: 'Extension bridge timeout' });
        }
      }, timeoutMs);
      try {
        Promise.resolve(browser.runtime.sendMessage(Object.assign({}, payload, { type: action })))
          .then((resp) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(resp || { ok: true });
          })
          .catch((err) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({ ok: false, error: err?.message || String(err) });
          });
      } catch (err) {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve({ ok: false, error: err?.message || String(err) });
        }
      }
    });
  }

  const hasChromeApi =
    typeof chrome !== 'undefined' &&
    chrome.runtime &&
    chrome.runtime.id &&
    typeof chrome.runtime.sendMessage === 'function';
  if (hasChromeApi) {
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve({ ok: false, error: 'Extension bridge timeout' });
        }
      }, timeoutMs);
      try {
        const msg = Object.assign({}, payload, { type: action });
        chrome.runtime.sendMessage(msg, (resp) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
            return;
          }
          resolve(resp || { ok: true });
        });
      } catch (err) {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve({ ok: false, error: err?.message || String(err) });
        }
      }
    });
  }

  return new Promise((resolve) => {
    const requestId = 'bridge-' + Math.random().toString(36).slice(2) + '-' + Date.now();
    const timer = setTimeout(() => {
      if (pendingBridgeCalls.has(requestId)) {
        pendingBridgeCalls.delete(requestId);
        resolve({ ok: false, error: 'Extension bridge timeout' });
      }
    }, timeoutMs);

    pendingBridgeCalls.set(requestId, { resolve, timer });
    window.postMessage(
      {
        source: 'fvf-onboarding-page',
        action,
        payload,
        requestId
      },
      '*'
    );
  });
}

// ============================================================================
// STATUS CHECKS & CATALOG LOADING
// ============================================================================

let nativeCheckInterval = null;
let waitingForNativeInstall = false;

function updateNativeHostUI() {
  const skipBtn = document.getElementById('skip-to-models-btn');
  const liveBox = document.getElementById('native-live-status-box');
  const heading = document.getElementById('native-status-heading');
  const detail = document.getElementById('native-status-detail');
  const icon = document.getElementById('native-pulse-icon');
  const hint = document.getElementById('native-not-connected-hint');

  if (nativeHostConnected) {
    if (skipBtn) {
      skipBtn.disabled = false;
      skipBtn.style.opacity = '1';
      skipBtn.style.cursor = 'pointer';
    }
    if (hint) hint.style.display = 'none';

    if (liveBox) {
      liveBox.style.background = 'rgba(76, 175, 80, 0.15)';
      liveBox.style.borderColor = 'rgba(76, 175, 80, 0.45)';
    }
    if (icon) {
      icon.className = 'native-status-spinner connected';
      icon.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#7cfc00" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>';
    }
    if (heading) {
      heading.textContent = 'Native Host Connected & Ready!';
      heading.style.color = '#7cfc00';
    }
    if (detail) {
      detail.textContent = 'Local hardware-accelerated AI environment is online.';
    }

    if (waitingForNativeInstall && currentScreen === 1) {
      waitingForNativeInstall = false;
      if (nativeCheckInterval) {
        clearInterval(nativeCheckInterval);
        nativeCheckInterval = null;
      }
      setTimeout(() => {
        goToScreen(2);
      }, 1000);
    }
  } else {
    if (skipBtn) {
      skipBtn.disabled = false;
      skipBtn.style.opacity = '1';
      skipBtn.style.cursor = 'pointer';
    }
    if (liveBox) {
      liveBox.style.background = 'rgba(255, 140, 0, 0.1)';
      liveBox.style.borderColor = 'rgba(255, 140, 0, 0.35)';
    }
    if (icon) {
      icon.className = 'native-status-spinner';
      icon.innerHTML = '';
    }
    if (heading) {
      heading.textContent = 'Waiting for Native Host connection…';
      heading.style.color = '#ffb020';
    }
    if (detail) {
      detail.textContent = 'Keep this tab open while running the installer. Detection is automatic!';
    }
  }
}

async function checkBridgeAndNativeStatus() {
  const pingRes = await sendBridgeMessage('PING', {}, 2000).catch(() => ({ ok: false }));
  extensionConnected = Boolean(pingRes && pingRes.ok);
  if (pingRes && pingRes.platformOs) {
    applyDetectedPlatformOS(pingRes.platformOs);
  }

  if (extensionConnected) {
    const hostRes = await sendBridgeMessage('CHECK_NATIVE_HOST', {}, 3000).catch(() => ({ connected: false }));
    nativeHostConnected = Boolean(hostRes && hostRes.connected);
  } else {
    nativeHostConnected = false;
  }
  updateNativeHostUI();
}

let lastRenderFingerprint = '';
let modelClassifierTimings = {};
const activeBenchmarks = new Set();

function formatTileClassifierRate(modelId, modality) {
  const t = modelClassifierTimings && modelClassifierTimings[modelId];
  if (!t || !t.avgMs || t.avgMs <= 0) return null;
  const perSec = 1000 / t.avgMs;
  const mod = String(modality || '').toLowerCase();
  const unit = mod === 'image'
    ? 'img/s'
    : mod === 'text'
      ? 'txt/s'
      : mod === 'video'
        ? 'vid/s'
        : mod === 'audio'
          ? 'aud/s'
          : '/s';
  return `${perSec.toFixed(3)} ${unit}`;
}

function buildRenderFingerprint() {
  const models = (officialCatalog && Array.isArray(officialCatalog.models)) ? officialCatalog.models : [];
  return models
    .map((m) => {
      const avgMs = modelClassifierTimings && modelClassifierTimings[m.id] ? modelClassifierTimings[m.id].avgMs : '';
      return `${m.id}:${m.status}:${installedModels.has(m.id) ? 1 : 0}:${m.update_available ? 1 : 0}:${m.disk_size || ''}:${avgMs}:${activeBenchmarks.has(m.id) ? 1 : 0}`;
    })
    .sort()
    .join('|');
}

function normalizeCatalogModels(catalog) {
  if (!catalog || !Array.isArray(catalog.models)) return catalog;
  catalog.models.forEach((m) => {
    if (!m || typeof m !== 'object') return;
    if (m.id === 'res_net50_spider') {
      m.name = 'FvF Spider';
      m.category_name = 'FvF Spider';
    }
  });
  return catalog;
}

let isCatalogLoading = false;

async function loadOfficialModelsCatalog(force = false) {
  if (isCatalogLoading) return;
  isCatalogLoading = true;

  try {
    try {
      const res = await sendBridgeMessage('GET_OFFICIAL_CATALOG', { force }, 10000);
      if (res && res.ok && res.catalog && Array.isArray(res.catalog.models)) {
        officialCatalog = normalizeCatalogModels(res.catalog);
        extensionConnected = true;
        nativeHostConnected = Boolean(res.nativeConnected);

        // Auto-merge any newly dropped local classifiers that have weights ready on disk
        if (Array.isArray(res.classifiers)) {
          const knownIds = new Set(officialCatalog.models.map((m) => m.id));
          res.classifiers.forEach((cls) => {
            if (!knownIds.has(cls.id) && cls.weights_ready) {
              officialCatalog.models.push({
                id: cls.id,
                name: cls.name || cls.id,
                version: cls.version || '1.0.0-local',
                modality: (cls.modalities && cls.modalities[0]) || 'image',
                status: 'available',
                recommended: cls.id === 'fvf_heimdall04_b',
                is_ai_detector: !['spider', 'object', 'custom'].includes((cls.label || '').toLowerCase()),
                is_bellows: Boolean(cls.is_bellows),
                is_local_dropin: !Boolean(cls.is_bellows),
                category_name: cls.name || cls.id,
                label: cls.label || 'AI generated',
                default_threshold: 0.75,
                default_color: cls.id.includes('heimdall') ? '#FF1744' : '#FF5722',
                size_mb: cls.size_mb || 0,
                download_size: cls.download_size || 'Local',
                disk_size: cls.download_size && cls.download_size !== 'Local' ? cls.download_size : undefined,
                ram_size: '1.5 GB VRAM / RAM',
                architecture: cls.name || cls.id,
                tagline: cls.doc ? cls.doc.split('\n')[0] : 'Locally discovered classifier in native/classifiers/',
                description: cls.doc || `Locally discovered classifier: ${cls.name}. Automatically loaded from native/classifiers/.`,
                installed: true
              });
              knownIds.add(cls.id);
            }
          });
        }

        const nextInstalled = new Set();
        (res.installedModels || []).forEach((id) => nextInstalled.add(id));
        officialCatalog.models.forEach((m) => {
          if (m.installed) {
            nextInstalled.add(m.id);
          } else if (nextInstalled.has(m.id)) {
            m.installed = true;
          }
        });
        installedModels.clear();
        nextInstalled.forEach((id) => installedModels.add(id));
        if (res.classifierTimings && typeof res.classifierTimings === 'object') {
          modelClassifierTimings = res.classifierTimings;
        }

        updateNativeHostUI();
        updateSelectedModelsSummary();

        const fp = buildRenderFingerprint();
        if (activeDownloads.size === 0 && activeHolds.size === 0 && fp !== lastRenderFingerprint) {
          renderModalityQuadrants();
        }
        return;
      }
    } catch (_) {}

    try {
      const resp = await fetch(`${RAW_GITHUB_CATALOG_URL}?_t=${Date.now()}`, { cache: 'no-store' });
      if (resp && resp.ok) {
        const data = await resp.json();
        if (data && Array.isArray(data.models)) {
          officialCatalog = normalizeCatalogModels(data);
          const fp = buildRenderFingerprint();
          if (activeDownloads.size === 0 && activeHolds.size === 0 && fp !== lastRenderFingerprint) {
            renderModalityQuadrants();
          }
          return;
        }
      }
    } catch (_) {}

    try {
      const resp = await fetch(`./official_models.json?_t=${Date.now()}`, { cache: 'no-store' });
      if (resp && resp.ok) {
        officialCatalog = normalizeCatalogModels(await resp.json());
      }
    } catch (_) {}

    const fp = buildRenderFingerprint();
    if (activeDownloads.size === 0 && activeHolds.size === 0 && fp !== lastRenderFingerprint) {
      renderModalityQuadrants();
    }
  } finally {
    isCatalogLoading = false;
  }
}

// ============================================================================
// SCREEN 2: RENDER 4 MODALITY QUADRANTS WITH ATTACHED ICONS & SQUARE CARDS
// ============================================================================

const QUADRANT_META = [
  {
    modality: 'image',
    title: 'Images',
    subtitle: 'Photographs, Art, Thumbnails & Feeds',
    iconSrc: './assets/modality-image.png'
  },
  {
    modality: 'text',
    title: 'Text',
    subtitle: 'Articles, Essays, Comments & Web Copy',
    iconSrc: './assets/modality-text.png'
  },
  {
    modality: 'video',
    title: 'Video',
    subtitle: 'Clips, Streams & Temporal Frames',
    iconSrc: './assets/modality-video.png'
  },
  {
    modality: 'audio',
    title: 'Audio',
    subtitle: 'Voice Clones, Podcasts & Speech',
    iconSrc: './assets/modality-audio.png'
  }
];

function parseModelRank(model) {
  const str = (model.name || model.id || '').toLowerCase();
  const m = str.match(/(?:heimdall|mimir|mímir|huginn|bragi)[\s_v-]*0*(\d+)(?:\.(\d+))?(?:[\s_-]*([a-z])(?:\b|$))?/i);
  if (!m) return -1;
  const major = parseInt(m[1], 10) || 0;
  const minor = m[2] ? (parseInt(m[2], 10) || 0) : 0;
  const suffix = m[3] ? (m[3].charCodeAt(0) - 96) : 0;
  return major * 10000 + minor * 100 + suffix;
}

function splitModalityShelves(models, modality) {
  if (!Array.isArray(models) || models.length === 0) {
    return { best: null, past: [] };
  }
  let bestIdx = 0;
  let bestScore = -1;
  models.forEach((m, idx) => {
    const rank = parseModelRank(m);
    if (rank > bestScore) {
      bestScore = rank;
      bestIdx = idx;
    }
  });
  if (bestScore === -1) {
    const recIdx = models.findIndex((m) => m.recommended);
    if (recIdx >= 0) bestIdx = recIdx;
  }
  const best = models[bestIdx];
  const past = models.filter((_, idx) => idx !== bestIdx);
  return { best, past };
}

function createModelTileElement(model) {
  const isAvailable = model.status === 'available';
  const isInstalled = installedModels.has(model.id);
  const isDownloading = activeDownloads.has(model.id);

  const tile = document.createElement('div');
  tile.className = `model-tile ${isAvailable ? 'available' : 'upcoming'} ${isInstalled ? 'installed' : ''} ${isDownloading ? 'downloading' : ''}`;
  tile.dataset.modelId = model.id;
  tile.setAttribute('data-tilt', '');

  let stickersHtml = '';
  if (!isAvailable) {
    const badgeText = model.status === 'coming_next' ? 'Coming Next' : 'Coming Soon';
    stickersHtml += `<span class="sticker-upcoming">${badgeText}</span>`;
  }

  const dlText = model.download_size || (model.size_mb ? `${model.size_mb} MB` : 'N/A');
  const sizeText = (isInstalled && model.disk_size) ? model.disk_size : dlText;
  const sizeLabel = isInstalled ? `Size on disk: ${sizeText}` : `Download: ${sizeText}`;
  const ramText = model.ram_size || 'N/A';

  let speedSlotHtml = '';
  if (isAvailable && isInstalled) {
    const rateText = formatTileClassifierRate(model.id, model.modality);
    const isBench = activeBenchmarks.has(model.id);
    if (rateText && !isBench) {
      speedSlotHtml = `<span class="model-arch-chip">Speed: <button type="button" class="btn-tile-benchmark" data-model-id="${model.id}" title="Click to re-benchmark this classifier on this machine">${rateText}</button></span>`;
    } else {
      speedSlotHtml = `<span class="model-arch-chip">Speed: <button type="button" class="btn-tile-benchmark" data-model-id="${model.id}" ${isBench ? 'disabled' : ''} title="Run a short inference benchmark to measure model speed on this machine">${isBench ? 'Benchmarking…' : 'Benchmark'}</button></span>`;
    }
  }

  let footerActionHtml = '';
  if (!isAvailable) {
    const badgeText = model.status === 'coming_next' ? 'Coming Next' : 'Coming Soon';
    footerActionHtml = `
      <div class="model-tile-footer">
        <button type="button" class="btn-tile-action btn-tile-disabled" disabled>${badgeText}</button>
      </div>
    `;
  } else if (isInstalled) {
    const hasUpdate = Boolean(model.update_available);
    footerActionHtml = `
      <div class="model-tile-footer">
        ${hasUpdate ? `<button type="button" class="btn-tile-action btn-tile-update" data-model-id="${model.id}" ${isDownloading ? 'disabled hidden' : ''} title="Newer weights available on GitHub release">↑ Update Classifier</button>` : ''}
        <button type="button" class="btn-tile-action btn-tile-uninstall category-delete-btn" data-model-id="${model.id}" ${isDownloading ? 'hidden' : ''} aria-label="Hold for 3 seconds to uninstall ${model.name}" title="Hold for 3 seconds to remove downloaded weights for this model">
          <div class="category-delete-fill"></div>
          <span class="category-delete-label">
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="3 6 5 6 21 6"></polyline>
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
            </svg>
            <span class="delete-text">Hold to uninstall</span>
          </span>
        </button>
        <div class="model-progress-wrap" id="progress-wrap-${model.id}" ${isDownloading ? '' : 'hidden'}>
          <div class="model-progress-bar">
            <div class="model-progress-fill" id="progress-fill-${model.id}" style="width: 0%;"></div>
          </div>
          <div class="model-progress-text">
            <span id="progress-label-${model.id}" class="model-progress-label">0.0 / ${dlText}</span>
            <span id="progress-pct-${model.id}" class="model-progress-pct">0%</span>
          </div>
        </div>
      </div>
    `;
  } else {
    footerActionHtml = `
      <div class="model-tile-footer">
        <button type="button" class="btn-tile-action btn-tile-download" data-model-id="${model.id}" ${isDownloading ? 'disabled hidden' : ''}>Install</button>
        <div class="model-progress-wrap" id="progress-wrap-${model.id}" ${isDownloading ? '' : 'hidden'}>
          <div class="model-progress-bar">
            <div class="model-progress-fill" id="progress-fill-${model.id}" style="width: 0%;"></div>
          </div>
          <div class="model-progress-text">
            <span id="progress-label-${model.id}" class="model-progress-label">0.0 / ${dlText}</span>
            <span id="progress-pct-${model.id}" class="model-progress-pct">0%</span>
          </div>
        </div>
      </div>
    `;
  }

  tile.innerHTML = `
    <div class="model-tile-body">
      <div class="model-top-row">
        <span class="model-name">${model.name}</span>
        ${stickersHtml ? `<div class="model-stickers-wrap">${stickersHtml}</div>` : ''}
      </div>
      <div class="model-meta-middle">
        <span class="model-arch-chip">${sizeLabel}</span>
        <span class="model-arch-chip">RAM: ${ramText}</span>
        ${speedSlotHtml}
      </div>
    </div>
    ${footerActionHtml}
  `;

  const benchBtn = tile.querySelector('.btn-tile-benchmark');
  if (benchBtn) {
    benchBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      benchmarkSingleModel(model.id, model.modality, benchBtn);
    });
  }

  const dlBtn = tile.querySelector('.btn-tile-download');
  if (dlBtn) {
    dlBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      downloadSingleModel(model.id);
    });
  }

  const updBtn = tile.querySelector('.btn-tile-update');
  if (updBtn) {
    updBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      downloadSingleModel(model.id, { forceDownload: true });
    });
  }

  const unBtn = tile.querySelector('.btn-tile-uninstall');
  if (unBtn) {
    const fillEl = unBtn.querySelector('.category-delete-fill');
    const deleteText = unBtn.querySelector('.delete-text');
    let holdTimeout = null;
    let isHolding = false;
    const HOLD_DURATION_MS = 3000;

    const startHold = (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      e.stopPropagation();
      if (isHolding || unBtn.disabled) return;
      isHolding = true;
      activeHolds.add(model.id);

      unBtn.classList.add('holding');
      if (fillEl) {
        fillEl.style.transition = `width ${HOLD_DURATION_MS}ms linear`;
        fillEl.style.width = '100%';
      }
      if (deleteText) deleteText.textContent = 'Uninstalling...';

      holdTimeout = setTimeout(() => {
        isHolding = false;
        activeHolds.delete(model.id);
        unBtn.classList.remove('holding');
        unBtn.classList.add('deleted');
        window.FvfEffects?.spawnSmokeBehindComponent?.(tile, { isMaster: true });
        uninstallSingleModel(model.id);
      }, HOLD_DURATION_MS);
    };

    const cancelHold = () => {
      if (!isHolding) return;
      isHolding = false;
      activeHolds.delete(model.id);
      if (holdTimeout) {
        clearTimeout(holdTimeout);
        holdTimeout = null;
      }
      unBtn.classList.remove('holding');
      if (fillEl) {
        fillEl.style.transition = 'width 0.22s cubic-bezier(0.25, 1, 0.5, 1)';
        fillEl.style.width = '0%';
      }
      if (deleteText) deleteText.textContent = 'Hold to uninstall';
    };

    unBtn.addEventListener('pointerdown', startHold);
    unBtn.addEventListener('pointerup', cancelHold);
    unBtn.addEventListener('pointercancel', cancelHold);
    unBtn.addEventListener('pointerleave', cancelHold);
    unBtn.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  return tile;
}

function renderModalityQuadrants() {
  const container = document.getElementById('modality-quadrants-container');
  if (!container) return;

  lastRenderFingerprint = buildRenderFingerprint();
  const models = (officialCatalog && Array.isArray(officialCatalog.models)) ? officialCatalog.models : [];
  container.innerHTML = '';

  QUADRANT_META.forEach((quad) => {
    const allInModality = models.filter((m) => m.modality === quad.modality);
    const hasAvailableModel = allInModality.some((m) => m.status === 'available');

    const visibleModels = hasAvailableModel
      ? allInModality.filter((m) => m.status === 'available')
      : allInModality;

    const quadrantEl = document.createElement('div');
    quadrantEl.className = 'glass-card-3d modality-quadrant';
    quadrantEl.setAttribute('data-tilt', '');

    quadrantEl.innerHTML = `
      <div class="quadrant-header">
        <div class="quadrant-title-group">
          <div class="quadrant-icon">
            <img src="${quad.iconSrc}" alt="${quad.title}" class="quadrant-icon-img" />
          </div>
          <div>
            <div class="quadrant-title">${quad.title}</div>
            <div class="quadrant-subtitle">${quad.subtitle}</div>
          </div>
        </div>
      </div>
      <div class="quadrant-models-list"></div>
    `;

    const listEl = quadrantEl.querySelector('.quadrant-models-list');
    const isDetectedOther = (m) => Boolean(
      m.is_bellows ||
      String(m.id || '').startsWith('bellows_') ||
      m.is_local_dropin ||
      m.version === '1.0.0-local'
    );
    const detectedOtherModels = visibleModels.filter(isDetectedOther);
    const officialPool = visibleModels.filter((m) => !isDetectedOther(m));
    const contentModels = officialPool.filter((m) => m.is_ai_detector === false);
    const aiOfficialModels = officialPool.filter((m) => m.is_ai_detector !== false);
    const { best, past } = splitModalityShelves(aiOfficialModels, quad.modality);

    const appendShelf = (labelText, tileModels, labelColor = '') => {
      if (!tileModels || tileModels.length === 0) return;
      const shelf = document.createElement('div');
      shelf.className = 'modality-shelf';
      const labelEl = document.createElement('div');
      labelEl.className = 'modality-shelf-label';
      if (labelColor) labelEl.style.color = labelColor;
      labelEl.textContent = labelText;
      const gridEl = document.createElement('div');
      gridEl.className = 'modality-shelf-grid';
      tileModels.forEach((m) => {
        gridEl.appendChild(createModelTileElement(m));
      });
      shelf.appendChild(labelEl);
      shelf.appendChild(gridEl);
      listEl.appendChild(shelf);
    };

    if (best) {
      appendShelf('Current best performing model', [best]);
    }

    if (detectedOtherModels.length > 0) {
      appendShelf('Your Bellows & Custom Classifiers', detectedOtherModels, '#6ee7b7');
    }

    if (contentModels.length > 0) {
      appendShelf('Content classifiers', contentModels);
    }

    if (past.length > 0) {
      appendShelf('Past models', past);
    }

    container.appendChild(quadrantEl);
  });

  updateSelectedModelsSummary();
  refreshAllTilts();
}

function updateSelectedModelsSummary() {
  const summaryEl = document.getElementById('selected-models-summary');
  const statusEl = document.getElementById('download-overall-status');
  const btn = document.getElementById('download-and-continue-btn');
  if (!summaryEl) return;

  const count = installedModels.size;
  if (count > 0) {
    summaryEl.textContent = `${count} installed classifier${count === 1 ? '' : 's'}`;
    if (statusEl) statusEl.textContent = '';
    if (btn) btn.innerHTML = '<span>Continue to Detection →</span>';
  } else {
    summaryEl.textContent = 'No Classifiers Installed';
    if (statusEl) statusEl.textContent = 'Click "Install" on any model tile above to install it into your local environment.';
    if (btn) btn.innerHTML = '<span>Continue Without Classifiers →</span>';
  }
}

function handleDownloadProgressEvent(progress) {
  if (!progress || !progress.modelId) return;
  const modelId = progress.modelId;
  const tile = document.querySelector(`.model-tile[data-model-id="${modelId}"]`);
  const dlBtn = tile?.querySelector('.btn-tile-download');
  const updBtn = tile?.querySelector('.btn-tile-update');
  const unBtn = tile?.querySelector('.btn-tile-uninstall');
  const wrap = document.getElementById(`progress-wrap-${modelId}`);
  const fill = document.getElementById(`progress-fill-${modelId}`);
  const label = document.getElementById(`progress-label-${modelId}`);
  const pct = document.getElementById(`progress-pct-${modelId}`);

  if (dlBtn) dlBtn.hidden = true;
  if (updBtn) updBtn.hidden = true;
  if (unBtn) unBtn.hidden = true;
  if (wrap) {
    wrap.hidden = false;
    window.FvfEffects?.syncProgressSparks?.();
  }

  const modelObj = (officialCatalog?.models || []).find((m) => m.id === modelId);
  const catalogTotalMb = modelObj?.size_mb
    ? Number(modelObj.size_mb)
    : (parseFloat(modelObj?.download_size) || 0);

  let mbTotal = catalogTotalMb;
  if (progress.totalBytes && progress.totalBytes > 0) {
    mbTotal = progress.totalBytes / (1024 * 1024);
  }

  let mbDone = 0;
  if (progress.bytesDownloaded != null) {
    mbDone = progress.bytesDownloaded / (1024 * 1024);
  }

  let percent = 0;
  if (progress.phase === 'optimizing' && progress.percent != null && Number.isFinite(progress.percent)) {
    percent = Math.min(99, Math.max(0, Math.round(progress.percent)));
  } else if (progress.percent === 100 || (mbTotal > 0 && mbDone >= mbTotal && progress.percent != null && progress.percent >= 100)) {
    percent = 100;
  } else if (mbTotal > 0 && progress.bytesDownloaded != null) {
    percent = Math.min(99, Math.max(0, Math.round((mbDone / mbTotal) * 100)));
  } else if (progress.percent != null && Number.isFinite(progress.percent)) {
    percent = Math.min(100, Math.max(0, Math.round(progress.percent)));
  }

  if (percent >= 100 || progress.percent === 100) {
    percent = 100;
    if (mbTotal > 0 && mbDone < mbTotal) mbDone = mbTotal;
  }

  if (fill) {
    fill.style.width = `${percent}%`;
    fill.classList.toggle('is-optimizing', progress.phase === 'optimizing');
  }
  if (pct) pct.textContent = `${percent}%`;

  if (label) {
    if (progress.status && !/^\s*[\d.]+\s*\/\s*[\d.]+\s*MB\s*$/i.test(progress.status)) {
      label.textContent = progress.status;
    } else if (mbTotal > 0) {
      label.textContent = `${mbDone.toFixed(1)} / ${mbTotal.toFixed(1)} MB`;
    } else if (progress.status) {
      label.textContent = progress.status;
    } else {
      label.textContent = `${percent}%`;
    }
  }

  if (wrap && !wrap.hidden) {
    if (percent >= 100) {
      window.FvfEffects?.emitProgressCompletionBurst?.(wrap);
    } else {
      window.FvfEffects?.syncProgressSparks?.();
    }
  }
}

async function benchmarkSingleModel(modelId, modality, btnEl) {
  if (!modelId || activeBenchmarks.has(modelId)) return;
  const previousLabel = btnEl ? btnEl.textContent : 'Benchmark';
  activeBenchmarks.add(modelId);

  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = 'Benchmarking…';
  }

  try {
    const res = await sendBridgeMessage('BENCHMARK_MODEL', { modelId, modality }, 120000);
    if (!res || res.ok !== true) {
      throw new Error((res && res.error) || 'Benchmark failed');
    }
    if (res.classifierTimings && typeof res.classifierTimings === 'object') {
      modelClassifierTimings = res.classifierTimings;
    } else if (res.timing && typeof res.timing.avgMs === 'number') {
      modelClassifierTimings[modelId] = res.timing;
    }
    activeBenchmarks.delete(modelId);
    renderModalityQuadrants();
  } catch (err) {
    activeBenchmarks.delete(modelId);
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = 'Benchmark failed';
      setTimeout(() => {
        if (btnEl.isConnected && !activeBenchmarks.has(modelId)) {
          btnEl.textContent = previousLabel || 'Benchmark';
        }
      }, 2200);
    }
  }
}

async function downloadSingleModel(modelId, { forceDownload = false } = {}) {
  if (activeDownloads.has(modelId)) return;
  activeDownloads.add(modelId);

  const tile = document.querySelector(`.model-tile[data-model-id="${modelId}"]`);
  const btn = tile?.querySelector('.btn-tile-download');
  const updBtn = tile?.querySelector('.btn-tile-update');
  const unBtn = tile?.querySelector('.btn-tile-uninstall');
  const wrap = document.getElementById(`progress-wrap-${modelId}`);
  const fill = document.getElementById(`progress-fill-${modelId}`);
  const label = document.getElementById(`progress-label-${modelId}`);
  const pct = document.getElementById(`progress-pct-${modelId}`);

  if (btn) {
    btn.disabled = true;
    btn.hidden = true;
    if (tile) tile.classList.add('downloading');
    btn.textContent = 'Install';
  }
  if (updBtn) {
    updBtn.disabled = true;
    updBtn.hidden = true;
    if (tile) tile.classList.add('downloading');
  }
  if (unBtn) {
    unBtn.hidden = true;
  }
  if (wrap) {
    wrap.hidden = false;
    window.FvfEffects?.syncProgressSparks?.();
  }
  if (fill) fill.style.width = '0%';
  if (pct) pct.textContent = '0%';
    const modelObj = (officialCatalog?.models || []).find((m) => m.id === modelId);
  const totalMbVal = modelObj?.size_mb || parseFloat(modelObj?.download_size) || 0;
  const totalMbStr = totalMbVal ? `${Number(totalMbVal).toFixed(1)} MB` : (modelObj?.download_size || '');
  if (label) label.textContent = totalMbStr ? `0.0 / ${totalMbStr}` : '0%';

  try {
    const res = await sendBridgeMessage('DOWNLOAD_OFFICIAL_MODEL', { modelId, forceDownload }, 600000);
    activeDownloads.delete(modelId);

    if (res && res.ok) {
      installedModels.add(modelId);
      if (officialCatalog && Array.isArray(officialCatalog.models)) {
        const target = officialCatalog.models.find((m) => m.id === modelId);
        if (target) {
          target.installed = true;
          target.update_available = false;
          delete target.update_reason;
        }
      }
      if (fill) {
        fill.classList.remove('is-optimizing');
        fill.style.width = '100%';
      }
      if (pct) pct.textContent = '100%';
      if (label) label.textContent = 'Installed & Ready';

      // Automatically configure default categories for installed models
      const installedIds = Array.from(installedModels);
      await sendBridgeMessage('AUTO_SETUP_CATEGORIES', {
        downloadedModels: installedIds,
        threshold: 0.75
      }).catch(() => {});

      setTimeout(() => {
        renderModalityQuadrants();
      }, 700);
      loadSystemStorageInfo().catch(() => {});
    } else {
      const errMsg = res?.error || 'Download failed';
      console.error(`[Download Error for ${modelId}]`, errMsg);
      if (fill) {
        fill.classList.remove('is-optimizing');
        fill.style.width = '0%';
      }
      if (pct) pct.textContent = '';
      if (label) label.textContent = `Failed: ${errMsg}`;
      setTimeout(() => {
        if (tile) tile.classList.remove('downloading');
        if (wrap) wrap.hidden = true;
        if (btn) {
          btn.disabled = false;
          btn.hidden = false;
          btn.textContent = 'Install';
          btn.title = errMsg;
        }
        if (updBtn) {
          updBtn.disabled = false;
          updBtn.hidden = false;
          updBtn.title = errMsg;
        }
        if (unBtn) unBtn.hidden = false;
      }, 2500);
    }
  } catch (err) {
    activeDownloads.delete(modelId);
    const errMsg = err?.message || String(err);
    if (fill) fill.style.width = '0%';
    if (pct) pct.textContent = '';
    if (label) label.textContent = errMsg;
    setTimeout(() => {
      if (tile) tile.classList.remove('downloading');
      if (wrap) wrap.hidden = true;
      if (btn) {
        btn.disabled = false;
        btn.hidden = false;
        btn.textContent = 'Install';
        btn.title = errMsg;
      }
      if (updBtn) {
        updBtn.disabled = false;
        updBtn.hidden = false;
        updBtn.title = errMsg;
      }
      if (unBtn) unBtn.hidden = false;
    }, 2500);
  }

  updateSelectedModelsSummary();
}

async function uninstallSingleModel(modelId) {
  const tile = document.querySelector(`.model-tile[data-model-id="${modelId}"]`);
  const btn = tile?.querySelector('.btn-tile-uninstall');

  if (btn) {
    btn.disabled = true;
    const deleteText = btn.querySelector('.delete-text');
    if (deleteText) {
      deleteText.textContent = 'Uninstalling…';
    } else {
      btn.textContent = 'Uninstalling…';
    }
  }

  // Optimistically mark as uninstalled right away in the UI
  installedModels.delete(modelId);
  if (officialCatalog && Array.isArray(officialCatalog.models)) {
    const target = officialCatalog.models.find((m) => m.id === modelId);
    if (target) {
      target.installed = false;
      delete target.disk_size;
    }
  }
  renderModalityQuadrants();
  updateSelectedModelsSummary();

  try {
    const res = await sendBridgeMessage('UNINSTALL_OFFICIAL_MODEL', { modelId }, 30000);
    if (res && res.ok) {
      installedModels.delete(modelId);
      if (Array.isArray(res.installedModels)) {
        installedModels.clear();
        res.installedModels.forEach((id) => {
          if (id !== modelId) installedModels.add(id);
        });
      }
      if (officialCatalog && Array.isArray(officialCatalog.models)) {
        officialCatalog.models = officialCatalog.models.filter(
          (m) => !(m.id === modelId && (m.is_bellows || String(m.id || '').startsWith('bellows_')))
        );
        officialCatalog.models.forEach((m) => {
          m.installed = installedModels.has(m.id);
          if (!m.installed) delete m.disk_size;
        });
      }

      // Update auto categories
      const remainingIds = Array.from(installedModels);
      await sendBridgeMessage('AUTO_SETUP_CATEGORIES', {
        downloadedModels: remainingIds,
        threshold: 0.75
      }).catch(() => {});

      renderModalityQuadrants();
      loadSystemStorageInfo().catch(() => {});
    } else {
      const errMsg = res?.error || 'Uninstall failed';
      alert(`Could not uninstall: ${errMsg}`);
      // Revert optimistic update
      installedModels.add(modelId);
      if (officialCatalog && Array.isArray(officialCatalog.models)) {
        const target = officialCatalog.models.find((m) => m.id === modelId);
        if (target) target.installed = true;
      }
      renderModalityQuadrants();
    }
  } catch (err) {
    alert(`Uninstall error: ${err?.message || err}`);
    installedModels.add(modelId);
    if (officialCatalog && Array.isArray(officialCatalog.models)) {
      const target = officialCatalog.models.find((m) => m.id === modelId);
      if (target) target.installed = true;
    }
    renderModalityQuadrants();
  }

  updateSelectedModelsSummary();
}

// ============================================================================
// SCREEN 3: FINISH SETUP ACTION
// ============================================================================

async function runFinishSetup() {
  const btn = document.getElementById('finish-setup-btn');
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span>Configuring Categories…</span>';
  }

  const downloadedIds = Array.from(selectedModels);
  await sendBridgeMessage('AUTO_SETUP_CATEGORIES', {
    downloadedModels: downloadedIds,
    threshold: 0.75
  }).catch(() => {});

  if (btn) {
    btn.disabled = false;
    btn.innerHTML = '<span>Finish Setup →</span>';
  }

  goToScreen(4);
}

// ============================================================================
// NAVIGATION & WIZARD SCREEN MANAGEMENT
// ============================================================================


// ============================================================================
function goToScreen(stepNumber) {
  currentScreen = stepNumber;

  document.querySelectorAll('.wizard-screen').forEach((sec) => {
    const s = Number(sec.dataset.screen);
    sec.classList.toggle('active', s === stepNumber);
  });



  if (stepNumber === 2) {
    if (buildRenderFingerprint() !== lastRenderFingerprint && activeDownloads.size === 0 && activeHolds.size === 0) {
      renderModalityQuadrants();
    }
    loadOfficialModelsCatalog(true).catch(() => {});
    loadImageLibraries().catch(() => {});
    loadSystemStorageInfo().catch(() => {});
  }

  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ============================================================================
// VOLUMETRIC 3D TILT, PORTAL PARALLAX & EMBER PARTICLE ENGINE
// ============================================================================

function loadWebFontsIfHttp() {
  try {
    if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') {
      return;
    }
    if (document.querySelector('link[data-fvf-webfonts="1"]')) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.dataset.fvfWebfonts = '1';
    link.href = 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;600&display=swap';
    document.head.appendChild(link);
  } catch (_) {}
}

const activeGlassCardRectInvalidators = new Set();
let globalRectInvalidationBound = false;

function ensureGlobalRectInvalidation() {
  if (globalRectInvalidationBound) return;
  globalRectInvalidationBound = true;
  const invalidateAll = () => {
    activeGlassCardRectInvalidators.forEach((fn) => fn());
  };
  window.addEventListener('scroll', invalidateAll, { passive: true });
  window.addEventListener('resize', invalidateAll, { passive: true });
}

function bindGlassCardPointerEffects(el) {
  if (!el || el.dataset.tiltBound) return;
  el.dataset.tiltBound = 'true';
  ensureGlobalRectInvalidation();

  const hasTilt = el.hasAttribute('data-tilt');
  const isQuadrant = el.classList.contains('modality-quadrant');
  const perspectivePx = isQuadrant ? 1800 : 1400;
  const maxDeg = isQuadrant ? 2.4 : 4.2;

  let cachedRect = null;
  let rafId = null;
  let leaveTimer = null;
  let lastClientX = 0;
  let lastClientY = 0;

  activeGlassCardRectInvalidators.add(() => {
    cachedRect = null;
  });

  const applyFrame = () => {
    rafId = null;
    const rect = cachedRect || el.getBoundingClientRect();
    cachedRect = rect;
    if (!rect || rect.width <= 0 || rect.height <= 0) return;

    const mx = lastClientX - rect.left;
    const my = lastClientY - rect.top;
    el.style.setProperty('--mouse-x', `${mx.toFixed(1)}px`);
    el.style.setProperty('--mouse-y', `${my.toFixed(1)}px`);

    if (hasTilt) {
      const px = Math.max(-0.5, Math.min(0.5, mx / rect.width - 0.5));
      const py = Math.max(-0.5, Math.min(0.5, my / rect.height - 0.5));
      el.style.transform = `perspective(${perspectivePx}px) rotateX(${(-py * maxDeg).toFixed(2)}deg) rotateY(${(px * maxDeg).toFixed(2)}deg)`;
    }
  };

  el.addEventListener('pointerenter', (e) => {
    if (leaveTimer !== null) {
      clearTimeout(leaveTimer);
      leaveTimer = null;
    }
    cachedRect = el.getBoundingClientRect();
    if (hasTilt) {
      el.classList.add('is-tilting');
    }
    lastClientX = e.clientX;
    lastClientY = e.clientY;
    if (rafId === null) {
      rafId = requestAnimationFrame(applyFrame);
    }
  });

  el.addEventListener(
    'pointermove',
    (e) => {
      if (leaveTimer !== null) {
        clearTimeout(leaveTimer);
        leaveTimer = null;
      }
      if (hasTilt && !el.classList.contains('is-tilting')) {
        el.classList.add('is-tilting');
      }
      lastClientX = e.clientX;
      lastClientY = e.clientY;
      if (rafId === null) {
        rafId = requestAnimationFrame(applyFrame);
      }
    },
    { passive: true }
  );

  el.addEventListener('pointerleave', () => {
    cachedRect = null;
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (hasTilt) {
      el.classList.remove('is-tilting');
      el.style.transform = `perspective(${perspectivePx}px) rotateX(0deg) rotateY(0deg)`;
      leaveTimer = setTimeout(() => {
        leaveTimer = null;
        if (!el.classList.contains('is-tilting')) {
          el.style.transform = '';
        }
      }, 260);
    }
  });
}

function refreshAllTilts() {
  document.querySelectorAll('.glass-card-3d, [data-tilt]').forEach(bindGlassCardPointerEffects);
}

function initEmbersCanvas() {
  const canvas = document.getElementById('ember-webgl-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  let width = (canvas.width = window.innerWidth);
  let height = (canvas.height = window.innerHeight);

  window.addEventListener('resize', () => {
    width = canvas.width = window.innerWidth;
    height = canvas.height = window.innerHeight;
  });

  const embers = Array.from({ length: 58 }, () => ({
    x: Math.random() * width,
    y: Math.random() * height,
    vx: 0.25 + Math.random() * 0.75,
    vy: -0.35 - Math.random() * 0.65,
    r: 1.2 + Math.random() * 2.8,
    alpha: 0.2 + Math.random() * 0.65,
    hue: 12 + Math.random() * 34
  }));

  let rafId = null;
  let lastFrameAt = 0;

  function renderFrame(now) {
    rafId = null;
    if (document.hidden) return;
    const elapsed = lastFrameAt ? (now - lastFrameAt) : 16.67;
    lastFrameAt = now;
    const dtScale = Math.min(3, Math.max(0.1, elapsed / 16.67));

    ctx.clearRect(0, 0, width, height);
    for (const p of embers) {
      p.x += p.vx * dtScale;
      p.y += p.vy * dtScale;
      if (p.x > width + 20) p.x = -10;
      if (p.y < -20) p.y = height + 10;

      const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 4.5);
      grad.addColorStop(0, `hsla(${p.hue}, 100%, 72%, ${p.alpha})`);
      grad.addColorStop(0.45, `hsla(${p.hue - 6}, 100%, 54%, ${p.alpha * 0.45})`);
      grad.addColorStop(1, 'hsla(10, 100%, 40%, 0)');

      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r * 4.5, 0, Math.PI * 2);
      ctx.fill();
    }
    rafId = requestAnimationFrame(renderFrame);
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && rafId === null) {
      lastFrameAt = 0;
      rafId = requestAnimationFrame(renderFrame);
    }
  });

  if (!document.hidden) {
    rafId = requestAnimationFrame(renderFrame);
  }
}

function initVolumetric3DEffects() {
  refreshAllTilts();
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      initEmbersCanvas();
    });
  });
}

// ============================================================================
// INITIALIZE APP & EVENT LISTENERS
// ============================================================================

let resolvedPlatformOS = '';
let userOverrodePlatformOS = false;

function normalizePlatformOS(raw) {
  const s = String(raw || '').toLowerCase();
  if (s === 'mac' || s.includes('mac') || s.includes('darwin')) return 'mac';
  if (s === 'win' || s.includes('win')) return 'win';
  return '';
}

function getSyncPlatformOS() {
  const platform =
    (navigator.userAgentData && navigator.userAgentData.platform) ||
    navigator.platform ||
    navigator.userAgent ||
    '';
  return normalizePlatformOS(platform) || 'win';
}

function isMacOSPlatform() {
  if (!resolvedPlatformOS) {
    resolvedPlatformOS = getSyncPlatformOS();
  }
  return resolvedPlatformOS === 'mac';
}

function applyDetectedPlatformOS(rawOs) {
  if (userOverrodePlatformOS) return;
  const norm = normalizePlatformOS(rawOs);
  if (norm && norm !== resolvedPlatformOS) {
    resolvedPlatformOS = norm;
    updateNativeHostInstallInstructions();
    const openClassifiersFolderBtn = document.getElementById('open-classifiers-folder-btn');
    if (openClassifiersFolderBtn) {
      openClassifiersFolderBtn.textContent = isMacOSPlatform()
        ? 'Open native/classifiers in Finder'
        : 'Open native/classifiers in File Explorer';
    }
  }
}

async function detectAuthoritativePlatformOS() {
  try {
    if (typeof browser !== 'undefined' && browser.runtime && typeof browser.runtime.getPlatformInfo === 'function') {
      const info = await browser.runtime.getPlatformInfo();
      if (info && info.os) { applyDetectedPlatformOS(info.os); return; }
    }
    if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getPlatformInfo === 'function') {
      const info = await new Promise((resolve) => {
        try { chrome.runtime.getPlatformInfo((res) => resolve(res)); } catch (_) { resolve(null); }
      });
      if (info && info.os) { applyDetectedPlatformOS(info.os); return; }
    }
    if (navigator.userAgentData && typeof navigator.userAgentData.getHighEntropyValues === 'function') {
      const hints = await navigator.userAgentData.getHighEntropyValues(['platform']).catch(() => null);
      if (hints && hints.platform) { applyDetectedPlatformOS(hints.platform); }
    }
    const bridgeInfo = await sendBridgeMessage('GET_PLATFORM_INFO', {}, 1500).catch(() => null);
    if (bridgeInfo && bridgeInfo.os) {
      applyDetectedPlatformOS(bridgeInfo.os);
    }
  } catch (_) {}
}

function updateNativeHostInstallInstructions() {
  const isMac = isMacOSPlatform();
  const heading = document.getElementById('native-install-heading');
  const step1Title = document.getElementById('native-step1-title');
  const step1Desc = document.getElementById('native-step1-desc');
  const step2Title = document.getElementById('native-step2-title');
  const step2Desc = document.getElementById('native-step2-desc');
  const switchBtn = document.getElementById('native-platform-switch');
  const platformBadge = document.getElementById('native-platform-badge');
  const inlineToggle = document.getElementById('native-platform-toggle-inline');

  if (switchBtn) {
    switchBtn.textContent = isMac ? 'Switch to Windows steps' : 'Switch to macOS steps';
  }
  if (platformBadge) {
    platformBadge.textContent = isMac
      ? 'Apple macOS detected — includes Apple Silicon & Intel setup GUI'
      : 'Windows detected — includes Fire vs Fire Setup GUI installer';
  }
  if (inlineToggle) {
    inlineToggle.textContent = isMac ? 'Using Windows?' : 'Using macOS?';
  }

  if (isMac) {
    if (heading) {
      heading.textContent = 'How to Install in Finder on macOS (2 Quick Steps)';
    }
    if (step1Title) {
      step1Title.textContent = 'Extract the downloaded file';
    }
    if (step1Desc) {
      step1Desc.innerHTML =
        'Open your <code>Downloads</code> folder in Finder. If your browser didn’t extract it automatically (Safari unzips automatically), double-click <code>FireVsFire-NativeHost.zip</code> to open the folder.';
    }
    if (step2Title) {
      step2Title.innerHTML = 'Open <code>install APPLE FireVsFire-NativeHost.command</code> (One-Time Approval)';
    }
    if (step2Desc) {
      step2Desc.innerHTML =
        'Inside the extracted folder, double-click <strong>install APPLE FireVsFire-NativeHost.command</strong>. If macOS says it wasn’t opened, click <strong>Done</strong>, open <strong>System Settings → Privacy &amp; Security</strong>, scroll down and click <strong>Open Anyway</strong> (confirm with Touch ID or password) — the <strong>Fire vs Fire Setup</strong> window will handle the rest automatically.';
    }
  } else {
    if (heading) {
      heading.textContent = 'How to Install in File Explorer (2 Quick Steps)';
    }
    if (step1Title) {
      step1Title.textContent = 'Extract the downloaded ZIP';
    }
    if (step1Desc) {
      step1Desc.innerHTML =
        'Open your <code>Downloads</code> folder, right-click <code>FireVsFire-NativeHost.zip</code>, and choose <strong>Extract All…</strong>.';
    }
    if (step2Title) {
      step2Title.innerHTML = 'Double-click <code>install WINDOWS FireVsFire-NativeHost.bat</code>';
    }
    if (step2Desc) {
      step2Desc.innerHTML =
        'Inside the extracted folder, double-click <strong>install WINDOWS FireVsFire-NativeHost.bat</strong> in File Explorer — the <strong>Fire vs Fire Setup</strong> window will handle the rest automatically.';
    }
  }
}

function togglePlatformInstructionsManually() {
  userOverrodePlatformOS = true;
  resolvedPlatformOS = isMacOSPlatform() ? 'win' : 'mac';
  updateNativeHostInstallInstructions();
  const openClassifiersFolderBtn = document.getElementById('open-classifiers-folder-btn');
  if (openClassifiersFolderBtn) {
    openClassifiersFolderBtn.textContent = isMacOSPlatform()
      ? 'Open native/classifiers in Finder'
      : 'Open native/classifiers in File Explorer';
  }
}

function init() {
  const pageOpenedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  let lastFocusRefreshAt = 0;

  updateNativeHostInstallInstructions();
  detectAuthoritativePlatformOS();
  document.getElementById('native-platform-switch')?.addEventListener('click', togglePlatformInstructionsManually);
  document.getElementById('native-platform-toggle-inline')?.addEventListener('click', togglePlatformInstructionsManually);
  initVolumetric3DEffects();
  renderModalityQuadrants();
  requestAnimationFrame(loadWebFontsIfHttp);

  // Screen 1 buttons
  const dlNativeBtn = document.getElementById('download-native-host-btn');
  if (dlNativeBtn) {
    dlNativeBtn.addEventListener('click', () => {
      // Reveal the 2-step File Explorer instructions
      const instructions = document.getElementById('native-install-instructions');
      if (instructions) instructions.style.display = 'block';
      waitingForNativeInstall = true;

      // Start live connection heartbeat check every 1.5s
      if (!nativeCheckInterval) {
        nativeCheckInterval = setInterval(async () => {
          await checkBridgeAndNativeStatus().catch(() => {});
        }, 1500);
      }
    });
  }

  const checkConnBtn = document.getElementById('check-connection-btn');
  if (checkConnBtn) {
    checkConnBtn.addEventListener('click', async () => {
      checkConnBtn.disabled = true;
      checkConnBtn.textContent = 'Checking…';
      await checkBridgeAndNativeStatus().catch(() => {});
      checkConnBtn.disabled = false;
      checkConnBtn.textContent = '↻ Check Now';
      if (nativeHostConnected) {
        goToScreen(2);
      }
    });
  }

  const skipBtn = document.getElementById('skip-to-models-btn');
  if (skipBtn) {
    skipBtn.addEventListener('click', (e) => {
      e.preventDefault();
      goToScreen(2);
    });
  }

  // Periodic heartbeat on screen 1 to auto-detect connection
  setInterval(() => {
    if (currentScreen === 1) {
      checkBridgeAndNativeStatus().catch(() => {});
    }
  }, 2500);

  // Screen 2 buttons
  document.getElementById('back-to-step1-btn')?.addEventListener('click', () => goToScreen(1));
  document.getElementById('refresh-storage-btn')?.addEventListener('click', () => {
    loadImageLibraries().catch(() => {});
    loadSystemStorageInfo().catch(() => {});
  });
  document.getElementById('open-bellows-hub-btn')?.addEventListener('click', async () => {
    const res = await sendBridgeMessage('OPEN_BELLOWS', {}, 4000).catch(() => null);
    if (!res || res.ok === false) {
      window.open('./bellows.html', '_blank', 'noopener');
    }
  });
  const openClassifiersFolderBtn = document.getElementById('open-classifiers-folder-btn');
  const openClassifiersFolderStatus = document.getElementById('open-classifiers-folder-status');
  if (openClassifiersFolderBtn) {
    openClassifiersFolderBtn.textContent = isMacOSPlatform()
      ? 'Open native/classifiers in Finder'
      : 'Open native/classifiers in File Explorer';
    openClassifiersFolderBtn.addEventListener('click', async () => {
      openClassifiersFolderBtn.disabled = true;
      if (openClassifiersFolderStatus) {
        openClassifiersFolderStatus.textContent = 'Opening...';
      }
      try {
        const res = await sendBridgeMessage('OPEN_CLASSIFIERS_FOLDER', {}, 5000);
        if (res && res.ok) {
          if (openClassifiersFolderStatus) {
            openClassifiersFolderStatus.textContent = res.path ? `Opened: ${res.path}` : 'Opened.';
          }
        } else {
          if (openClassifiersFolderStatus) {
            openClassifiersFolderStatus.textContent = res?.error || 'Native Host not connected.';
          }
        }
      } catch (err) {
        if (openClassifiersFolderStatus) {
          openClassifiersFolderStatus.textContent = err?.message || 'Native Host not connected.';
        }
      } finally {
        openClassifiersFolderBtn.disabled = false;
      }
    });
  }
  document.getElementById('download-and-continue-btn')?.addEventListener('click', () => {
    goToScreen(4);
  });

  // Screen 3 buttons (Forum Architecture Guide)
  document.getElementById('back-to-step2-btn')?.addEventListener('click', () => goToScreen(2));
  document.getElementById('finish-setup-btn')?.addEventListener('click', () => {
    runFinishSetup();
  });
  document.getElementById('goto-guide-btn')?.addEventListener('click', () => goToScreen(3));

// Guide mockups initialized via goToScreen(3)

  // Bypass link for users who already installed or are testing
  const forceBtn = document.getElementById('force-proceed-models-btn');
  if (forceBtn) {
    forceBtn.addEventListener('click', (e) => {
      e.preventDefault();
      nativeHostConnected = true;
      updateNativeHostUI();
      goToScreen(2);
    });
  }

  // Handle direct navigation to screen from URL (e.g. ?screen=2 or ?screen=3)
  const urlParams = new URLSearchParams(window.location.search);
  const targetScreen = parseInt(urlParams.get('screen') || urlParams.get('step') || '0', 10);
  if (targetScreen >= 2 && targetScreen <= 4) {
    nativeHostConnected = true; // Bypass lock when navigating directly from extension options
    goToScreen(targetScreen);
  } else if (window.location.hash === '#models' || window.location.hash === '#screen-2') {
    nativeHostConnected = true;
    goToScreen(2);
  } else if (window.location.hash === '#guide' || window.location.hash === '#screen-3') {
    goToScreen(3);
  }

  // Auto-scan local classifiers every 6 seconds on Screen 2
  setInterval(() => {
    if (currentScreen === 2 && !document.hidden && activeDownloads.size === 0 && activeHolds.size === 0) {
      loadOfficialModelsCatalog(false).catch(() => {});
    }
  }, 6000);

  // Auto-refresh when tab regains focus or visibility (so dropping files updates immediately)
  const handleTabReenterRefresh = () => {
    if (currentScreen !== 2 || document.hidden) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - pageOpenedAt < 3000 || now - lastFocusRefreshAt < 3000) return;
    lastFocusRefreshAt = now;
    loadOfficialModelsCatalog(false).catch(() => {});
  };
  window.addEventListener('focus', handleTabReenterRefresh);
  document.addEventListener('visibilitychange', handleTabReenterRefresh);

  // Fast cached catalog check immediately, then stagger non-blocking host/library/storage queries
  loadOfficialModelsCatalog(false).catch(() => {});
  setTimeout(() => {
    checkBridgeAndNativeStatus().catch(() => {});
  }, 40);
  setTimeout(() => {
    loadImageLibraries().catch(() => {});
  }, 120);
  setTimeout(() => {
    loadSystemStorageInfo().catch(() => {});
  }, 240);
}

// ============================================================================
// SCREEN 2: IMAGE LIBRARIES & VERSION / STORAGE TELEMETRY PANELS
// ============================================================================

let imageLibrariesCache = [];
const activeLibraryInstalls = new Set();

function formatBytesHuman(bytes) {
  const num = Number(bytes);
  if (!Number.isFinite(num) || num < 0) return '-';
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  if (num < 1024 * 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(1)} MB`;
  return `${(num / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function setImageLibraryStatusText(text, isError = false) {
  const statusEl = document.getElementById('image-libraries-status');
  if (!statusEl) return;
  statusEl.textContent = text || '';
  statusEl.hidden = !text;
  statusEl.classList.toggle('is-error', Boolean(isError));
}

function handleImageLibraryProgressEvent(payload) {
  if (!payload || !payload.libraryId) return;
  const libId = payload.libraryId;
  const wrap = document.getElementById(`lib-progress-wrap-${libId}`);
  const fill = document.getElementById(`lib-progress-fill-${libId}`);
  const text = document.getElementById(`lib-progress-text-${libId}`);
  if (wrap) {
    wrap.hidden = false;
    window.FvfEffects?.syncProgressSparks?.();
  }
  if (fill) fill.style.width = `${Math.max(0, Math.min(100, Number(payload.percent) || 0))}%`;
  if (text) text.textContent = payload.status || `${payload.percent || 0}%`;
}

function renderImageLibraries() {
  const listEl = document.getElementById('image-libraries-list');
  if (!listEl) return;
  listEl.innerHTML = '';

  if (!imageLibrariesCache.length) {
    const empty = document.createElement('div');
    empty.className = 'image-library-loading';
    empty.textContent = nativeHostConnected
      ? 'No image libraries available.'
      : 'Connect the Native Host to manage replacement image libraries.';
    listEl.appendChild(empty);
  } else {
    imageLibrariesCache.forEach((lib) => {
      const row = document.createElement('div');
      row.className = 'image-library-row';
      row.dataset.libraryId = lib.id;

      const top = document.createElement('div');
      top.className = 'image-library-top';

      const meta = document.createElement('div');
      meta.className = 'image-library-meta';
      const nameEl = document.createElement('div');
      nameEl.className = 'image-library-name';
      nameEl.textContent = lib.name || lib.id;
      const descEl = document.createElement('div');
      descEl.className = 'image-library-desc';
      descEl.textContent = lib.description || '';
      meta.appendChild(nameEl);
      meta.appendChild(descEl);
      top.appendChild(meta);

      const actions = document.createElement('div');
      actions.className = 'image-library-actions';
      const isBusy = activeLibraryInstalls.has(lib.id);

      const openGallery = () => {
        window.location.href = `./gallery.html?libraryId=${encodeURIComponent(lib.id)}`;
      };

      if (lib.kind === 'custom') {
        if (lib.folder_exists !== false && (lib.image_count || 0) > 0) {
          const galBtn = document.createElement('button');
          galBtn.type = 'button';
          galBtn.className = 'btn-ember-outline image-library-btn';
          galBtn.textContent = 'Gallery';
          galBtn.disabled = isBusy;
          galBtn.addEventListener('click', openGallery);
          actions.appendChild(galBtn);
        }
        const remBtn = document.createElement('button');
        remBtn.type = 'button';
        remBtn.className = 'btn-lib-uninstall image-library-btn';
        remBtn.textContent = 'Remove';
        remBtn.disabled = isBusy;
        remBtn.addEventListener('click', () => uninstallImageLibrary(lib.id));
        actions.appendChild(remBtn);
      } else if (lib.installed) {
        const galBtn = document.createElement('button');
        galBtn.type = 'button';
        galBtn.className = 'btn-ember-outline image-library-btn';
        galBtn.textContent = 'Gallery';
        galBtn.disabled = isBusy;
        galBtn.addEventListener('click', openGallery);
        actions.appendChild(galBtn);

        const unBtn = document.createElement('button');
        unBtn.type = 'button';
        unBtn.className = 'btn-lib-uninstall image-library-btn';
        unBtn.textContent = 'Uninstall';
        unBtn.disabled = isBusy;
        unBtn.addEventListener('click', () => uninstallImageLibrary(lib.id));
        actions.appendChild(unBtn);
      } else {
        const instBtn = document.createElement('button');
        instBtn.type = 'button';
        instBtn.className = 'btn-fire image-library-btn';
        instBtn.textContent = isBusy
          ? 'Installing...'
          : (lib.estimated_mb ? `Install (${lib.estimated_mb} MB)` : 'Install');
        instBtn.disabled = isBusy;
        instBtn.addEventListener('click', () => installImageLibrary(lib.id));
        actions.appendChild(instBtn);
      }
      top.appendChild(actions);
      row.appendChild(top);

      const progWrap = document.createElement('div');
      progWrap.className = 'image-library-progress';
      progWrap.id = `lib-progress-wrap-${lib.id}`;
      progWrap.hidden = !isBusy;
      const progBar = document.createElement('div');
      progBar.className = 'image-library-progress-bar';
      const progFill = document.createElement('div');
      progFill.className = 'image-library-progress-fill';
      progFill.id = `lib-progress-fill-${lib.id}`;
      progBar.appendChild(progFill);
      const progText = document.createElement('div');
      progText.className = 'image-library-progress-text';
      progText.id = `lib-progress-text-${lib.id}`;
      progWrap.appendChild(progBar);
      progWrap.appendChild(progText);
      row.appendChild(progWrap);

      listEl.appendChild(row);
    });
  }

  const addTile = document.createElement('button');
  addTile.type = 'button';
  addTile.id = 'add-custom-library-btn';
  addTile.className = 'image-library-add-tile';
  const addMeta = document.createElement('div');
  addMeta.className = 'image-library-meta';
  const addName = document.createElement('div');
  addName.className = 'image-library-name';
  addName.textContent = '+ Add Local Folder';
  const addDesc = document.createElement('div');
  addDesc.className = 'image-library-desc';
  addDesc.textContent = 'Choose a folder of your own images on this computer.';
  addMeta.appendChild(addName);
  addMeta.appendChild(addDesc);
  const addCta = document.createElement('span');
  addCta.className = 'image-library-add-cta';
  addCta.textContent = 'Browse Folder';
  addTile.appendChild(addMeta);
  addTile.appendChild(addCta);
  addTile.addEventListener('click', () => {
    addCustomLibraryFolder().catch(() => {});
  });
  listEl.appendChild(addTile);
}

async function loadImageLibraries() {
  try {
    const res = await sendBridgeMessage('LIST_IMAGE_LIBRARIES', {}, 10000);
    if (res && res.ok && Array.isArray(res.libraries)) {
      imageLibrariesCache = res.libraries;
      setImageLibraryStatusText('');
      renderImageLibraries();
    } else {
      renderImageLibraries();
    }
  } catch (_) {
    renderImageLibraries();
  }
}

async function installImageLibrary(libId) {
  if (activeLibraryInstalls.has(libId)) return;
  activeLibraryInstalls.add(libId);
  setImageLibraryStatusText('');
  renderImageLibraries();
  handleImageLibraryProgressEvent({ libraryId: libId, percent: 5, status: 'Starting download...' });

  try {
    const res = await sendBridgeMessage('INSTALL_IMAGE_LIBRARY', { libraryId: libId }, 300000);
    activeLibraryInstalls.delete(libId);
    if (res && res.ok) {
      await loadImageLibraries();
      await loadSystemStorageInfo();
    } else {
      setImageLibraryStatusText(res?.error || 'Failed to install image library.', true);
      renderImageLibraries();
    }
  } catch (err) {
    activeLibraryInstalls.delete(libId);
    setImageLibraryStatusText(err?.message || 'Failed to install image library.', true);
    renderImageLibraries();
  }
}

async function uninstallImageLibrary(libId) {
  setImageLibraryStatusText('');
  try {
    const res = await sendBridgeMessage('UNINSTALL_IMAGE_LIBRARY', { libraryId: libId }, 15000);
    if (res && res.ok) {
      await loadImageLibraries();
      await loadSystemStorageInfo();
    } else {
      setImageLibraryStatusText(res?.error || 'Failed to remove image library.', true);
    }
  } catch (err) {
    setImageLibraryStatusText(err?.message || 'Failed to remove image library.', true);
  }
}

async function addCustomLibraryFolder() {
  const btn = document.getElementById('add-custom-library-btn');
  if (btn) btn.disabled = true;
  setImageLibraryStatusText('Select a folder in the OS dialog...');
  try {
    const res = await sendBridgeMessage('PICK_IMAGE_LIBRARY_FOLDER', {}, 185000);
    if (res && res.ok) {
      setImageLibraryStatusText('');
      await loadImageLibraries();
      await loadSystemStorageInfo();
    } else if (res && res.cancelled) {
      setImageLibraryStatusText('');
    } else {
      setImageLibraryStatusText(res?.error || 'Could not add local folder.', true);
    }
  } catch (err) {
    setImageLibraryStatusText(err?.message || 'Could not add local folder.', true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

function compareSemver(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da !== db) return da < db ? -1 : 1;
  }
  return 0;
}

async function loadSystemStorageInfo() {
  const extVerEl = document.getElementById('sys-ext-version');
  const hostVerEl = document.getElementById('sys-host-version');
  const bellowsEl = document.getElementById('sys-bellows-status');
  const totalEl = document.getElementById('sys-storage-total');
  const modelsEl = document.getElementById('sys-storage-models');
  const libsEl = document.getElementById('sys-storage-libraries');
  const bellowsBytesEl = document.getElementById('sys-storage-bellows');
  const runtimeEl = document.getElementById('sys-storage-runtime');

  let manifestVer = '';
  try {
    manifestVer = ext?.runtime?.getManifest?.()?.version || '';
  } catch (_) {}

  try {
    const res = await sendBridgeMessage('GET_SYSTEM_STORAGE_INFO', {}, 20000);
    const extVer = (res && res.extensionVersion) || manifestVer;
    if (extVerEl) {
      extVerEl.textContent = extVer ? `v${extVer}` : '-';
      const latestExtVer = (res && res.latestExtensionVersion) || '';
      if (!extVer) {
        extVerEl.className = 'sys-info-value is-muted';
      } else if (latestExtVer && compareSemver(extVer, latestExtVer) < 0) {
        extVerEl.className = 'sys-info-value is-outdated';
      } else {
        extVerEl.className = 'sys-info-value is-ok';
      }
    }

    if (res && res.connected && res.ok) {
      if (hostVerEl) {
        hostVerEl.textContent = res.hostVersion ? `v${res.hostVersion}` : 'Connected';
        const hostOutdated = Boolean(res.hostOutdated)
          || Boolean(res.latestHostVersion && res.hostVersion && compareSemver(res.hostVersion, res.latestHostVersion) < 0);
        hostVerEl.className = hostOutdated ? 'sys-info-value is-outdated' : 'sys-info-value is-ok';
      }
      if (bellowsEl) {
        bellowsEl.textContent = res.bellowsInstalled ? 'Installed' : 'Not installed';
        if (!res.bellowsInstalled) {
          bellowsEl.className = 'sys-info-value is-muted';
        } else {
          bellowsEl.className = res.bellowsOutdated ? 'sys-info-value is-outdated' : 'sys-info-value is-ok';
        }
      }
      const st = res.storage || {};
      if (totalEl) totalEl.textContent = formatBytesHuman(st.totalBytes);
      if (modelsEl) modelsEl.textContent = formatBytesHuman(st.modelsBytes);
      if (libsEl) libsEl.textContent = formatBytesHuman(st.librariesBytes);
      if (bellowsBytesEl) bellowsBytesEl.textContent = formatBytesHuman(st.bellowsBytes);
      if (runtimeEl) runtimeEl.textContent = formatBytesHuman(st.runtimeBytes);
    } else {
      if (hostVerEl) {
        hostVerEl.textContent = 'Not connected';
        hostVerEl.className = 'sys-info-value is-muted';
      }
      if (bellowsEl) {
        bellowsEl.textContent = 'Unavailable';
        bellowsEl.className = 'sys-info-value is-muted';
      }
      if (totalEl) totalEl.textContent = '-';
      if (modelsEl) modelsEl.textContent = '-';
      if (libsEl) libsEl.textContent = '-';
      if (bellowsBytesEl) bellowsBytesEl.textContent = '-';
      if (runtimeEl) runtimeEl.textContent = '-';
    }
  } catch (_) {
    if (extVerEl) {
      extVerEl.textContent = manifestVer ? `v${manifestVer}` : '-';
      extVerEl.className = manifestVer ? 'sys-info-value is-ok' : 'sys-info-value is-muted';
    }
  }
}

// Immediate execution if DOM is ready, or on DOMContentLoaded
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
