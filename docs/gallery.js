/**
 * Fire vs Fire - Image Library Gallery Page
 * Displays full-bleed cards with transparent dark name bars, Options-style capsule toggles,
 * library switcher dropdown, disabled items curation list modal, lightbox arrow navigation,
 * ember background, and infinite scroll loading.
 */

const PAGE_SIZE = 24;
const pendingBridgeCalls = new Map();

window.addEventListener('message', (event) => {
  if (event.source !== window) return;
  const data = event.data;
  if (!data || data.source !== 'fvf-extension-bridge') return;
  if (data.requestId && pendingBridgeCalls.has(data.requestId)) {
    const entry = pendingBridgeCalls.get(data.requestId);
    clearTimeout(entry.timer);
    pendingBridgeCalls.delete(data.requestId);
    entry.resolve(data.response || { ok: false, error: 'Empty bridge response' });
  }
});

function sendBridgeMessage(action, payload = {}, timeoutMs = 20000) {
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
    const requestId = 'gal-' + Math.random().toString(36).slice(2) + '-' + Date.now();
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
        requestId,
        action,
        payload
      },
      '*'
    );
  });
}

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

function initEmberCanvas() {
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

const state = {
  libraryId: new URLSearchParams(window.location.search).get('libraryId') || '',
  offset: 0,
  filter: 'all',
  query: '',
  filteredCount: 0,
  hasMore: false,
  isLoading: false,
  loadedKeys: new Set(),
  displayedItems: [],
  activeLightboxIndex: -1,
  disabledListItems: []
};

let loadGeneration = 0;
let lightboxRequestGen = 0;

function showStatus(text, isError = false) {
  const statusEl = document.getElementById('gallery-status');
  if (!statusEl) return;
  if (!text) {
    statusEl.hidden = true;
    statusEl.textContent = '';
    statusEl.classList.remove('is-error');
    return;
  }
  statusEl.hidden = false;
  statusEl.textContent = text;
  statusEl.classList.toggle('is-error', Boolean(isError));
}

function setLoadingMore(visible) {
  const el = document.getElementById('gallery-load-more');
  if (el) el.hidden = !visible;
}

function updateLightboxNavButtons() {
  const prevBtn = document.getElementById('lightbox-prev-btn');
  const nextBtn = document.getElementById('lightbox-next-btn');
  const idx = state.activeLightboxIndex;
  if (prevBtn) {
    prevBtn.hidden = idx <= 0;
  }
  if (nextBtn) {
    const hasNextLoaded = idx >= 0 && idx + 1 < state.displayedItems.length;
    nextBtn.hidden = !(hasNextLoaded || state.hasMore);
  }
}

function openLightboxByIndex(index) {
  if (index < 0 || index >= state.displayedItems.length) return;
  const item = state.displayedItems[index];
  state.activeLightboxIndex = index;

  const lb = document.getElementById('gallery-lightbox');
  const titleEl = document.getElementById('lightbox-title');
  const metaEl = document.getElementById('lightbox-meta');
  const imgEl = document.getElementById('lightbox-img');
  const toggleEl = document.getElementById('lightbox-enable-toggle');
  const toggleWrap = document.getElementById('lightbox-toggle-wrap');
  if (!lb || !imgEl || !item) return;

  const gen = ++lightboxRequestGen;
  if (titleEl) titleEl.textContent = item.name || item.imageKey || '';
  if (metaEl) {
    const statusLabel = item.disabled ? 'Disabled' : 'Enabled';
    const totalLabel = state.filteredCount || state.displayedItems.length;
    metaEl.textContent = `${index + 1} / ${totalLabel} · ${statusLabel}`;
  }
  if (toggleEl) {
    toggleEl.disabled = false;
    toggleEl.checked = !item.disabled;
  }
  if (toggleWrap) {
    toggleWrap.title = item.disabled
      ? 'Disabled from selection (toggle on to allow)'
      : 'Enabled for selection (toggle off to disable)';
  }
  imgEl.style.filter = item.disabled ? 'grayscale(85%) brightness(0.6)' : '';
  imgEl.src = item.thumbUrl || '';
  imgEl.alt = item.name || '';
  lb.hidden = false;
  updateLightboxNavButtons();

  sendBridgeMessage('GET_IMAGE_LIBRARY_ITEM_FULL', {
    libraryId: state.libraryId,
    imageKey: item.imageKey
  }, 25000).then((res) => {
    if (gen !== lightboxRequestGen || lb.hidden) return;
    if (res && res.ok && res.dataUrl) {
      imgEl.src = res.dataUrl;
    }
  }).catch(() => {});
}

async function navigateLightbox(delta) {
  const lb = document.getElementById('gallery-lightbox');
  if (!lb || lb.hidden) return;

  const nextIdx = state.activeLightboxIndex + delta;
  if (nextIdx < 0) return;

  if (nextIdx < state.displayedItems.length) {
    openLightboxByIndex(nextIdx);
    // Preload next batch seamlessly when nearing end of loaded items
    if (delta > 0 && nextIdx >= state.displayedItems.length - 4 && state.hasMore && !state.isLoading) {
      loadGalleryPage({ append: true }).then(() => updateLightboxNavButtons()).catch(() => {});
    }
    return;
  }

  if (delta > 0 && state.hasMore) {
    await loadGalleryPage({ append: true });
    if (nextIdx < state.displayedItems.length && !lb.hidden) {
      openLightboxByIndex(nextIdx);
    } else {
      updateLightboxNavButtons();
    }
  }
}

function closeLightbox() {
  lightboxRequestGen += 1;
  state.activeLightboxIndex = -1;
  const lb = document.getElementById('gallery-lightbox');
  const imgEl = document.getElementById('lightbox-img');
  if (lb) lb.hidden = true;
  if (imgEl) imgEl.removeAttribute('src');
}

function buildCardElement(item) {
  const card = document.createElement('article');
  card.className = `gallery-card${item.disabled ? ' is-disabled' : ''}`;
  card.dataset.imageKey = item.imageKey;

  const stage = document.createElement('div');
  stage.className = 'gallery-thumb-stage';
  stage.title = 'Click to enlarge preview';

  const img = document.createElement('img');
  img.loading = 'lazy';
  img.decoding = 'async';
  img.src = item.thumbUrl || '';
  img.alt = item.name || item.imageKey;
  stage.appendChild(img);

  const pill = document.createElement('span');
  pill.className = 'gallery-disabled-pill';
  pill.textContent = 'Disabled';
  pill.hidden = !item.disabled;
  stage.appendChild(pill);

  stage.addEventListener('click', () => {
    const idx = state.displayedItems.findIndex((it) => it.imageKey === item.imageKey);
    openLightboxByIndex(idx >= 0 ? idx : 0);
  });

  const footer = document.createElement('div');
  footer.className = 'gallery-card-footer';

  const nameEl = document.createElement('div');
  nameEl.className = 'gallery-card-name';
  nameEl.textContent = item.name || item.imageKey;
  nameEl.title = item.name || item.imageKey;

  const toggleLabel = document.createElement('label');
  toggleLabel.className = 'switch';
  toggleLabel.title = item.disabled
    ? 'Disabled from selection (toggle on to allow)'
    : 'Enabled for selection (toggle off to disable)';

  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.checked = !item.disabled;
  checkbox.setAttribute('aria-label', `Enable ${item.name || item.imageKey} for selection`);

  const track = document.createElement('span');
  track.className = 'capsule-track';
  track.setAttribute('aria-hidden', 'true');
  const thumb = document.createElement('span');
  thumb.className = 'capsule-thumb';
  thumb.innerHTML = '<span class="capsule-dots"><i></i><i></i><i></i></span>';
  track.appendChild(thumb);

  checkbox.addEventListener('change', async () => {
    const nextDisabled = !checkbox.checked;
    checkbox.disabled = true;
    const res = await sendBridgeMessage('SET_IMAGE_LIBRARY_ITEM_DISABLED', {
      libraryId: state.libraryId,
      imageKey: item.imageKey,
      disabled: nextDisabled
    }, 15000);
    checkbox.disabled = false;

    if (!res || !res.ok) {
      checkbox.checked = !nextDisabled;
      showStatus(res?.error || 'Failed updating image state.', true);
      return;
    }

    item.disabled = nextDisabled;
    card.classList.toggle('is-disabled', nextDisabled);
    pill.hidden = !nextDisabled;
    toggleLabel.title = nextDisabled
      ? 'Disabled from selection (toggle on to allow)'
      : 'Enabled for selection (toggle off to disable)';

    if (state.filter !== 'all') {
      resetAndLoadGallery().catch(() => {});
    }
  });

  toggleLabel.appendChild(checkbox);
  toggleLabel.appendChild(track);

  footer.appendChild(nameEl);
  footer.appendChild(toggleLabel);

  card.appendChild(stage);
  card.appendChild(footer);
  return card;
}

function isSentinelNearViewport() {
  const sentinel = document.getElementById('gallery-scroll-sentinel');
  if (!sentinel) return false;
  const rect = sentinel.getBoundingClientRect();
  return rect.top <= window.innerHeight + 500;
}

async function loadGalleryPage({ append = false } = {}) {
  if (!state.libraryId) {
    showStatus('No library selected.', true);
    return;
  }
  if (append && (state.isLoading || !state.hasMore)) return;

  const gen = append ? loadGeneration : ++loadGeneration;
  state.isLoading = true;
  if (append) {
    setLoadingMore(true);
  } else {
    state.offset = 0;
    state.hasMore = false;
    state.loadedKeys.clear();
    state.displayedItems = [];
    const gridEl = document.getElementById('gallery-grid');
    if (gridEl) gridEl.innerHTML = '';
    setLoadingMore(false);
    showStatus('Loading images...');
  }

  const res = await sendBridgeMessage('GET_IMAGE_LIBRARY_ITEMS', {
    libraryId: state.libraryId,
    offset: state.offset,
    limit: PAGE_SIZE,
    filter: state.filter,
    query: state.query
  }, 25000);

  if (gen !== loadGeneration) return;
  state.isLoading = false;
  setLoadingMore(false);

  if (!res || !res.ok) {
    if (!append) {
      const gridEl = document.getElementById('gallery-grid');
      if (gridEl) gridEl.innerHTML = '';
      showStatus(res?.error || 'Could not load image library.', true);
    }
    return;
  }

  document.title = `Fire vs Fire - ${res.libraryName || state.libraryId} Gallery`;
  state.filteredCount = Number(res.filteredCount) || 0;

  const items = Array.isArray(res.items) ? res.items : [];
  const gridEl = document.getElementById('gallery-grid');
  if (!append && items.length === 0) {
    showStatus('No images match the current filter.');
    state.hasMore = false;
    return;
  }

  showStatus('');
  if (gridEl) {
    const frag = document.createDocumentFragment();
    items.forEach((item) => {
      if (state.loadedKeys.has(item.imageKey)) return;
      state.loadedKeys.add(item.imageKey);
      state.displayedItems.push(item);
      frag.appendChild(buildCardElement(item));
    });
    gridEl.appendChild(frag);
  }

  state.offset += items.length;
  state.hasMore = items.length > 0 && state.offset < state.filteredCount;

  if (state.hasMore) {
    requestAnimationFrame(() => {
      if (gen === loadGeneration && isSentinelNearViewport()) {
        loadGalleryPage({ append: true }).catch(() => {});
      }
    });
  }
}

function resetAndLoadGallery() {
  return loadGalleryPage({ append: false });
}

function formatDisabledListForClipboard(items) {
  if (!items || !items.length) return '';
  return items
    .map((it) => {
      const link = it.url || it.path || it.imageKey;
      return `${it.name || it.imageKey} | ${link}`;
    })
    .join('\n');
}

function syncCardStateInGrid(imageKey, disabled) {
  const item = state.displayedItems.find((it) => it.imageKey === imageKey);
  if (item) item.disabled = disabled;

  const card = document.querySelector(`.gallery-card[data-image-key="${CSS.escape(imageKey)}"]`);
  if (!card) return;
  card.classList.toggle('is-disabled', disabled);
  const pill = card.querySelector('.gallery-disabled-pill');
  if (pill) pill.hidden = !disabled;
  const cb = card.querySelector('input[type="checkbox"]');
  if (cb) cb.checked = !disabled;
}

async function openDisabledListModal() {
  const modal = document.getElementById('gallery-list-modal');
  const titleEl = document.getElementById('gallery-list-title');
  const subEl = document.getElementById('gallery-list-subtitle');
  const bodyEl = document.getElementById('gallery-list-body');
  const copyBtn = document.getElementById('gallery-list-copy-btn');
  if (!modal || !bodyEl) return;

  modal.hidden = false;
  bodyEl.innerHTML = '<div class="gallery-list-empty">Loading disabled images...</div>';
  if (copyBtn) copyBtn.disabled = true;

  const res = await sendBridgeMessage('GET_DISABLED_IMAGE_LIBRARY_ITEMS', {
    libraryId: state.libraryId
  }, 15000);

  if (!res || !res.ok) {
    bodyEl.innerHTML = `<div class="gallery-list-empty">${res?.error || 'Could not load disabled images.'}</div>`;
    return;
  }

  const items = Array.isArray(res.items) ? res.items : [];
  state.disabledListItems = items;
  if (titleEl) titleEl.textContent = `Disabled Images (${items.length})`;
  if (subEl) subEl.textContent = `${res.libraryName || state.libraryId} - copy this list to remove these images from the public pack`;
  if (copyBtn) {
    copyBtn.disabled = items.length === 0;
    copyBtn.textContent = 'Copy list';
  }

  bodyEl.innerHTML = '';
  if (!items.length) {
    bodyEl.innerHTML = '<div class="gallery-list-empty">No images are disabled in this library.</div>';
    return;
  }

  items.forEach((item) => {
    const row = document.createElement('div');
    row.className = 'gallery-list-row';

    const meta = document.createElement('div');
    meta.className = 'gallery-list-row-meta';

    const nameEl = document.createElement('div');
    nameEl.className = 'gallery-list-row-name';
    nameEl.textContent = item.name || item.imageKey;

    const urlEl = document.createElement('div');
    urlEl.className = 'gallery-list-row-url';
    if (item.url && /^https?:\/\//i.test(item.url)) {
      const a = document.createElement('a');
      a.href = item.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = item.url;
      urlEl.appendChild(a);
    } else {
      urlEl.textContent = item.path || item.imageKey;
    }

    meta.appendChild(nameEl);
    meta.appendChild(urlEl);

    const enableBtn = document.createElement('button');
    enableBtn.type = 'button';
    enableBtn.className = 'btn-ember-outline gallery-list-enable-btn';
    enableBtn.textContent = 'Enable';
    enableBtn.addEventListener('click', async () => {
      enableBtn.disabled = true;
      const togRes = await sendBridgeMessage('SET_IMAGE_LIBRARY_ITEM_DISABLED', {
        libraryId: state.libraryId,
        imageKey: item.imageKey,
        disabled: false
      }, 15000);
      if (togRes && togRes.ok) {
        state.disabledListItems = state.disabledListItems.filter((it) => it.imageKey !== item.imageKey);
        row.remove();
        syncCardStateInGrid(item.imageKey, false);
        if (titleEl) titleEl.textContent = `Disabled Images (${state.disabledListItems.length})`;
        if (copyBtn) copyBtn.disabled = state.disabledListItems.length === 0;
        if (!state.disabledListItems.length) {
          bodyEl.innerHTML = '<div class="gallery-list-empty">No images are disabled in this library.</div>';
        }
        if (state.filter === 'disabled') {
          resetAndLoadGallery().catch(() => {});
        }
      } else {
        enableBtn.disabled = false;
      }
    });

    row.appendChild(meta);
    row.appendChild(enableBtn);
    bodyEl.appendChild(row);
  });
}

function closeDisabledListModal() {
  const modal = document.getElementById('gallery-list-modal');
  if (modal) modal.hidden = true;
}

async function populateLibraryDropdown() {
  const selectEl = document.getElementById('gallery-library-select');
  if (!selectEl) return;

  const res = await sendBridgeMessage('LIST_IMAGE_LIBRARIES', {}, 10000);
  const libs = res && res.ok && Array.isArray(res.libraries) ? res.libraries : [];
  const installed = libs.filter((lib) => lib && lib.installed);

  selectEl.innerHTML = '';
  if (!installed.length) {
    const opt = document.createElement('option');
    opt.value = state.libraryId || '';
    opt.textContent = state.libraryId || 'No installed libraries';
    selectEl.appendChild(opt);
    return;
  }

  installed.forEach((lib) => {
    const opt = document.createElement('option');
    opt.value = lib.id;
    opt.textContent = lib.name || lib.id;
    selectEl.appendChild(opt);
  });

  if (state.libraryId && installed.some((lib) => lib.id === state.libraryId)) {
    selectEl.value = state.libraryId;
  } else {
    state.libraryId = installed[0].id;
    selectEl.value = state.libraryId;
    const url = new URL(window.location.href);
    url.searchParams.set('libraryId', state.libraryId);
    window.history.replaceState({}, '', url.toString());
  }
}

function initInfiniteScroll() {
  const sentinel = document.getElementById('gallery-scroll-sentinel');
  if (sentinel && typeof IntersectionObserver !== 'undefined') {
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && !state.isLoading && state.hasMore) {
          loadGalleryPage({ append: true }).catch(() => {});
        }
      },
      { rootMargin: '500px 0px' }
    );
    observer.observe(sentinel);
  }

  let scrollCheckRaf = null;
  window.addEventListener(
    'scroll',
    () => {
      if (scrollCheckRaf !== null || state.isLoading || !state.hasMore) return;
      scrollCheckRaf = requestAnimationFrame(() => {
        scrollCheckRaf = null;
        if (!state.isLoading && state.hasMore && isSentinelNearViewport()) {
          loadGalleryPage({ append: true }).catch(() => {});
        }
      });
    },
    { passive: true }
  );
}

