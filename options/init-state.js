// Synchronous frame-0 popup sizing, warm MV2 bootstrap grab, and parallel MV3 pre-fetch (zero disk localStorage reads in <head>)
(function () {
  'use strict';
  const ext = typeof browser !== 'undefined' ? browser : (typeof chrome !== 'undefined' ? chrome : null);

  let isPopupView = false;
  try {
    const search = typeof location !== 'undefined' ? (location.search || '') : '';
    if (search.includes('fullpage=1')) {
      isPopupView = false;
    } else if (search.includes('popup=1')) {
      isPopupView = true;
    } else if (ext && ext.extension && typeof ext.extension.getViews === 'function') {
      const popups = ext.extension.getViews({ type: 'popup' });
      isPopupView = Array.isArray(popups) && popups.includes(window);
    } else {
      isPopupView = window.innerWidth > 0 && window.innerWidth < 680;
    }
  } catch (_) {
    isPopupView = window.innerWidth > 0 && window.innerWidth < 680;
  }

  const docEl = document.documentElement;
  if (docEl && docEl.classList) {
    docEl.classList.add(isPopupView ? 'is-popup' : 'is-fullpage');
  }
  globalThis.__fvfIsPopupView = isPopupView;

  let warmBootstrap = null;
  try {
    if (ext && ext.extension && typeof ext.extension.getBackgroundPage === 'function') {
      const bg = ext.extension.getBackgroundPage();
      if (bg && typeof bg.__fvfGetPopupBootstrap === 'function') {
        warmBootstrap = bg.__fvfGetPopupBootstrap();
      }
    }
  } catch (_) {
    warmBootstrap = null;
  }
  globalThis.__fvfWarmBootstrap = warmBootstrap || null;

  if (warmBootstrap && warmBootstrap.settingsLoaded) {
    const applyWarmHeader = () => {
      try {
        const runStateEl = document.getElementById('run-state');
        const runStateTextEl = document.getElementById('run-state-text');
        const calloutEl = document.getElementById('host-disconnected-callout');
        if (!runStateEl || !runStateTextEl) return;
        const connected = Boolean(warmBootstrap.hostConnected);
        const s = warmBootstrap.settings || {};
        const act = warmBootstrap.activity || {};
        if (!connected) {
          runStateEl.className = 'run-state disconnected';
          runStateTextEl.textContent = 'No Native Host Detected';
        } else if (s.enabled === false) {
          runStateEl.className = 'run-state paused';
          runStateTextEl.textContent = 'Paused (Disabled)';
          if (calloutEl) calloutEl.hidden = true;
        } else if (act.isPaused) {
          runStateEl.className = 'run-state paused';
          runStateTextEl.textContent = 'Paused';
          if (calloutEl) calloutEl.hidden = true;
        } else if (act.isLoading) {
          runStateEl.className = 'run-state loading';
          runStateTextEl.textContent = act.activeCount > 0 ? `Classifying (${act.activeCount})` : 'Classifying';
          if (calloutEl) calloutEl.hidden = true;
        } else {
          runStateEl.className = 'run-state idle';
          runStateTextEl.textContent = 'Idle';
          if (calloutEl) calloutEl.hidden = true;
        }
      } catch (_) {}
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', applyWarmHeader, { once: true });
    } else {
      applyWarmHeader();
    }
    return;
  }

  // MV3 / cold background fallback: kick off IPC + storage reads in parallel with HTML/CSS parsing
  const SETTINGS_KEYS = [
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
  const LOCAL_KEYS = SETTINGS_KEYS.concat([
    'communityReportingEnabled',
    'communityHfToken',
    'communityHfUsername',
    'fvf_last_host_connected'
  ]);

  try {
    globalThis.__fvfEarlyBootstrapPromise =
      ext && ext.runtime && typeof ext.runtime.sendMessage === 'function'
        ? Promise.resolve(ext.runtime.sendMessage({ type: 'GET_POPUP_BOOTSTRAP' })).catch(() => null)
        : Promise.resolve(null);
  } catch (_) {
    globalThis.__fvfEarlyBootstrapPromise = Promise.resolve(null);
  }

  try {
    const syncArea = ext && ext.storage && ext.storage.sync;
    const localArea = ext && ext.storage && ext.storage.local;
    const safeGet = (area, keys) => {
      if (!area || typeof area.get !== 'function') return Promise.resolve({});
      try {
        return Promise.resolve(area.get(keys)).then((v) => (v && typeof v === 'object' ? v : {})).catch(() => ({}));
      } catch (_) {
        return Promise.resolve({});
      }
    };
    globalThis.__fvfEarlyStoragePromise = Promise.all([
      safeGet(syncArea, SETTINGS_KEYS),
      safeGet(localArea, LOCAL_KEYS)
    ]);
  } catch (_) {
    globalThis.__fvfEarlyStoragePromise = Promise.resolve([{}, {}]);
  }
})();