async function initGallery() {
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      initEmberCanvas();
    });
  });
  requestAnimationFrame(loadWebFontsIfHttp);
  initInfiniteScroll();

  const selectEl = document.getElementById('gallery-library-select');
  if (selectEl) {
    selectEl.addEventListener('change', () => {
      const nextId = selectEl.value;
      if (!nextId || nextId === state.libraryId) return;
      state.libraryId = nextId;
      const url = new URL(window.location.href);
      url.searchParams.set('libraryId', nextId);
      window.history.replaceState({}, '', url.toString());
      window.scrollTo({ top: 0 });
      resetAndLoadGallery().catch(() => {});
    });
  }

  const listBtn = document.getElementById('gallery-list-btn');
  if (listBtn) {
    listBtn.addEventListener('click', () => {
      openDisabledListModal().catch(() => {});
    });
  }

  const listBackdrop = document.getElementById('gallery-list-backdrop');
  const listCloseBtn = document.getElementById('gallery-list-close-btn');
  const listCopyBtn = document.getElementById('gallery-list-copy-btn');
  if (listBackdrop) listBackdrop.addEventListener('click', closeDisabledListModal);
  if (listCloseBtn) listCloseBtn.addEventListener('click', closeDisabledListModal);
  if (listCopyBtn) {
    listCopyBtn.addEventListener('click', async () => {
      const text = formatDisabledListForClipboard(state.disabledListItems);
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        listCopyBtn.textContent = 'Copied!';
        setTimeout(() => {
          listCopyBtn.textContent = 'Copy list';
        }, 1800);
      } catch (_) {}
    });
  }

  const searchInput = document.getElementById('gallery-search');
  let searchTimer = null;
  if (searchInput) {
    searchInput.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        state.query = searchInput.value.trim();
        resetAndLoadGallery().catch(() => {});
      }, 220);
    });
  }

  document.querySelectorAll('.gallery-filter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.gallery-filter-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.filter = btn.dataset.filter || 'all';
      resetAndLoadGallery().catch(() => {});
    });
  });

  const lbBackdrop = document.getElementById('gallery-lightbox-backdrop');
  const lbClose = document.getElementById('lightbox-close-btn');
  const lbPrev = document.getElementById('lightbox-prev-btn');
  const lbNext = document.getElementById('lightbox-next-btn');
  const lbToggle = document.getElementById('lightbox-enable-toggle');
  const lbToggleWrap = document.getElementById('lightbox-toggle-wrap');
  const lbMeta = document.getElementById('lightbox-meta');
  const lbImg = document.getElementById('lightbox-img');
  if (lbBackdrop) lbBackdrop.addEventListener('click', closeLightbox);
  if (lbClose) lbClose.addEventListener('click', closeLightbox);
  if (lbPrev) lbPrev.addEventListener('click', () => navigateLightbox(-1).catch(() => {}));
  if (lbNext) lbNext.addEventListener('click', () => navigateLightbox(1).catch(() => {}));
  if (lbToggle) {
    lbToggle.addEventListener('change', async () => {
      const idx = state.activeLightboxIndex;
      const item = idx >= 0 && idx < state.displayedItems.length ? state.displayedItems[idx] : null;
      if (!item) return;
      const nextDisabled = !lbToggle.checked;
      lbToggle.disabled = true;
      const res = await sendBridgeMessage('SET_IMAGE_LIBRARY_ITEM_DISABLED', {
        libraryId: state.libraryId,
        imageKey: item.imageKey,
        disabled: nextDisabled
      }, 15000);
      lbToggle.disabled = false;

      if (!res || !res.ok) {
        lbToggle.checked = !nextDisabled;
        showStatus(res?.error || 'Failed updating image state.', true);
        return;
      }

      syncCardStateInGrid(item.imageKey, nextDisabled);
      if (state.activeLightboxIndex === idx) {
        if (lbMeta) {
          const totalLabel = state.filteredCount || state.displayedItems.length;
          lbMeta.textContent = `${idx + 1} / ${totalLabel} · ${nextDisabled ? 'Disabled' : 'Enabled'}`;
        }
        if (lbToggleWrap) {
          lbToggleWrap.title = nextDisabled
            ? 'Disabled from selection (toggle on to allow)'
            : 'Enabled for selection (toggle off to disable)';
        }
        if (lbImg) {
          lbImg.style.filter = nextDisabled ? 'grayscale(85%) brightness(0.6)' : '';
        }
      }
    });
  }

  document.addEventListener('keydown', (e) => {
    const lb = document.getElementById('gallery-lightbox');
    const listModal = document.getElementById('gallery-list-modal');
    if (e.key === 'Escape') {
      if (lb && !lb.hidden) closeLightbox();
      if (listModal && !listModal.hidden) closeDisabledListModal();
      return;
    }
    if (lb && !lb.hidden) {
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        navigateLightbox(-1).catch(() => {});
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        navigateLightbox(1).catch(() => {});
      }
    }
  });

  if (state.libraryId) {
    await Promise.all([
      populateLibraryDropdown().catch(() => {}),
      resetAndLoadGallery().catch(() => {})
    ]);
  } else {
    await populateLibraryDropdown().catch(() => {});
    await resetAndLoadGallery().catch(() => {});
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initGallery);
} else {
  initGallery();
}
