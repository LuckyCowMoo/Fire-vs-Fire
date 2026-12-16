(function () {
  'use strict';

/* global browser, chrome, FVFVisualEffects, FVFEnsembles */
const ext = typeof browser !== 'undefined' ? browser : chrome;
const VE = globalThis.FVFVisualEffects;
const ENS = globalThis.FVFEnsembles;

const perfT0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
const perfMarks = [];
let lastPerfMilestone = 'script_start';
let hitchWatcherRafId = null;

function perfMark(label, extra = null) {
  lastPerfMilestone = label;
  const entry = { label, t: Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - perfT0) };
  if (extra && typeof extra === 'object') {
    Object.assign(entry, extra);
  }
  perfMarks.push(entry);
  if (perfMarks.length > 40) {
    perfMarks.shift();
  }
}

function stopStartupHitchWatcher() {
  if (hitchWatcherRafId !== null) {
    cancelAnimationFrame(hitchWatcherRafId);
    hitchWatcherRafId = null;
  }
}

(function startStartupHitchWatcher() {
  if (typeof requestAnimationFrame !== 'function') return;
  let prevAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const tick = (now) => {
    hitchWatcherRafId = null;
    if (document.hidden) return;
    const gapMs = Math.round(now - prevAt);
    prevAt = now;
    if (gapMs > 80) {
      console.warn('[FvF Popup Perf] Hitch detected:', {
        gapMs,
        atMs: Math.round(now - perfT0),
        lastMilestone: lastPerfMilestone,
        marks: perfMarks.slice(-8)
      });
    }
    if ((now - perfT0) < 4000) {
      hitchWatcherRafId = requestAnimationFrame(tick);
    }
  };
  hitchWatcherRafId = requestAnimationFrame(tick);
})();

const PREVIEW_IMAGE_PATH = 'options/preview-fire.jpg';
const LOREM =
  "The crowd was quiet, rather pleased than otherwise; whew'd and whistled when the breeze came as if to encourage it: 'there's a flare-up (what we call shine) for the House o' Lords.'—'A judgment for the Poor-Law Bill!'—'There go their hacts' (acts)! Such exclamations seemed to be the prevailing ones. A man sorry I did not anywhere see.";

const MODE_ICONS = {
  off:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 6c3.79 0 7.17 2.13 8.82 5.5-.64 1.35-1.58 2.53-2.74 3.47l1.47 1.47c1.44-1.24 2.58-2.85 3.25-4.71C21.27 7.11 17 4 12 4c-1.27 0-2.49.2-3.64.57l1.65 1.65C10.66 6.09 11.32 6 12 6zm-1.07 1.14L13 9.21c.57.25 1.03.71 1.28 1.28l2.07 2.07c.08-.32.13-.66.13-1.01 0-2.21-1.79-4-4-4-.35 0-.69.05-1.01.13zM3.27 2.27 2 3.54l2.52 2.52C3.08 8.2 1.78 10.02 1 12c1.73 4.39 6 7.5 11 7.5 1.55 0 3.03-.3 4.38-.84l2.89 2.89 1.27-1.27L3.27 2.27zM7.53 9.8l1.55 1.55c-.05.21-.08.43-.08.65 0 1.66 1.34 3 3 3 .22 0 .44-.03.65-.08l1.55 1.55c-.67.33-1.41.53-2.2.53-2.76 0-5-2.24-5-5 0-.79.2-1.53.53-2.2z"/></svg>',
  hover:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13.64 21.97a.99.99 0 0 1-1.33-.47l-2.18-4.74-2.51 2.02c-.17.14-.38.22-.61.22a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1c.23 0 .44.08.62.22l2.51 2.02 2.18-4.74a1 1 0 0 1 1.33-.47c.41.2.67.62.67 1.08v16.86c0 .46-.26.88-.67 1.08z"/></svg>',
  always:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 12V4h1c.55 0 1-.45 1-1V2c0-.55-.45-1-1-1H7c-.55 0-1 .45-1 1v1c0 .55.45 1 1 1h1v8l-2 2v2h5.2v6h1.6v-6H18v-2l-2-2z"/></svg>'
};

const enabledInput = document.getElementById('enabled');
const altTextOnlyInput = document.getElementById('altTextOnly');
const ignoreSmallImagesInput = document.getElementById('ignoreSmallImages');
const investigatorInput = document.getElementById('investigator');
const minImageDimensionInput = document.getElementById('minImageDimension');
const minImageDimensionValue = document.getElementById('minImageDimensionValue');
const classificationDelayInput = document.getElementById('classificationDelay');
const classificationDelayValue = document.getElementById('classificationDelayValue');
const imageCaptureQualityInput = document.getElementById('imageCaptureQuality');
const imageCaptureQualityValue = document.getElementById('imageCaptureQualityValue');
const verboseLogsInput = document.getElementById('verboseLogs');
const lazyLoadInput = document.getElementById('lazyLoad');
const disableUpdateNotificationsInput = document.getElementById('disableUpdateNotifications');
const cornerDockedBadgeInput = document.getElementById('cornerDockedBadge');
const enableManualBlurContextMenuInput = document.getElementById('enableManualBlurContextMenu');
const orangeCategoryHighlightsInput = document.getElementById('orangeCategoryHighlights');
const disableOptionParticlesInput = document.getElementById('disableOptionParticles');
const minTextLengthInput = document.getElementById('minTextLength');
const minTextLengthValue = document.getElementById('minTextLengthValue');

const pauseOnBatteryInput = document.getElementById('pauseOnBattery');
const batteryThresholdSelect = document.getElementById('batteryThreshold');
const pauseOnVramPressureInput = document.getElementById('pauseOnVramPressure');

function syncBatteryThresholdAppearance() {
  if (!batteryThresholdSelect) return;
  const val = parseInt(batteryThresholdSelect.value || '0', 10) || 0;
  batteryThresholdSelect.classList.toggle('is-active', val > 0);
}

let isHostConnected = false;
let calloutAllowed = false;
let modelsCheckCompleted = false;

function updateCalloutVisibility() {
  const calloutEl = document.getElementById('host-disconnected-callout');
  if (calloutEl) {
    calloutEl.hidden = !calloutAllowed || isHostConnected;
  }
  const noClassifiersEl = document.getElementById('no-classifiers-callout');
  if (noClassifiersEl) {
    const hasModels = Array.isArray(availableClassifiers) && availableClassifiers.length > 0;
    noClassifiersEl.hidden = !(isHostConnected && modelsCheckCompleted && !hasModels);
  }
}

// Wait 3 seconds before allowing the disconnected callout to appear
setTimeout(() => {
  calloutAllowed = true;
  updateCalloutVisibility();
}, 3000);
let isClassifying = false;
let classifyCount = 0;
let isPowerPaused = false;
let currentPowerStatus = null;
let disableUpdateNotifications = false;
let orangeCategoryHighlights = false;
let disableOptionParticles = false;

function shouldSkipOptionParticles() {
  return prefersReducedMotion || disableOptionParticles;
}
let settingsLoaded = false;
let latestUpdateStatus = null;
let availableImageLibraries = [];

const modelStatusEl = document.getElementById('model-status');
const updateBannerWrapEl = document.getElementById('update-banner-wrap');
const hostUpdateBannerBtn = document.getElementById('host-update-banner-btn');
const classifierUpdateBannerBtn = document.getElementById('classifier-update-banner-btn');
const updateBannerStatusEl = document.getElementById('update-banner-status');

const categoryStripWrapEl = document.getElementById('category-strip-wrap');
const categoryStripEl = document.getElementById('category-strip');
const categoryStageEl = document.getElementById('category-stage');
const categoryPanelEl = document.getElementById('category-panel');
const addEnsembleBtn = document.getElementById('add-ensemble');
const runStateEl = document.getElementById('run-state');
const runStateTextEl = document.getElementById('run-state-text');
const statusLogoEl = document.getElementById('status-logo');
const particleLayerEl = document.getElementById('particle-layer');
const particleBackLayerEl = document.getElementById('particle-back-layer');

const PARTICLE_COLORS = ['#ff4400', '#ff6622', '#ff8833', '#ffaa44', '#ff0064', '#ff5722'];
const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const lastPointer = { x: 0, y: 0 };
let lastColorParticleAt = 0;

function trackPointerPosition() {
  document.addEventListener(
    'pointermove',
    (event) => {
      lastPointer.x = event.clientX;
      lastPointer.y = event.clientY;
    },
    { passive: true }
  );
}

function clampChannel(value) {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function varyRgb({ r, g, b }, variance = 22) {
  const jitter = () => (Math.random() - 0.5) * variance * 2;
  return {
    r: clampChannel(r + jitter()),
    g: clampChannel(g + jitter()),
    b: clampChannel(b + jitter())
  };
}

function rgbToCss({ r, g, b }) {
  return `rgb(${r}, ${g}, ${b})`;
}

function pickParticleColor(options) {
  if (options.colorPicker && options.baseRgb) {
    return pickColorSliderParticleColor(options.baseRgb, options.variance ?? 46);
  }
  const colors = options.colors ?? PARTICLE_COLORS;
  return colors[Math.floor(Math.random() * colors.length)];
}

function pickColorSliderParticleColor(baseRgb, variance = 46) {
  const roll = Math.random();
  if (roll < 0.22) {
    return rgbToCss({
      r: clampChannel(baseRgb.r + 18 + Math.random() * 42),
      g: clampChannel(baseRgb.g + 10 + Math.random() * 38),
      b: clampChannel(baseRgb.b + Math.random() * 32)
    });
  }
  if (roll < 0.38) {
    return rgbToCss(
      varyRgb(
        {
          r: baseRgb.r * (0.62 + Math.random() * 0.18),
          g: baseRgb.g * (0.62 + Math.random() * 0.18),
          b: baseRgb.b * (0.62 + Math.random() * 0.18)
        },
        variance * 0.55
      )
    );
  }
  return rgbToCss(varyRgb(baseRgb, variance));
}

function sliderIntensity(value, min = 0, max = 255) {
  const span = Math.max(1, max - min);
  return Math.max(0, Math.min(1, (value - min) / span));
}

function rangeInputIntensity(input) {
  const min = parseFloat(input.min);
  const max = parseFloat(input.max);
  const value = parseFloat(input.value);
  const safeMin = Number.isFinite(min) ? min : 0;
  const safeMax = Number.isFinite(max) ? max : 255;
  const safeValue = Number.isFinite(value) ? value : safeMin;
  return sliderIntensity(safeValue, safeMin, safeMax);
}

function getRangeThumbPosition(input) {
  const rect = input.getBoundingClientRect();
  const min = parseFloat(input.min);
  const max = parseFloat(input.max);
  const value = parseFloat(input.value);
  const safeMin = Number.isFinite(min) ? min : 0;
  const safeMax = Number.isFinite(max) ? max : 100;
  const safeValue = Number.isFinite(value) ? value : safeMin;
  const ratio = (safeValue - safeMin) / Math.max(safeMax - safeMin, 1);

  const thumbRadius = 8;
  const trackWidth = Math.max(rect.width - thumbRadius * 2, 1);

  return {
    x: rect.left + thumbRadius + trackWidth * ratio,
    y: rect.top + rect.height / 2
  };
}

function particleSizeScale(intensity) {
  if (typeof intensity !== 'number') return 1;
  return 0.5 + intensity;
}

function pickParticleEase() {
  const startY = 0.02 + Math.random() * 0.14;
  const endY = 0.38 + Math.random() * 0.28;
  const endX = 0.84 + Math.random() * 0.1;
  return `cubic-bezier(0.52, ${startY.toFixed(3)}, ${endX.toFixed(3)}, ${endY.toFixed(3)})`;
}

function fireMotionProfile() {
  const rise = 38 + Math.random() * 78;
  const horizontal = (Math.random() - 0.5) * (36 + Math.random() * 52);
  const kick = 0.05 + Math.random() * 0.14;

  return {
    tx: horizontal,
    ty: -rise,
    tx0: horizontal * kick,
    ty0: -rise * kick * (0.75 + Math.random() * 0.5),
    duration: 0.48 + Math.random() * 0.72,
    ease: pickParticleEase()
  };
}

const pointEmberLayers = new WeakMap();
let lastSliderShimmerAt = 0;

function ensurePointEmberState(targetLayer) {
  let st = pointEmberLayers.get(targetLayer);
  if (!st) {
    st = { embers: [], canvas: null, ctx: null, running: false, width: 0, height: 0, dpr: 1 };
    pointEmberLayers.set(targetLayer, st);
  }
  const layerRect = typeof targetLayer.getBoundingClientRect === 'function'
    ? targetLayer.getBoundingClientRect()
    : { left: 0, top: 0, width: 800, height: 1200 };
  const width = Math.max(1, Math.ceil(layerRect.width || targetLayer.clientWidth || 800));
  const height = Math.max(1, Math.ceil(layerRect.height || targetLayer.clientHeight || 1200));
  const dpr = Math.min(typeof window !== 'undefined' && window.devicePixelRatio ? window.devicePixelRatio : 1, 2);

  if (!st.canvas) {
    const canvas = document.createElement('canvas');
    canvas.className = 'fvf-flame-canvas';
    canvas.style.left = '0px';
    canvas.style.top = '0px';
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    st.canvas = canvas;
    st.ctx = ctx;
    st.width = 0;
    st.height = 0;
    targetLayer.appendChild(canvas);
  }

  if (st.width !== width || st.height !== height || st.dpr !== dpr) {
    st.width = width;
    st.height = height;
    st.dpr = dpr;
    st.canvas.width = Math.max(1, Math.round(width * dpr));
    st.canvas.height = Math.max(1, Math.round(height * dpr));
    st.canvas.style.width = `${width}px`;
    st.canvas.style.height = `${height}px`;
    if (typeof st.ctx.setTransform === 'function') {
      st.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  return { st, layerRect };
}

function pointEmberColorRgba(em, p, alpha) {
  const a = alpha.toFixed(3);
  if (em.rgb) {
    const { r, g, b } = em.rgb;
    if (p < 0.25) {
      return `rgba(${Math.min(255, Math.round(r * 0.65 + 90))}, ${Math.min(255, Math.round(g * 0.65 + 90))}, ${Math.min(255, Math.round(b * 0.65 + 90))}, ${a})`;
    }
    if (p < 0.68) {
      return `rgba(${r}, ${g}, ${b}, ${a})`;
    }
    return `rgba(${Math.round(r * 0.7)}, ${Math.round(g * 0.7)}, ${Math.round(b * 0.7)}, ${a})`;
  }
  if (p < 0.3) return `rgba(255, 201, 107, ${a})`;
  if (p < 0.68) return `rgba(255, 139, 43, ${a})`;
  return `rgba(200, 60, 16, ${a})`;
}

function startPointEmberLoop(targetLayer, st) {
  if (st.running) return;
  st.running = true;
  let lastAt = typeof performance !== 'undefined' ? performance.now() : Date.now();

  function tick(now) {
    const dtSec = Math.min(0.05, Math.max(0.008, (now - lastAt) / 1000));
    const dtNorm = dtSec * 60;
    lastAt = now;

    st.ctx.clearRect(0, 0, st.width, st.height);
    st.ctx.save();
    st.ctx.globalCompositeOperation = 'lighter';

    for (let i = st.embers.length - 1; i >= 0; i -= 1) {
      const em = st.embers[i];
      em.life += dtSec;
      const p = em.life / em.maxLife;
      if (p >= 1) {
        st.embers.splice(i, 1);
        continue;
      }

      const isBallistic = em.kind === 'ballistic';
      const drag = em.drag || 0.962;
      const curl = isBallistic ? 0 : (Math.sin(now * em.freq + em.seed) * 0.042 + Math.cos(now * em.freq * 0.57 + em.seed * 1.3) * 0.028) * dtNorm;
      em.vx = (em.vx + curl) * Math.pow(drag, dtNorm);
      em.vy = em.vy * Math.pow(drag, dtNorm) + em.buoyancy * dtNorm;
      em.x += em.vx * dtNorm;
      em.y += em.vy * dtNorm;

      const fade = p < 0.15 ? (p / 0.15) : Math.max(0, 1 - (p - 0.15) / 0.85);
      if (isBallistic) {
        const tailX = em.x - em.vx * 3.0;
        const tailY = em.y - em.vy * 3.0;
        const grad = st.ctx.createLinearGradient(tailX, tailY, em.x, em.y);
        const alpha = Math.max(0, 1 - p);
        grad.addColorStop(0, pointEmberColorRgba(em, 0.95, 0));
        grad.addColorStop(0.55, pointEmberColorRgba(em, Math.min(1, p + 0.15), alpha * 0.85));
        grad.addColorStop(1, em.rgb ? pointEmberColorRgba(em, 0.1, alpha) : `rgba(255, 250, 228, ${alpha.toFixed(3)})`);
        st.ctx.beginPath();
        st.ctx.moveTo(tailX, tailY);
        st.ctx.lineTo(em.x, em.y);
        st.ctx.strokeStyle = grad;
        st.ctx.lineWidth = Math.max(1.1, em.size * 0.72);
        st.ctx.lineCap = 'round';
        st.ctx.stroke();
        continue;
      }

      const breathe = 0.55 + 0.45 * Math.sin(now * 0.014 + em.seed);
      const alpha = Math.min(0.92, fade * breathe);

      st.ctx.fillStyle = pointEmberColorRgba(em, p, alpha * 0.38);
      st.ctx.fillRect(em.x - em.size, em.y - em.size, em.size * 2, em.size * 2);

      st.ctx.fillStyle = pointEmberColorRgba(em, Math.max(0, p - 0.12), Math.min(0.95, alpha * 0.92));
      st.ctx.fillRect(em.x - em.size * 0.48, em.y - em.size * 0.48, em.size * 0.96, em.size * 0.96);
    }

    st.ctx.restore();

    if (st.embers.length > 0) {
      requestAnimationFrame(tick);
    } else {
      st.running = false;
      if (st.canvas) {
        st.canvas.remove();
        st.canvas = null;
        st.ctx = null;
        st.width = 0;
        st.height = 0;
      }
    }
  }

  requestAnimationFrame(tick);
}

function spawnParticles(clientX, clientY, options = {}) {
  const targetLayer = options.layer || particleLayerEl || particleBackLayerEl;
  if (shouldSkipOptionParticles() || !targetLayer) return;
  if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return;

  const ready = ensurePointEmberState(targetLayer);
  if (!ready) return;
  const { st, layerRect } = ready;
  const originLeft = Number.isFinite(layerRect.left) ? layerRect.left : 0;
  const originTop = Number.isFinite(layerRect.top) ? layerRect.top : 0;

  const intensity = Math.max(0, Math.min(1, options.intensity ?? 0.5));
  const count = options.count ?? Math.max(1, Math.round(1 + intensity * 6));
  const sizeScale = 0.48 + 1.05 * intensity;
  const spread = options.spread ?? (6 + intensity * 8);
  const isCustomPalette =
    (options.colorPicker && options.baseRgb) ||
    (Array.isArray(options.colors) && options.colors !== PARTICLE_COLORS && options.colors.length > 0);

  for (let i = 0; i < count; i += 1) {
    const angle = Math.random() * Math.PI * 2;
    const radius = Math.random() * spread;
    const x = (clientX - originLeft) + Math.cos(angle) * radius;
    const y = (clientY - originTop) + Math.sin(angle) * radius * 0.65;
    let rgb = null;
    if (isCustomPalette) {
      rgb = parseCssColorToRgb(pickParticleColor(options));
    }
    st.embers.push({
      kind: 'cinder',
      x,
      y,
      vx: (Math.random() - 0.5) * (0.35 + 1.0 * intensity),
      vy: -(0.16 + 0.85 * intensity + Math.random() * (0.25 + 0.35 * intensity)),
      life: 0,
      maxLife: (0.34 + 0.52 * intensity) + Math.random() * 0.25,
      rgb,
      size: (1.05 + Math.random() * 1.1) * sizeScale,
      seed: Math.random() * Math.PI * 2,
      freq: 0.008 + Math.random() * 0.008,
      drag: 0.962,
      buoyancy: -(0.04 + 0.055 * intensity + Math.random() * 0.025)
    });
  }

  if (intensity >= 0.65) {
    const chance = (intensity - 0.55) / 0.45;
    const ballisticCount = Math.random() < chance ? (intensity >= 0.88 ? 2 : 1) : 0;
    for (let i = 0; i < ballisticCount; i += 1) {
      let rgb = null;
      if (isCustomPalette) {
        rgb = parseCssColorToRgb(pickParticleColor(options));
      }
      st.embers.push({
        kind: 'ballistic',
        x: (clientX - originLeft) + (Math.random() - 0.5) * 6,
        y: (clientY - originTop) + (Math.random() - 0.5) * 4,
        vx: (Math.random() - 0.5) * (3.0 + 3.2 * intensity),
        vy: -(1.5 + 2.2 * intensity + Math.random() * 1.4),
        life: 0,
        maxLife: 0.52 + 0.35 * intensity + Math.random() * 0.2,
        rgb,
        size: (1.35 + Math.random() * 0.7) * sizeScale,
        seed: Math.random() * Math.PI * 2,
        freq: 0,
        drag: 0.984,
        buoyancy: 0.095 + 0.045 * intensity
      });
    }
  }

  startPointEmberLoop(targetLayer, st);
}

const shieldTimers = new WeakMap();
let activeCategoryShieldIndex = -1;
let activeCategoryShieldUntil = 0;

function getParticleColorsForElement(element) {
  if (!element) return PARTICLE_COLORS;
  const checkEl = (el) => {
    if (!el || !el.style) return '';
    return (
      el.style.getPropertyValue('--tile-color').trim() ||
      el.style.getPropertyValue('--cat-color').trim()
    );
  };
  let color = checkEl(element);
  if (!color && element.closest) {
    const scope = element.closest('.category-card, .category-tile, #category-panel');
    if (scope) {
      color = checkEl(scope);
    }
  }
  if (!color && categoryPanelEl && categoryPanelEl.contains && categoryPanelEl.contains(element)) {
    color = checkEl(categoryPanelEl);
  }
  if (color) {
    return [color, color, '#ff6622', '#ffaa44'];
  }
  return PARTICLE_COLORS;
}

function shieldComponentDuringBurst(element, durationMs) {
  if (!element || !element.classList) return;
  const shieldEl = element.closest ? (element.closest('.category-card') || element) : element;
  const prev = shieldTimers.get(shieldEl);
  if (prev) clearTimeout(prev);
  shieldEl.classList.add('fvf-particle-shield');
  const waitMs = Math.max(200, durationMs + 60);
  const tid = setTimeout(() => {
    shieldTimers.delete(shieldEl);
    shieldEl.classList.remove('fvf-particle-shield');
  }, waitMs);
  shieldTimers.set(shieldEl, tid);
  return waitMs;
}

function spawnParticlesBehindComponent(element, options = {}) {
  const targetLayer = particleBackLayerEl || particleLayerEl;
  if (shouldSkipOptionParticles() || !targetLayer || !element || !element.getBoundingClientRect) return;

  const rect = element.getBoundingClientRect();
  if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) {
    return;
  }

  const colors = options.colors ?? getParticleColorsForElement(element);
  const isMaster = Boolean(options.isMaster) || (options.count ?? 0) >= 40;
  const areaScale = Math.sqrt(Math.max(1, rect.width * rect.height));
  const autoCount = Math.min(34, Math.max(9, Math.round((rect.width + rect.height) / 22 + areaScale / 8)));
  const emberCount = isMaster
    ? 46
    : (options.count ? Math.min(34, Math.max(9, Math.round(options.count * 0.65))) : autoCount);
  const isLarge = !isMaster && ((options.intensity ?? 1) > 1.05 || (options.count ?? 0) >= 30 || rect.width >= 180);
  const strength = isMaster ? 1.75 : (isLarge ? 1.25 : 1.0);

  runCandleShadowLight(element, targetLayer, {
    intensity: isMaster ? 1.2 : (isLarge ? 0.85 : 0.65),
    maxRadius: isMaster ? 290 : (isLarge ? 225 : 185),
    durationMs: isMaster ? 1100 : 820,
    colors
  });
  runWarmHeatShimmer(element, {
    maxScale: isMaster ? 56.0 : (isLarge ? 36.0 : 32.0),
    durationMs: isMaster ? 1200 : 980,
    riseDist: isMaster ? 125 : (isLarge ? 88 : 78),
    bandHeight: isMaster ? 38 : 28,
    boxW: isMaster ? Math.min(rect.width + 54, 240) : Math.min(rect.width + 24, 210)
  });
  runWoodEmbers(element, targetLayer, {
    count: emberCount,
    strength,
    durationMs: isMaster ? 1350 : 950,
    ...(isMaster ? { padX: 110, padTop: 145, padBottom: 70 } : {}),
    subtleRimGlow: isMaster,
    allowSoftPop: true,
    noStreaks: true,
    colors
  });

  if (element.classList && element.classList.contains('category-tile') && element.dataset && element.dataset.catIndex != null) {
    activeCategoryShieldIndex = parseInt(element.dataset.catIndex, 10);
    activeCategoryShieldUntil = (typeof performance !== 'undefined' ? performance.now() : Date.now()) + 1040;
  }
}

let cachedSmokePuffSprites = null;

function getSmokePuffSprites() {
  if (cachedSmokePuffSprites) return cachedSmokePuffSprites;
  const sprites = [];
  const shades = [52, 66, 80, 94, 108, 122, 134, 146];
  const size = 48;
  const half = size / 2;
  for (let i = 0; i < shades.length; i += 1) {
    const g = shades[i];
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d');
    if (ctx) {
      const grad = ctx.createRadialGradient(half * 0.92, half * 0.9, 0, half, half, half);
      grad.addColorStop(0, `rgba(${g}, ${g}, ${g + 4}, 0.92)`);
      grad.addColorStop(0.35, `rgba(${Math.max(18, g - 16)}, ${Math.max(18, g - 16)}, ${Math.max(20, g - 12)}, 0.62)`);
      grad.addColorStop(0.68, `rgba(${Math.max(14, g - 34)}, ${Math.max(14, g - 34)}, ${Math.max(16, g - 30)}, 0.24)`);
      grad.addColorStop(1, `rgba(${Math.max(12, g - 48)}, ${Math.max(12, g - 48)}, ${Math.max(14, g - 44)}, 0)`);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, size, size);
    }
    sprites.push(c);
  }
  cachedSmokePuffSprites = sprites;
  return sprites;
}

function cubicBezierY(t, y1, y2) {
  // Fast evaluation of y(t) for 1D-approximated ease envelope matching CSS cubic-bezier feel
  const inv = 1 - t;
  return 3 * inv * inv * t * y1 + 3 * inv * t * t * y2 + t * t * t;
}

function spawnSmokeBehindComponent(element, options = {}) {
  const targetLayer = particleBackLayerEl || particleLayerEl;
  if (shouldSkipOptionParticles() || !targetLayer || !element || !element.getBoundingClientRect) return;

  const rect = element.getBoundingClientRect();
  if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) {
    return;
  }

  const isMaster = Boolean(
    options.isMaster ||
    (element.classList && element.classList.contains('master-capsule-switch')) ||
    (element.querySelector && element.querySelector('#enabled'))
  );

  const padX = isMaster ? 105 : 75;
  const padTop = isMaster ? 140 : 105;
  const padBottom = isMaster ? 45 : 30;
  const bundle = createLocalEffectCanvas(element, targetLayer, { padX, padTop, padBottom });
  if (!bundle) return;

  const { canvas, ctx, width, height, elRect } = bundle;
  const puffSprites = getSmokePuffSprites();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const halfW = Math.max(1, rect.width / 2);
  const halfH = Math.max(1, rect.height / 2);
  let maxDurMs = 0;

  const ashCloudCount = isMaster ? 22 : 10;
  const hazeCloudCount = isMaster ? 12 : 5;
  const emberCount = isMaster ? 14 : 5;
  const totalCount = ashCloudCount + hazeCloudCount + emberCount;
  const sparkColors = options.colors ?? getParticleColorsForElement(element);
  const particles = [];

  for (let i = 0; i < totalCount; i += 1) {
    const px = rect.left + Math.random() * rect.width;
    const py = rect.top + Math.random() * rect.height;
    let dx = px - cx;
    let dy = py - cy;
    let len = Math.hypot(dx, dy);
    if (len < 0.5) {
      const a = Math.random() * Math.PI * 2;
      dx = Math.cos(a);
      dy = Math.sin(a);
      len = 1;
    }
    const nx = dx / len;
    const ny = dy / len;
    const radialRatio = Math.min(1, Math.hypot(dx / halfW, dy / halfH));

    const isEmber = i < emberCount;
    const isHaze = !isEmber && i < emberCount + hazeCloudCount;

    const pushScale = isMaster ? (isHaze ? 0.95 : 1.3) : (isHaze ? 0.65 : 0.95);
    const speed = ((14 + Math.random() * 20) / 3) * pushScale * (0.45 + 0.55 * radialRatio);
    const pushX = nx * speed + (Math.random() - 0.5) * (isMaster ? 6 : 4);
    const pushY = ny * (speed * 0.36);

    const durSec = isHaze
      ? (isMaster ? 1.15 + Math.random() * 0.55 : 1.0 + Math.random() * 0.5)
      : (isMaster ? 0.88 + Math.random() * 0.5 : 0.76 + Math.random() * 0.45);
    if (durSec * 1000 > maxDurMs) maxDurMs = durSec * 1000;

    const rise = isHaze
      ? (isMaster ? 46 + Math.random() * 44 : 36 + Math.random() * 30)
      : (isMaster ? 54 + Math.random() * 52 : 42 + Math.random() * 38);
    const drift = (Math.random() - 0.5) * (isMaster ? 44 : 32);

    const localX = elRect.x + (px - rect.left);
    const localY = elRect.y + (py - rect.top);

    if (isEmber) {
      const w = (isMaster ? 3.2 : 2.4) + Math.random() * (isMaster ? 3.2 : 2.4);
      const sparkColor = pickParticleColor({ colors: sparkColors });
      const sparkRgb = parseCssColorToRgb(sparkColor) || { r: 255, g: 120, b: 40 };
      particles.push({
        kind: 'ember',
        x0: localX,
        y0: localY,
        w,
        h: w * 1.4,
        rgb: sparkRgb,
        pushX,
        pushY,
        drift,
        rise,
        durSec
      });
    } else if (isHaze) {
      const size = (isMaster ? 20 : 15) + Math.random() * (isMaster ? 14 : 10);
      const spriteIdx = Math.min(puffSprites.length - 1, Math.floor((0.15 + Math.random() * 0.6) * puffSprites.length));
      particles.push({
        kind: 'cloud',
        x0: localX,
        y0: localY,
        w: size,
        h: size * (0.9 + Math.random() * 0.22),
        sprite: puffSprites[spriteIdx],
        s0: 0.7,
        s1: isMaster ? 2.4 : 2.1,
        op0: isMaster ? 0.42 : 0.32,
        op1: isMaster ? 0.32 : 0.24,
        rot: ((Math.random() - 0.5) * 60 * Math.PI) / 180,
        pushX,
        pushY,
        drift,
        rise,
        durSec
      });
    } else {
      const size = (isMaster ? 9 : 7) + Math.random() * (isMaster ? 9 : 7);
      const darkPick = Math.random() < 0.45 ? Math.random() * 0.42 : 0.42 + Math.random() * 0.58;
      const spriteIdx = Math.min(puffSprites.length - 1, Math.floor(darkPick * puffSprites.length));
      particles.push({
        kind: 'cloud',
        x0: localX,
        y0: localY,
        w: size,
        h: size * (0.9 + Math.random() * 0.25),
        sprite: puffSprites[spriteIdx],
        s0: 0.55,
        s1: isMaster ? 2.25 : 1.95,
        op0: isMaster ? 0.62 : 0.52,
        op1: isMaster ? 0.48 : 0.38,
        rot: ((Math.random() - 0.5) * 75 * Math.PI) / 180,
        pushX,
        pushY,
        drift,
        rise,
        durSec
      });
    }
  }

  shieldComponentDuringBurst(element, maxDurMs);
  const startAt = typeof performance !== 'undefined' ? performance.now() : Date.now();

  function tick(now) {
    const elapsedSec = Math.max(0, (now - startAt) / 1000);
    ctx.clearRect(0, 0, width, height);

    let alive = 0;
    for (let i = 0; i < particles.length; i += 1) {
      const pt = particles[i];
      const p = elapsedSec / pt.durSec;
      if (p >= 1) continue;
      alive += 1;

      const momEase = cubicBezierY(p, 0.61, 1.0);
      const riseEase = cubicBezierY(p, 0.46, 0.94);
      const px = pt.x0 + pt.pushX * momEase + pt.drift * riseEase;
      const py = pt.y0 + pt.pushY * momEase - pt.rise * riseEase;

      if (pt.kind === 'ember') {
        const scale = 0.95 - 0.6 * riseEase;
        const alpha = p < 0.38 ? (0.95 - (0.23 * p) / 0.38) : Math.max(0, 0.72 * (1 - (p - 0.38) / 0.62));
        const cool = Math.min(1, p * 1.6);
        const lum = Math.round(76 * (1 - cool * 0.45));
        const r = Math.round(pt.rgb.r * (1 - cool) + lum * cool);
        const g = Math.round(pt.rgb.g * (1 - cool) + lum * cool);
        const b = Math.round(pt.rgb.b * (1 - cool) + lum * cool);
        const drawW = pt.w * scale;
        const drawH = pt.h * scale;
        const rx = Math.max(0.5, drawW * 0.5);
        const ry = Math.max(0.7, drawH * 0.5);
        ctx.globalAlpha = alpha;
        if (cool < 0.85) {
          const glowR = Math.max(4, Math.max(rx, ry) + (isMaster ? 6.5 : 4.8));
          const grad = ctx.createRadialGradient(px, py, 0, px, py, glowR);
          const glowAlpha = 0.52 * (1 - cool / 0.85);
          grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${glowAlpha.toFixed(3)})`);
          grad.addColorStop(0.45, `rgba(${r}, ${g}, ${b}, ${(glowAlpha * 0.42).toFixed(3)})`);
          grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(px, py, glowR, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
        ctx.beginPath();
        ctx.ellipse(px, py, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
      } else {
        const scale = pt.s0 + (pt.s1 - pt.s0) * riseEase;
        const alpha = p < 0.28
          ? pt.op0 + (pt.op1 - pt.op0) * (p / 0.28)
          : Math.max(0, pt.op1 * (1 - (p - 0.28) / 0.72));
        const drawW = pt.w * scale * 1.45;
        const drawH = pt.h * scale * 1.45;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(px, py);
        ctx.rotate(pt.rot * riseEase);
        ctx.drawImage(pt.sprite, -drawW * 0.5, -drawH * 0.5, drawW, drawH);
        ctx.restore();
      }
    }
    ctx.globalAlpha = 1;

    if (alive > 0) {
      requestAnimationFrame(tick);
    } else {
      canvas.remove();
    }
  }

  requestAnimationFrame(tick);
}

const shadowRestoreMap = new WeakMap();
let heatFilterSeq = 0;

function acquireShadowTarget(el) {
  let rec = shadowRestoreMap.get(el);
  if (!rec) {
    rec = {
      origBoxShadow: el.style.boxShadow || '',
      origFilter: el.style.filter || '',
      shadowFilter: '',
      shimmerFilter: '',
      activeCount: 0
    };
    shadowRestoreMap.set(el, rec);
  }
  rec.activeCount += 1;
  return rec;
}

function applyComposedFilter(el) {
  const rec = shadowRestoreMap.get(el);
  if (!rec) return;
  const parts = [rec.origFilter, rec.shadowFilter, rec.shimmerFilter].filter(Boolean);
  el.style.filter = parts.join(' ');
}

function releaseShadowTarget(el) {
  const rec = shadowRestoreMap.get(el);
  if (!rec) return;
  rec.activeCount = Math.max(0, rec.activeCount - 1);
  if (rec.activeCount === 0) {
    el.style.boxShadow = rec.origBoxShadow;
    el.style.filter = rec.origFilter;
    shadowRestoreMap.delete(el);
  }
}

function createLocalEffectCanvas(element, targetLayer, { padX = 48, padTop = 115, padBottom = 28 } = {}) {
  const rect = element.getBoundingClientRect();
  if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) {
    return null;
  }
  const layerRect = typeof targetLayer.getBoundingClientRect === 'function'
    ? targetLayer.getBoundingClientRect()
    : { left: 0, top: 0 };
  const originLeft = Number.isFinite(layerRect.left) ? layerRect.left : 0;
  const originTop = Number.isFinite(layerRect.top) ? layerRect.top : 0;

  const width = Math.ceil(rect.width + padX * 2);
  const height = Math.ceil(rect.height + padTop + padBottom);
  const dpr = Math.min(typeof window !== 'undefined' && window.devicePixelRatio ? window.devicePixelRatio : 1, 2);

  const canvas = document.createElement('canvas');
  canvas.className = 'fvf-flame-canvas';
  canvas.width = Math.max(1, Math.round(width * dpr));
  canvas.height = Math.max(1, Math.round(height * dpr));
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  canvas.style.left = `${(rect.left - padX - originLeft).toFixed(1)}px`;
  canvas.style.top = `${(rect.top - padTop - originTop).toFixed(1)}px`;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return null;
  }
  if (typeof ctx.setTransform === 'function') {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  let radius = rect.height / 2;
  if (typeof getComputedStyle === 'function') {
    const cs = getComputedStyle(element);
    const parsed = parseFloat(cs && cs.borderRadius);
    if (Number.isFinite(parsed) && parsed >= 0) {
      radius = parsed;
    }
  }
  radius = Math.min(radius, rect.width / 2, rect.height / 2);

  targetLayer.appendChild(canvas);
  return {
    canvas,
    ctx,
    width,
    height,
    elRect: { x: padX, y: padTop, w: rect.width, h: rect.height },
    radius
  };
}

function sampleRoundedRectPerimeter(elRect, radius, stepCount = 56) {
  const { x, y, w, h } = elRect;
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  const straightW = Math.max(0, w - 2 * r);
  const straightH = Math.max(0, h - 2 * r);
  const cornerLen = (Math.PI * r) / 2;
  const totalPerim = 2 * straightW + 2 * straightH + 4 * cornerLen || 1;
  const points = [];

  for (let i = 0; i < stepCount; i += 1) {
    const u = i / stepCount;
    let s = u * totalPerim;
    let px = x;
    let py = y;
    let nx = 0;
    let ny = -1;

    if (s < straightW) {
      // Top edge (left -> right)
      px = x + r + s;
      py = y;
      nx = 0;
      ny = -1;
    } else if ((s -= straightW) < cornerLen) {
      // Top-right corner
      const a = -Math.PI / 2 + (s / (cornerLen || 1)) * (Math.PI / 2);
      px = x + w - r + Math.cos(a) * r;
      py = y + r + Math.sin(a) * r;
      nx = Math.cos(a);
      ny = Math.sin(a);
    } else if ((s -= cornerLen) < straightH) {
      // Right edge (top -> bottom)
      px = x + w;
      py = y + r + s;
      nx = 1;
      ny = 0;
    } else if ((s -= straightH) < cornerLen) {
      // Bottom-right corner
      const a = (s / (cornerLen || 1)) * (Math.PI / 2);
      px = x + w - r + Math.cos(a) * r;
      py = y + h - r + Math.sin(a) * r;
      nx = Math.cos(a);
      ny = Math.sin(a);
    } else if ((s -= cornerLen) < straightW) {
      // Bottom edge (right -> left)
      px = x + w - r - s;
      py = y + h;
      nx = 0;
      ny = 1;
    } else if ((s -= straightW) < cornerLen) {
      // Bottom-left corner
      const a = Math.PI / 2 + (s / (cornerLen || 1)) * (Math.PI / 2);
      px = x + r + Math.cos(a) * r;
      py = y + h - r + Math.sin(a) * r;
      nx = Math.cos(a);
      ny = Math.sin(a);
    } else if ((s -= cornerLen) < straightH) {
      // Left edge (bottom -> top)
      px = x;
      py = y + h - r - s;
      nx = -1;
      ny = 0;
    } else {
      // Top-left corner
      s -= straightH;
      const a = Math.PI + (s / (cornerLen || 1)) * (Math.PI / 2);
      px = x + r + Math.cos(a) * r;
      py = y + r + Math.sin(a) * r;
      nx = Math.cos(a);
      ny = Math.sin(a);
    }

    points.push({ x: px, y: py, nx, ny, u });
  }
  return points;
}

function parseCssColorToRgb(colorStr) {
  if (!colorStr || typeof colorStr !== 'string') return null;
  const s = colorStr.trim();
  const hex3 = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(s);
  if (hex3) {
    return {
      r: parseInt(hex3[1] + hex3[1], 16),
      g: parseInt(hex3[2] + hex3[2], 16),
      b: parseInt(hex3[3] + hex3[3], 16)
    };
  }
  const hex6 = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(s);
  if (hex6) {
    return {
      r: parseInt(hex6[1], 16),
      g: parseInt(hex6[2], 16),
      b: parseInt(hex6[3], 16)
    };
  }
  const rgbM = /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)/i.exec(s);
  if (rgbM) {
    return {
      r: Math.min(255, Math.max(0, Math.round(Number(rgbM[1])))),
      g: Math.min(255, Math.max(0, Math.round(Number(rgbM[2])))),
      b: Math.min(255, Math.max(0, Math.round(Number(rgbM[3]))))
    };
  }
  return null;
}

function runCandleShadowLight(element, targetLayer, opts = {}) {
  const durationMs = opts.durationMs || 820;
  const intensity = opts.intensity ?? 1.0;
  const maxRadius = opts.maxRadius || 195;
  const skipElementBoxShadow = Boolean(opts.skipElementBoxShadow);
  const rect = opts.rectOverride || element.getBoundingClientRect();
  if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) {
    return;
  }

  const lx = rect.left + rect.width / 2;
  const ly = rect.top + rect.height / 2;

  const root = (typeof document !== 'undefined' && document.querySelector)
    ? (document.querySelector('.popup-root') || document.body)
    : null;
  const candidates = root && typeof root.querySelectorAll === 'function'
    ? Array.from(root.querySelectorAll('.switch .capsule-track, .btn, .nav-pill-btn, .other-projects-btn, .category-tile, .power-capsule-select'))
    : [];

  const matched = [];
  for (const el of candidates) {
    if (!el || el === element) continue;
    if (typeof el.contains === 'function' && (el.contains(element) || element.contains(el))) continue;
    if (typeof el.getBoundingClientRect !== 'function') continue;
    const r = el.getBoundingClientRect();
    if (!Number.isFinite(r.width) || !Number.isFinite(r.height) || r.width <= 0 || r.height <= 0) continue;
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const dx = cx - lx;
    const dy = cy - ly;
    const dist = Math.hypot(dx, dy);
    if (dist < 4 || dist > maxRadius) continue;

    const nx = dx / dist;
    const ny = dy / dist;
    const att = Math.max(0, 1 - dist / maxRadius) ** 1.4;
    matched.push({ el, nx, ny, att, dist });
  }
  matched.sort((a, b) => a.dist - b.dist);
  const neighbors = matched.slice(0, 6).map((item) => {
    acquireShadowTarget(item.el);
    return {
      el: item.el,
      nx: item.nx,
      ny: item.ny,
      att: item.att,
      rec: shadowRestoreMap.get(item.el)
    };
  });

  const layerRect = typeof targetLayer.getBoundingClientRect === 'function'
    ? targetLayer.getBoundingClientRect()
    : { left: 0, top: 0 };
  const originLeft = Number.isFinite(layerRect.left) ? layerRect.left : 0;
  const originTop = Number.isFinite(layerRect.top) ? layerRect.top : 0;

  const colors = opts.colors;
  const customRgb = opts.baseRgb || (
    (Array.isArray(colors) && colors !== PARTICLE_COLORS && colors[0])
      ? parseCssColorToRgb(colors[0])
      : null
  );
  const lightRgb = customRgb || { r: 255, g: 152, b: 46 };

  const halo = document.createElement('span');
  halo.className = 'fvf-light-halo';
  const haloSize = Math.max(rect.width + 34, 82);
  halo.style.width = `${haloSize.toFixed(1)}px`;
  halo.style.height = `${haloSize.toFixed(1)}px`;
  halo.style.left = `${(lx - haloSize / 2 - originLeft).toFixed(1)}px`;
  halo.style.top = `${(ly - haloSize / 2 - originTop).toFixed(1)}px`;
  if (customRgb) {
    const coreR = Math.min(255, Math.round(customRgb.r * 0.45 + 140));
    const coreG = Math.min(255, Math.round(customRgb.g * 0.45 + 140));
    const coreB = Math.min(255, Math.round(customRgb.b * 0.45 + 140));
    halo.style.background = `radial-gradient(circle, rgba(${coreR}, ${coreG}, ${coreB}, 0.85) 0%, rgba(${customRgb.r}, ${customRgb.g}, ${customRgb.b}, 0.44) 36%, rgba(${customRgb.r}, ${customRgb.g}, ${customRgb.b}, 0.12) 64%, rgba(${customRgb.r}, ${customRgb.g}, ${customRgb.b}, 0) 78%)`;
  } else {
    halo.style.background = 'radial-gradient(circle, rgba(255, 224, 152, 0.85) 0%, rgba(255, 148, 44, 0.44) 36%, rgba(235, 85, 18, 0.12) 64%, rgba(220, 60, 10, 0) 78%)';
  }
  targetLayer.appendChild(halo);

  acquireShadowTarget(element);
  shieldComponentDuringBurst(element, durationMs);
  const startAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const phase = Math.random() * Math.PI * 2;

  function tick(now) {
    const t = Math.min(1, Math.max(0, (now - startAt) / durationMs));
    const envelope = t < 0.16
      ? (t / 0.16)
      : Math.max(0, 1 - (t - 0.16) / 0.84) ** 1.3;
    const flicker = 0.88 + 0.08 * Math.sin(now * 0.021 + phase) + 0.04 * Math.cos(now * 0.037 + phase * 1.4);
    const level = Math.min(1.0, Math.max(0, envelope * flicker * intensity));

    halo.style.opacity = `${Math.min(0.48 * intensity, level * 0.48).toFixed(3)}`;
    halo.style.transform = `scale(${(0.82 + 0.24 * level).toFixed(3)})`;

    if (!skipElementBoxShadow && element.isConnected) {
      const elRec = shadowRestoreMap.get(element);
      const selfGlow = `0 0 ${(10 + 10 * level).toFixed(1)}px rgba(${lightRgb.r}, ${lightRgb.g}, ${lightRgb.b}, ${(0.44 * level).toFixed(3)})`;
      element.style.boxShadow = elRec && elRec.origBoxShadow ? `${elRec.origBoxShadow}, ${selfGlow}` : selfGlow;
    }

    for (let i = 0; i < neighbors.length; i += 1) {
      const nb = neighbors[i];
      if (!nb.el.isConnected) continue;
      const power = level * nb.att;
      const sLen = (2 + 6 * level) * (0.65 + 0.35 * (1 - nb.att));
      const sx = (nb.nx * sLen).toFixed(1);
      const sy = (nb.ny * sLen).toFixed(1);
      const blur = (4 + (1 - nb.att) * 6).toFixed(1);
      const shadowAlpha = Math.min(0.36, 0.36 * power).toFixed(3);
      const rimX = (-nb.nx * 1.2).toFixed(1);
      const rimY = (-nb.ny * 1.2).toFixed(1);
      const rimAlpha = Math.min(0.22, 0.22 * power).toFixed(3);

      const cast = `${sx}px ${sy}px ${blur}px rgba(0, 0, 0, ${shadowAlpha}), ${rimX}px ${rimY}px 3px rgba(${lightRgb.r}, ${lightRgb.g}, ${lightRgb.b}, ${rimAlpha})`;
      nb.el.style.boxShadow = nb.rec && nb.rec.origBoxShadow ? `${nb.rec.origBoxShadow}, ${cast}` : cast;
    }

    if (t < 1) {
      requestAnimationFrame(tick);
    } else {
      for (let i = 0; i < neighbors.length; i += 1) {
        releaseShadowTarget(neighbors[i].el);
      }
      releaseShadowTarget(element);
      halo.remove();
    }
  }

  requestAnimationFrame(tick);
}

let cachedHeatNoiseDataUrl = '';

function getCachedHeatNoiseDataUrl() {
  if (cachedHeatNoiseDataUrl) return cachedHeatNoiseDataUrl;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const makeGrid = (period, seed) => {
    const grid = new Float32Array(period * period);
    let s = (seed >>> 0) || 1;
    for (let i = 0; i < grid.length; i += 1) {
      s = (Math.imul(1664525, s) + 1013904223) >>> 0;
      grid[i] = s / 4294967296;
    }
    return grid;
  };

  const sampleTileable = (grid, period, u, v) => {
    const x = u * period;
    const y = v * period;
    const x0 = Math.floor(x) % period;
    const y0 = Math.floor(y) % period;
    const x1 = (x0 + 1) % period;
    const y1 = (y0 + 1) % period;
    const fx = x - Math.floor(x);
    const fy = y - Math.floor(y);
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const n00 = grid[y0 * period + x0];
    const n10 = grid[y0 * period + x1];
    const n01 = grid[y1 * period + x0];
    const n11 = grid[y1 * period + x1];
    const nx0 = n00 + (n10 - n00) * sx;
    const nx1 = n01 + (n11 - n01) * sx;
    return nx0 + (nx1 - nx0) * sy;
  };

  const rOct1 = makeGrid(8, 1337);
  const rOct2 = makeGrid(16, 4242);
  const gOct1 = makeGrid(8, 7331);
  const gOct2 = makeGrid(16, 9876);

  const img = ctx.createImageData(size, size);
  const d = img.data;
  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const nr = sampleTileable(rOct1, 8, u, v) * 0.65 + sampleTileable(rOct2, 16, u, v) * 0.35;
      const ng = sampleTileable(gOct1, 8, u, v) * 0.65 + sampleTileable(gOct2, 16, u, v) * 0.35;
      const idx = (y * size + x) * 4;
      d[idx] = Math.max(24, Math.min(232, Math.round(128 + (nr - 0.5) * 208)));
      d[idx + 1] = Math.max(24, Math.min(232, Math.round(128 + (ng - 0.5) * 208)));
      d[idx + 2] = 128;
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  cachedHeatNoiseDataUrl = canvas.toDataURL('image/png');
  return cachedHeatNoiseDataUrl;
}

function createHeatBandFilter(defsEl, elRect, localX, boxW, bandHeight) {
  const noiseUrl = getCachedHeatNoiseDataUrl();
  if (!noiseUrl) return null;
  const svgNs = 'http://www.w3.org/2000/svg';
  const xlinkNs = 'http://www.w3.org/1999/xlink';
  heatFilterSeq += 1;
  const id = `fvf-heat-band-${heatFilterSeq}`;
  const fx = '-48';
  const fy = '-32';
  const fw = Math.max(elRect.width + 96, 400).toFixed(1);
  const fh = (elRect.height + 64).toFixed(1);

  const setRegion = (node, heightOverride = fh) => {
    node.setAttribute('x', fx);
    node.setAttribute('y', fy);
    node.setAttribute('width', fw);
    node.setAttribute('height', heightOverride);
  };

  const filter = document.createElementNS(svgNs, 'filter');
  filter.setAttribute('id', id);
  filter.setAttribute('filterUnits', 'userSpaceOnUse');
  filter.setAttribute('primitiveUnits', 'userSpaceOnUse');
  setRegion(filter);
  filter.setAttribute('color-interpolation-filters', 'sRGB');

  const feImg = document.createElementNS(svgNs, 'feImage');
  feImg.setAttribute('x', '0');
  feImg.setAttribute('y', '0');
  feImg.setAttribute('width', '128');
  feImg.setAttribute('height', '128');
  feImg.setAttribute('preserveAspectRatio', 'none');
  feImg.setAttribute('href', noiseUrl);
  feImg.setAttributeNS(xlinkNs, 'xlink:href', noiseUrl);
  feImg.setAttribute('result', 'noiseTile');

  const feTile = document.createElementNS(svgNs, 'feTile');
  setRegion(feTile, (elRect.height + 160).toFixed(1));
  feTile.setAttribute('in', 'noiseTile');
  feTile.setAttribute('result', 'noise');

  const offset = document.createElementNS(svgNs, 'feOffset');
  setRegion(offset);
  offset.setAttribute('in', 'noise');
  offset.setAttribute('dx', '0');
  offset.setAttribute('dy', '0');
  offset.setAttribute('result', 'shiftedNoise');

  const neutral = document.createElementNS(svgNs, 'feFlood');
  setRegion(neutral);
  neutral.setAttribute('flood-color', 'rgb(128,128,128)');
  neutral.setAttribute('flood-opacity', '1');
  neutral.setAttribute('result', 'neutral');

  const maskFlood = document.createElementNS(svgNs, 'feFlood');
  maskFlood.setAttribute('x', localX.toFixed(1));
  maskFlood.setAttribute('y', '0');
  maskFlood.setAttribute('width', boxW.toFixed(1));
  maskFlood.setAttribute('height', bandHeight.toFixed(1));
  maskFlood.setAttribute('flood-color', '#ffffff');
  maskFlood.setAttribute('flood-opacity', '1');
  maskFlood.setAttribute('result', 'rawMask');

  const softMask = document.createElementNS(svgNs, 'feGaussianBlur');
  setRegion(softMask);
  softMask.setAttribute('in', 'rawMask');
  softMask.setAttribute('stdDeviation', '9 10');
  softMask.setAttribute('result', 'softMask');

  const maskedNoise = document.createElementNS(svgNs, 'feComposite');
  setRegion(maskedNoise);
  maskedNoise.setAttribute('operator', 'in');
  maskedNoise.setAttribute('in', 'shiftedNoise');
  maskedNoise.setAttribute('in2', 'softMask');
  maskedNoise.setAttribute('result', 'maskedNoise');

  const finalMap = document.createElementNS(svgNs, 'feComposite');
  setRegion(finalMap);
  finalMap.setAttribute('operator', 'over');
  finalMap.setAttribute('in', 'maskedNoise');
  finalMap.setAttribute('in2', 'neutral');
  finalMap.setAttribute('result', 'finalMap');

  const disp = document.createElementNS(svgNs, 'feDisplacementMap');
  setRegion(disp);
  disp.setAttribute('in', 'SourceGraphic');
  disp.setAttribute('in2', 'finalMap');
  disp.setAttribute('scale', '0');
  disp.setAttribute('xChannelSelector', 'R');
  disp.setAttribute('yChannelSelector', 'G');

  filter.appendChild(feImg);
  filter.appendChild(feTile);
  filter.appendChild(offset);
  filter.appendChild(neutral);
  filter.appendChild(maskFlood);
  filter.appendChild(softMask);
  filter.appendChild(maskedNoise);
  filter.appendChild(finalMap);
  filter.appendChild(disp);
  defsEl.appendChild(filter);
  return { id, filter, offset, disp, maskFlood };
}

const SHIMMER_TARGET_SELECTOR = [
  '.run-state',
  '.app-title',
  '.logo-wrap',
  '.panel-heading',
  '.advanced-section-title',
  '.master-toggle-wrap',
  '.power-col-title',
  '.toggle-row',
  '.collapsible-summary',
  '.field-label',
  '.field-hint',
  '.btn',
  '.nav-pill-btn',
  '.other-projects-btn',
  '.category-tile',
  '.mode-trio',
  '.style-row-header',
  '.sliders-container > label',
  '.color-sliders-wrapper > span',
  '.preview-caption',
  '.hf-token-instructions',
  '.btn-pick-classifier',
  '.modality-pick-card',
  '.update-banner-btn'
].join(', ');

function runWarmHeatShimmer(element, opts = {}) {
  const defsEl = typeof document !== 'undefined' ? document.getElementById('fvf-heat-defs') : null;
  if (!defsEl || typeof document.createElementNS !== 'function' || !element) {
    return;
  }
  const rect = opts.rectOverride || (typeof element.getBoundingClientRect === 'function' ? element.getBoundingClientRect() : null);
  if (!rect || !Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) {
    return;
  }

  const durationMs = opts.durationMs || 980;
  const maxScale = opts.maxScale ?? 30.0;
  const riseDist = opts.riseDist ?? 78;
  const bandHeight = opts.bandHeight ?? 28;
  const boxW = opts.boxW ?? (rect.width + 24);
  const boxX = rect.left + rect.width / 2 - boxW / 2;

  const root = (typeof document !== 'undefined' && document.querySelector)
    ? (document.querySelector('.popup-root') || document.body)
    : null;
  const candidates = root && typeof root.querySelectorAll === 'function'
    ? Array.from(root.querySelectorAll(SHIMMER_TARGET_SELECTOR))
    : [];

  const minX = boxX;
  const maxX = boxX + boxW;
  const minY = rect.top - riseDist - bandHeight * 0.5;
  const maxY = rect.top + 6;

  const matched = [];
  for (const el of candidates) {
    if (!el || el === element) continue;
    if (typeof el.contains === 'function' && (el.contains(element) || element.contains(el))) continue;
    if (typeof el.getBoundingClientRect !== 'function') continue;
    const r = el.getBoundingClientRect();
    if (!Number.isFinite(r.width) || !Number.isFinite(r.height) || r.width <= 0 || r.height <= 0) continue;
    if (r.height > 96) continue;
    if (r.right < minX || r.left > maxX) continue;
    if (r.bottom < minY || r.top > maxY) continue;
    const cy = r.top + r.height / 2;
    matched.push({ el, r, cy, distToTop: Math.abs(cy - rect.top) });
  }

  if (matched.length === 0) return;
  matched.sort((a, b) => a.distToTop - b.distToTop);
  const selected = matched.slice(0, 4);

  const bands = [];
  for (const item of selected) {
    const localX = boxX - item.r.left;
    const svgNodes = createHeatBandFilter(defsEl, item.r, localX, boxW, bandHeight);
    if (!svgNodes) continue;
    const rec = acquireShadowTarget(item.el);
    rec.shimmerFilter = `url(#${svgNodes.id})`;
    applyComposedFilter(item.el);
    bands.push({ el: item.el, r: item.r, cy: item.cy, rec, ...svgNodes });
  }

  if (bands.length === 0) return;

  const startAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const spread = Math.max(36, bandHeight * 1.45);
  let lastSvgUpdateAt = 0;

  function tick(now) {
    const t = Math.min(1, Math.max(0, (now - startAt) / durationMs));
    if (t < 1 && lastSvgUpdateAt && (now - lastSvgUpdateAt) < 20) {
      requestAnimationFrame(tick);
      return;
    }
    lastSvgUpdateAt = now;

    const fadeEnv = t < 0.14
      ? (t / 0.14)
      : Math.max(0, 1 - (t - 0.14) / 0.86) ** 1.15;
    const waveY = rect.top - riseDist * t;
    const dyScroll = (-(((now - startAt) * 0.065) % 128)).toFixed(2);

    for (let i = 0; i < bands.length; i += 1) {
      const b = bands[i];
      const dist = (b.cy - waveY) / spread;
      const bandEnv = Math.exp(-(dist * dist));
      const scaleVal = maxScale * bandEnv * fadeEnv;
      const maskTop = (waveY - bandHeight / 2) - b.r.top;
      b.maskFlood.setAttribute('y', maskTop.toFixed(1));
      b.disp.setAttribute('scale', scaleVal.toFixed(2));
      b.offset.setAttribute('dy', dyScroll);
    }

    if (t < 1) {
      requestAnimationFrame(tick);
    } else {
      for (let i = 0; i < bands.length; i += 1) {
        const b = bands[i];
        b.rec.shimmerFilter = '';
        applyComposedFilter(b.el);
        releaseShadowTarget(b.el);
        b.filter.remove();
      }
    }
  }

  requestAnimationFrame(tick);
}

function runWoodEmbers(element, targetLayer, opts = {}) {
  const durationMs = opts.durationMs || 950;
  const count = opts.count || 12;
  const strength = Math.max(0.5, opts.strength ?? 1.0);
  const sizeScale = 0.52 + 0.48 * strength;
  const lifeScale = 0.65 + 0.35 * strength;
  const momentumScale = 0.45 + 0.55 * strength;
  const allowSoftPop = opts.allowSoftPop ?? true;
  const allowBallistic = opts.allowBallistic ?? (strength >= 1.2);
  const subtleRimGlow = Boolean(opts.subtleRimGlow);
  const noStreaks = Boolean(opts.noStreaks);
  const colors = opts.colors;
  const useCustomColors = Array.isArray(colors) && colors !== PARTICLE_COLORS && colors.length > 0;

  const bundle = createLocalEffectCanvas(element, targetLayer, {
    padX: opts.padX ?? (strength >= 1.5 ? 110 : (allowBallistic ? 72 : 46)),
    padTop: opts.padTop ?? (strength >= 1.5 ? 145 : (allowBallistic ? 105 : 84)),
    padBottom: opts.padBottom ?? (strength >= 1.5 ? 70 : (allowBallistic ? 38 : 18))
  });
  if (!bundle) return;

  const { canvas, ctx, width, height, elRect, radius } = bundle;
  const allPerim = sampleRoundedRectPerimeter(elRect, radius, 40);
  const upperPool = allPerim.filter((pt) => pt.ny < 0.35);
  const pickPool = upperPool.length > 0 ? upperPool : allPerim;
  const embers = [];

  function pushEmber(kind, sx, sy, vx, vy, maxLife) {
    let rgb = null;
    if (useCustomColors) {
      const picked = colors[Math.floor(Math.random() * colors.length)];
      rgb = parseCssColorToRgb(picked);
    }
    const isBallistic = kind === 'ballistic';
    embers.push({
      kind,
      x: sx,
      y: sy,
      vx: vx * momentumScale,
      vy: vy * momentumScale,
      life: 0,
      maxLife: maxLife * lifeScale,
      rgb,
      size: (isBallistic ? (1.4 + Math.random() * 0.7) : (kind === 'pop' ? (1.6 + Math.random() * 0.7) : (1.1 + Math.random() * 1.2))) * sizeScale,
      splitAt: kind === 'pop' ? (0.4 + Math.random() * 0.2) : 9,
      splitDone: false,
      seed: Math.random() * Math.PI * 2,
      freq: 0.008 + Math.random() * 0.008,
      drag: isBallistic ? 0.984 : 0.962,
      buoyancy: isBallistic ? (0.095 + Math.random() * 0.055) : (kind === 'pop' ? -0.045 : -(0.055 + Math.random() * 0.04))
    });
  }

  const ballisticCount = allowBallistic
    ? (strength >= 1.5 ? Math.max(5, Math.round(count * 0.16)) : Math.max(1, Math.round(count * 0.1)))
    : 0;
  const popCount = allowSoftPop ? Math.min(3, Math.max(1, Math.round(count * 0.18))) : 0;
  const cinderCount = Math.max(1, count - popCount - ballisticCount);

  for (let i = 0; i < cinderCount; i += 1) {
    const useUpper = Math.random() < 0.8 && pickPool.length > 0;
    const srcPool = useUpper ? pickPool : allPerim;
    const pt = srcPool[Math.floor(Math.random() * srcPool.length)];
    const push = 0.35 + Math.random() * 0.75;
    pushEmber(
      'cinder',
      pt.x + (Math.random() - 0.5) * 3,
      pt.y + (Math.random() - 0.5) * 2,
      pt.nx * push + (Math.random() - 0.5) * 0.65,
      pt.ny * push * 0.45 - (0.35 + Math.random() * 0.65),
      0.62 + Math.random() * 0.34
    );
  }

  for (let i = 0; i < popCount; i += 1) {
    const pt = pickPool[Math.floor(Math.random() * pickPool.length)];
    const speed = 1.2 + Math.random() * 1.0;
    pushEmber(
      'pop',
      pt.x,
      pt.y,
      pt.nx * speed + (Math.random() - 0.5) * 0.9,
      pt.ny * speed * 0.55 - (0.75 + Math.random() * 0.9),
      0.56 + Math.random() * 0.28
    );
  }

  for (let i = 0; i < ballisticCount; i += 1) {
    const pt = allPerim[Math.floor(Math.random() * allPerim.length)];
    const speed = 2.4 + Math.random() * 2.6;
    pushEmber(
      'ballistic',
      pt.x,
      pt.y,
      pt.nx * speed + (Math.random() - 0.5) * 2.0,
      pt.ny * speed * 0.65 - (1.8 + Math.random() * 2.2),
      0.55 + Math.random() * 0.3
    );
  }

  if (subtleRimGlow) {
    acquireShadowTarget(element);
  }
  shieldComponentDuringBurst(element, durationMs);
  let lastAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const startAt = lastAt;

  function woodColorRgba(em, p, alpha) {
    const a = alpha.toFixed(3);
    if (em && em.rgb) {
      const { r, g, b } = em.rgb;
      if (p < 0.25) {
        return `rgba(${Math.min(255, Math.round(r * 0.65 + 90))}, ${Math.min(255, Math.round(g * 0.65 + 90))}, ${Math.min(255, Math.round(b * 0.65 + 90))}, ${a})`;
      }
      if (p < 0.68) {
        return `rgba(${r}, ${g}, ${b}, ${a})`;
      }
      return `rgba(${Math.round(r * 0.7)}, ${Math.round(g * 0.7)}, ${Math.round(b * 0.7)}, ${a})`;
    }
    if (p < 0.3) {
      return `rgba(255, 201, 107, ${a})`;
    }
    if (p < 0.68) {
      return `rgba(255, 139, 43, ${a})`;
    }
    return `rgba(200, 60, 16, ${a})`;
  }

  function tick(now) {
    const dtSec = Math.min(0.05, Math.max(0.008, (now - lastAt) / 1000));
    const dtNorm = dtSec * 60;
    lastAt = now;
    const elapsed = now - startAt;
    const globalT = Math.min(1, Math.max(0, elapsed / durationMs));

    ctx.clearRect(0, 0, width, height);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    if (subtleRimGlow && element.isConnected) {
      const glowEnv = globalT < 0.18
        ? (globalT / 0.18)
        : Math.max(0, 1 - (globalT - 0.18) / 0.82) ** 1.35;
      const rec = shadowRestoreMap.get(element);
      const glow = `0 0 9px rgba(255, 132, 36, ${(0.34 * glowEnv).toFixed(3)})`;
      element.style.boxShadow = rec && rec.origBoxShadow ? `${rec.origBoxShadow}, ${glow}` : glow;
    }

    let alive = 0;
    for (let i = 0; i < embers.length; i += 1) {
      const em = embers[i];
      const p = em.life / em.maxLife;
      if (p >= 1) continue;
      alive += 1;

      em.life += dtSec;

      const isBallistic = em.kind === 'ballistic';
      const drag = em.drag || 0.962;
      const curl = isBallistic ? 0 : (Math.sin(now * em.freq + em.seed) * 0.042 + Math.cos(now * em.freq * 0.57 + em.seed * 1.3) * 0.028) * dtNorm;
      em.vx = (em.vx + curl) * Math.pow(drag, dtNorm);
      em.vy = em.vy * Math.pow(drag, dtNorm) + em.buoyancy * dtNorm;
      em.x += em.vx * dtNorm;
      em.y += em.vy * dtNorm;

      // Soft wood pop spark can release 1 gentle tiny warm daughter speck
      if (em.kind === 'pop' && !em.splitDone && p >= em.splitAt) {
        em.splitDone = true;
        pushEmber(
          'cinder',
          em.x,
          em.y,
          em.vx * 0.55 + (Math.random() < 0.5 ? -0.55 : 0.55),
          em.vy * 0.7 - 0.35,
          0.32 + Math.random() * 0.18
        );
      }

      const fade = p < 0.15 ? (p / 0.15) : Math.max(0, 1 - (p - 0.15) / 0.85);
      if (isBallistic) {
        const tailX = em.x - em.vx * 3.0;
        const tailY = em.y - em.vy * 3.0;
        const grad = ctx.createLinearGradient(tailX, tailY, em.x, em.y);
        const alpha = Math.max(0, 1 - p);
        grad.addColorStop(0, woodColorRgba(em, 0.95, 0));
        grad.addColorStop(0.55, woodColorRgba(em, Math.min(1, p + 0.15), alpha * 0.85));
        grad.addColorStop(1, em.rgb ? woodColorRgba(em, 0.1, alpha) : `rgba(255, 250, 228, ${alpha.toFixed(3)})`);
        ctx.beginPath();
        ctx.moveTo(tailX, tailY);
        ctx.lineTo(em.x, em.y);
        ctx.strokeStyle = grad;
        ctx.lineWidth = Math.max(1.1, em.size * 0.72);
        ctx.lineCap = 'round';
        ctx.stroke();
        continue;
      }

      const breathe = 0.55 + 0.45 * Math.sin(now * 0.014 + em.seed);
      const alpha = Math.min(0.92, fade * breathe);

      // Subtle motion wisp for slightly faster embers (skipped when noStreaks is true)
      const spd = Math.hypot(em.vx, em.vy);
      if (!noStreaks && spd > 0.45) {
        const wispX = em.x - em.vx * 1.45;
        const wispY = em.y - em.vy * 1.45;
        const grad = ctx.createLinearGradient(wispX, wispY, em.x, em.y);
        grad.addColorStop(0, 'rgba(200, 60, 16, 0)');
        grad.addColorStop(1, woodColorRgba(em, p, alpha * 0.55));
        ctx.beginPath();
        ctx.moveTo(wispX, wispY);
        ctx.lineTo(em.x, em.y);
        ctx.strokeStyle = grad;
        ctx.lineWidth = Math.max(0.8, em.size * 0.65);
        ctx.lineCap = 'round';
        ctx.stroke();
      }

      // Soft warm outer ember halo + brighter warm core speck
      ctx.fillStyle = woodColorRgba(em, p, alpha * 0.38);
      ctx.fillRect(em.x - em.size, em.y - em.size, em.size * 2, em.size * 2);

      ctx.fillStyle = woodColorRgba(em, Math.max(0, p - 0.12), Math.min(0.95, alpha * 0.92));
      ctx.fillRect(em.x - em.size * 0.48, em.y - em.size * 0.48, em.size * 0.96, em.size * 0.96);
    }

    ctx.restore();

    if (alive > 0 && elapsed < durationMs + 160) {
      requestAnimationFrame(tick);
    } else {
      if (subtleRimGlow) {
        releaseShadowTarget(element);
      }
      canvas.remove();
    }
  }

  requestAnimationFrame(tick);
}

function triggerSliderHeatAndLight(input, clientX, clientY, options = {}) {
  if (shouldSkipOptionParticles()) return;
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (now - lastSliderShimmerAt < 200) return;
  lastSliderShimmerAt = now;

  const intensity = Math.max(0, Math.min(1, options.intensity ?? 0.5));
  const rectOverride = {
    left: clientX - 22,
    top: clientY - 10,
    width: 44,
    height: 20,
    right: clientX + 22,
    bottom: clientY + 10
  };
  const targetLayer = particleBackLayerEl || particleLayerEl;
  if (targetLayer) {
    runCandleShadowLight(input, targetLayer, {
      rectOverride,
      intensity: 0.22 + 0.68 * intensity,
      maxRadius: Math.round(115 + 85 * intensity),
      durationMs: 650,
      colors: options.colors,
      baseRgb: options.baseRgb,
      skipElementBoxShadow: true
    });
  }
  runWarmHeatShimmer(input, {
    rectOverride,
    maxScale: 10.0 + 28.0 * intensity,
    durationMs: 700,
    riseDist: Math.round(42 + 44 * intensity),
    bandHeight: 24,
    boxW: 72
  });
}

function spawnColorParticles(clientX, clientY, rgb, sliderValue = 0, sliderInput = null) {
  if (shouldSkipOptionParticles()) return;
  const intensity = sliderIntensity(sliderValue, 0, 255);
  const now = performance.now();
  if (now - lastColorParticleAt < 32) return;
  lastColorParticleAt = now;

  spawnParticles(clientX, clientY, {
    count: Math.max(1, Math.round(1 + intensity * 4)),
    intensity,
    baseRgb: rgb,
    colorPicker: true,
    variance: 48
  });
  if (sliderInput) {
    triggerSliderHeatAndLight(sliderInput, clientX, clientY, { baseRgb: rgb, intensity });
  }
}

function pointerCoords(event) {
  if (event && Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
    return { x: event.clientX, y: event.clientY };
  }
  return { x: lastPointer.x, y: lastPointer.y };
}

let lastBehindClickAt = 0;

function initCollapsibleAnimations() {
  document.querySelectorAll('.collapsible').forEach((details) => {
    details.addEventListener('toggle', () => {
      if (details.id === 'donate-section' && details.open) {
        const iframe = document.getElementById('kofiframe-options');
        if (iframe && !iframe.getAttribute('src') && iframe.dataset.src) {
          iframe.src = iframe.dataset.src;
        }
      }
      if (!shouldSkipOptionParticles()) {
        requestAnimationFrame(() => {
          if (details.open) {
            spawnParticlesBehindComponent(details);
          } else {
            spawnSmokeBehindComponent(details);
          }
        });
      }
    });
  });
}

function initInteractionParticles() {
  if (prefersReducedMotion) return;

  trackPointerPosition();

  const root = document.querySelector('.popup-root');
  if (!root) return;

  root.addEventListener(
    'click',
    (event) => {
      if (shouldSkipOptionParticles()) return;
      if (event.target instanceof HTMLInputElement && event.target.type === 'range') return;
      if (event.target instanceof HTMLSelectElement) return;
      if (event.target.closest && event.target.closest('.collapsible-summary')) return;
      if (event.target.closest && event.target.closest('.switch, .appearance-toggle-card')) return;
      if (event.target.closest && event.target.closest('.toggle-row')?.querySelector('input[type="checkbox"]')) return;

      const target = event.target.closest(
        'button, .nav-pill-btn, .category-tile, .mode-btn, .other-projects-btn, .btn, .modality-pick-card, .btn-pick-classifier, .update-banner-btn'
      );
      if (!target) return;

      const colors = getParticleColorsForElement(target);

      lastBehindClickAt = performance.now();
      spawnParticlesBehindComponent(target, { colors });
    },
    true
  );

  root.addEventListener(
    'input',
    (event) => {
      if (shouldSkipOptionParticles()) return;
      const input = event.target;
      if (!(input instanceof HTMLInputElement)) return;
      if (input.type !== 'range') return;
      if (input.classList.contains('color-channel-slider')) return;

      const thumb = getRangeThumbPosition(input);
      const colors = getParticleColorsForElement(input);
      const intensity = rangeInputIntensity(input);
      spawnParticles(thumb.x, thumb.y, {
        count: Math.max(1, Math.round(1 + intensity * 6)),
        intensity,
        colors
      });
      triggerSliderHeatAndLight(input, thumb.x, thumb.y, { colors, intensity });
    },
    true
  );

  root.addEventListener('change', (event) => {
    if (shouldSkipOptionParticles()) return;
    const el = event.target;
    if (el instanceof HTMLSelectElement) {
      if (el.id === 'batteryThreshold' && (parseInt(el.value || '0', 10) || 0) === 0) {
        spawnSmokeBehindComponent(el, { colors: getParticleColorsForElement(el) });
      } else {
        spawnParticlesBehindComponent(el, { colors: getParticleColorsForElement(el) });
      }
      return;
    }
    if (el instanceof HTMLInputElement && el.type === 'checkbox') {
      const hostEl = el.closest('.switch, .appearance-toggle-card') || el;
      const colors = getParticleColorsForElement(hostEl);
      const isMaster = el.id === 'enabled' || Boolean(hostEl.classList && hostEl.classList.contains('master-capsule-switch'));
      if (el.checked) {
        spawnParticlesBehindComponent(hostEl, {
          colors,
          ...(isMaster ? { count: 44, intensity: 1.2, isMaster: true } : {})
        });
      } else {
        spawnSmokeBehindComponent(hostEl, { colors, isMaster });
      }
    }
  });
}

const CATEGORY_SLIDE_CLASSES = [
  'category-panel--slide-in-right',
  'category-panel--slide-in-left',
  'category-panel--slide-out-left',
  'category-panel--slide-out-right'
];

function slideCategoryPanel(direction, updateFn) {
  const stage = categoryStageEl || (categoryPanelEl ? categoryPanelEl.parentElement : null);
  const isBackward = direction === 'backward';

  if (stage) {
    stage.querySelectorAll('.category-panel--ghost').forEach((g) => g.remove());
  }

  let ghost = null;
  if (
    !prefersReducedMotion &&
    stage &&
    categoryPanelEl &&
    !categoryPanelEl.hidden &&
    categoryPanelEl.innerHTML.trim() !== ''
  ) {
    ghost = categoryPanelEl.cloneNode(true);
    const origControls = categoryPanelEl.querySelectorAll('input, select, textarea');
    const ghostControls = ghost.querySelectorAll('input, select, textarea');
    for (let i = 0; i < origControls.length && i < ghostControls.length; i += 1) {
      const o = origControls[i];
      const g = ghostControls[i];
      if (o.type === 'checkbox' || o.type === 'radio') {
        g.checked = o.checked;
      } else {
        g.value = o.value;
      }
    }
    ghost.removeAttribute('id');
    ghost.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
    ghost.querySelectorAll('[for]').forEach((el) => el.removeAttribute('for'));
    ghost.setAttribute('aria-hidden', 'true');
    ghost.classList.remove(...CATEGORY_SLIDE_CLASSES);
    ghost.classList.add(
      'category-panel--ghost',
      isBackward ? 'category-panel--slide-out-right' : 'category-panel--slide-out-left'
    );
  }

  if (typeof updateFn === 'function') {
    updateFn();
  }

  if (ghost && stage) {
    stage.appendChild(ghost);
    let removed = false;
    const cleanup = () => {
      if (removed) return;
      removed = true;
      ghost.remove();
    };
    ghost.addEventListener('animationend', cleanup, { once: true });
    setTimeout(cleanup, 280);
  }

  if (!categoryPanelEl || categoryPanelEl.hidden || prefersReducedMotion) return;
  categoryPanelEl.classList.remove(...CATEGORY_SLIDE_CLASSES);
  void categoryPanelEl.offsetWidth;
  const inClass = isBackward ? 'category-panel--slide-in-left' : 'category-panel--slide-in-right';
  categoryPanelEl.classList.add(inClass);
  categoryPanelEl.addEventListener(
    'animationend',
    () => {
      categoryPanelEl.classList.remove(inClass);
    },
    { once: true }
  );
}

const CATEGORY_PANEL_MODE = {
  DETAIL: 'detail',
  PICK_MODALITY: 'pick_modality',
  PICK_CLASSIFIER: 'pick_classifier'
};

let categoryPanelState = {
  mode: CATEGORY_PANEL_MODE.DETAIL,
  context: 'edit',
  draftModality: null,
  targetEnsembleIndex: null,
  previousIndex: 0
};

let availableClassifiers = [];
let ensembleConfigs = [];
let runStateTimer = null;
let bellowsBannerTimer = null;
const startupTimers = [];
let classifierTimings = {};
let selectedCategoryIndex = 0;
let lockedPopupWidth = 0;
let refreshActiveReplaceLibrarySelector = null;
let cachedSliderFill = '';
let cachedSliderTrack = '';
const pageOpenedAt = performance.now();
let lastFocusRefreshAt = 0;

if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
  try {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      cachedSliderFill = '';
      cachedSliderTrack = '';
    });
  } catch (_) {}
}

function getDocumentScrollY() {
  return window.scrollY || document.documentElement.scrollTop || 0;
}

function restoreDocumentScrollY(scrollY) {
  window.scrollTo(0, scrollY);
}

function scrollCategoryStripToSelected() {
  if (!categoryStripEl) return;
  const selectedTile = categoryStripEl.children[selectedCategoryIndex];
  if (!selectedTile) return;

  const tileLeft = selectedTile.offsetLeft;
  const tileWidth = selectedTile.offsetWidth;
  const stripWidth = categoryStripEl.clientWidth;
  categoryStripEl.scrollLeft = Math.max(0, tileLeft - (stripWidth - tileWidth) / 2);
}

function updateClassifierRateLabels() {
  if (!categoryPanelEl) return;
  categoryPanelEl.querySelectorAll('[data-classifier-id]').forEach((row) => {
    const classifierId = row.dataset.classifierId;
    const rateEl = row.querySelector('.classifier-rate');
    const model = availableClassifiers.find((m) => m.id === classifierId);
    if (!rateEl || !model) return;
    rateEl.textContent = formatClassifierRate(classifierId, model.modalities || []);
  });
}

function stabilizePopupWidth() {
  const html = document.documentElement;
  if (html.classList && html.classList.contains('is-popup')) {
    lockedPopupWidth = 420;
    return;
  }
  const winW = window.innerWidth || html.clientWidth || 0;
  if (winW >= 680) {
    html.style.width = '';
    html.style.minWidth = '';
    lockedPopupWidth = 0;
    return;
  }
  const measured = Math.max(html.clientWidth || 0, 420);
  if (measured > lockedPopupWidth) {
    lockedPopupWidth = measured;
    html.style.width = `${lockedPopupWidth}px`;
    html.style.minWidth = `${lockedPopupWidth}px`;
  }
}

function getPreviewImageUrl() {
  if (ext.runtime && typeof ext.runtime.getURL === 'function') {
    return ext.runtime.getURL(PREVIEW_IMAGE_PATH);
  }
  return './preview-fire.jpg';
}

let currentStatusLogoPath = 'icons/icon-256.png';

function setStatusLogoSrc(relPath) {
  if (!statusLogoEl || !ext.runtime?.getURL) return;
  if (relPath === currentStatusLogoPath) return;
  currentStatusLogoPath = relPath;
  const nextUrl = ext.runtime.getURL(relPath);
  if (statusLogoEl.src !== nextUrl) {
    statusLogoEl.src = nextUrl;
  }
}

function updateHeaderStatus() {
  if (!runStateEl || !runStateTextEl) return;
  runStateEl.className = 'run-state';

  if (!isHostConnected) {
    runStateEl.classList.add('disconnected');
    runStateTextEl.textContent = 'No Native Host Detected';
    setStatusLogoSrc('icons/icon-256.png');
  } else if (enabledInput && !enabledInput.checked) {
    runStateEl.classList.add('paused');
    runStateTextEl.textContent = 'Paused (Disabled)';
    setStatusLogoSrc('icons/icon-256.png');
  } else if (isPowerPaused) {
    runStateEl.classList.add('paused');
    const reason = (currentPowerStatus && currentPowerStatus.vram_pressure && pauseOnVramPressureInput?.checked)
      ? 'giving way'
      : ((currentPowerStatus && currentPowerStatus.is_plugged_in === false) ? 'On Battery' : 'Low Battery');
    runStateTextEl.textContent = `Paused (${reason})`;
    setStatusLogoSrc('icons/icon-256.png');
  } else if (isClassifying) {
    runStateEl.classList.add('loading');
    runStateTextEl.textContent = classifyCount > 0
      ? `Classifying (${classifyCount})`
      : 'Classifying';
    setStatusLogoSrc('icons/icon-loading-256.png');
  } else {
    runStateEl.classList.add('idle');
    runStateTextEl.textContent = 'Idle';
    setStatusLogoSrc('icons/icon-256.png');
  }

  updateCalloutVisibility();
}

function setRunState(isLoading, activeCount = 0) {
  isClassifying = !!isLoading;
  classifyCount = Math.max(0, Number(activeCount) || 0);
  updateHeaderStatus();
}

let lastRunStateSig = null;

async function refreshRunState() {
  if (document.hidden) return;
  try {
    const resp = await ext.runtime.sendMessage({ type: 'GET_ACTIVITY_STATUS' });
    if (!resp || resp.ok !== true) return;
    const p = resp.power || null;
    const sig = JSON.stringify([
      Boolean(resp.isLoading),
      Math.max(0, Number(resp.activeCount) || 0),
      typeof resp.isPaused === 'boolean' ? resp.isPaused : isPowerPaused,
      p ? [p.is_plugged_in, p.battery_percent, p.charging] : null,
      Boolean(enabledInput?.checked)
    ]);
    if (sig === lastRunStateSig) return;
    lastRunStateSig = sig;
    isClassifying = !!resp.isLoading;
    classifyCount = Math.max(0, Number(resp.activeCount) || 0);
    if (typeof resp.isPaused === 'boolean') {
      isPowerPaused = resp.isPaused;
    }
    if (resp.power) {
      currentPowerStatus = resp.power;
      updatePowerUI(resp.power);
    }
    updateHeaderStatus();
  } catch {
    // Ignore transient messaging failures
  }
}

async function refreshPowerStatus() {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.getBattery === 'function') {
      try {
        const b = await navigator.getBattery();
        currentPowerStatus = {
          ok: true,
          is_plugged_in: Boolean(b.charging),
          battery_percent: Math.round(b.level * 100),
          charging: Boolean(b.charging),
          has_battery: true
        };
      } catch (_) {}
    }

    if (!currentPowerStatus) {
      const resp = await ext.runtime.sendMessage({ type: 'GET_POWER_STATUS' }).catch(() => null);
      if (resp && resp.ok) {
        currentPowerStatus = resp;
      }
    }

    if (currentPowerStatus) {
      updatePowerUI(currentPowerStatus);
    }
  } catch (_) {}
}

function updatePowerUI(power) {
  if (!power) return;
  const isPlugged = power.is_plugged_in !== false;
  const pct = typeof power.battery_percent === 'number' ? power.battery_percent : null;

  const pauseOnBattery = pauseOnBatteryInput ? pauseOnBatteryInput.checked : false;
  const threshold = parseInt(batteryThresholdSelect ? batteryThresholdSelect.value : '0', 10) || 0;
  const pauseBelow = threshold > 0;
  const pauseOnVram = pauseOnVramPressureInput ? pauseOnVramPressureInput.checked : false;

  isPowerPaused = (pauseOnBattery && !isPlugged) ||
                  (pauseBelow && pct != null && pct <= threshold) ||
                  (pauseOnVram && Boolean(power.vram_pressure));

  updateHeaderStatus();
}

function hasAnyPowerPolicyEnabled() {
  const pauseOnBattery = pauseOnBatteryInput ? pauseOnBatteryInput.checked : false;
  const threshold = parseInt(batteryThresholdSelect ? batteryThresholdSelect.value : '0', 10) || 0;
  const pauseOnVram = pauseOnVramPressureInput ? pauseOnVramPressureInput.checked : false;
  return Boolean(pauseOnBattery || threshold > 0 || pauseOnVram);
}

function updateDisplays() {
  classificationDelayValue.textContent = classificationDelayInput.value;
  imageCaptureQualityValue.textContent = parseFloat(imageCaptureQualityInput.value).toFixed(2);
  if (minImageDimensionInput && minImageDimensionValue) {
    const px = parseInt(minImageDimensionInput.value, 10);
    const safePx = Number.isFinite(px) ? px : 80;
    minImageDimensionValue.textContent = safePx <= 0 ? 'Off' : `${safePx} px`;
  }
  if (minTextLengthInput && minTextLengthValue) {
    const chars = parseInt(minTextLengthInput.value, 10);
    const safeChars = Number.isFinite(chars) ? chars : 250;
    minTextLengthValue.textContent = safeChars <= 0 ? 'Off' : `${safeChars} chars`;
  }
  [classificationDelayInput, imageCaptureQualityInput, minImageDimensionInput, minTextLengthInput].forEach((slider) => {
    if (slider) updateSliderBackground(slider);
  });
}

function updateSliderBackground(slider) {
  if (!slider || (slider.classList && slider.classList.contains('color-channel-slider'))) return;
  const min = parseFloat(slider.min) || 0;
  const max = parseFloat(slider.max) || 100;
  const value = parseFloat(slider.value) || 0;
  const percent = ((value - min) / Math.max(1e-6, max - min)) * 100;
  slider.style.background = `linear-gradient(to right, var(--slider-fill, #ff4400) 0%, var(--slider-fill, #ff4400) ${percent}%, var(--slider-track, #260a00) ${percent}%, var(--slider-track, #260a00) 100%)`;
}

function applyCategoryPanelThemeColor(color) {
  if (!categoryPanelEl || !color) return;
  const effectiveColor = orangeCategoryHighlights ? '#ff4400' : color;
  categoryPanelEl.style.setProperty('--cat-color', effectiveColor);
  categoryPanelEl.style.setProperty('--accent', effectiveColor);
  categoryPanelEl.style.setProperty('--accent-hover', effectiveColor);
  categoryPanelEl.style.setProperty('--accent-soft', `color-mix(in srgb, ${effectiveColor} 18%, transparent)`);
  categoryPanelEl.style.setProperty('--slider-fill', effectiveColor);
  categoryPanelEl.style.setProperty('--slider-track', `color-mix(in srgb, ${effectiveColor} 22%, #0c0908)`);
  categoryPanelEl.querySelectorAll('input[type="range"]:not(.color-channel-slider)').forEach((sl) => {
    updateSliderBackground(sl);
  });
}

function getEnsembleAccentColor(ensemble) {
  const mod = ensemble.modality || 'image';
  if (mod === 'image' || mod === 'video') {
    return ensemble.styles?.image?.borderColor || ensemble.styles?.video?.borderColor || '#FF0064';
  }
  if (mod === 'text') {
    const text = ensemble.styles?.text || {};
    return text.strikethroughColor || text.underlineColor || text.highlightColor || '#FF0064';
  }
  if (mod === 'audio') {
    return ensemble.styles?.audio?.badgeColor || '#FF0064';
  }
  return '#FF0064';
}

function createIconModeControl(labelText, value, onChange) {
  const row = document.createElement('div');
  row.className = 'style-row';

  const header = document.createElement('div');
  header.className = 'style-row-header';

  const label = document.createElement('span');
  label.className = 'style-row-label';
  label.textContent = labelText;

  const trio = document.createElement('div');
  trio.className = 'mode-trio';
  trio.setAttribute('role', 'group');
  trio.setAttribute('aria-label', `${labelText} mode`);

  const initialMode = value || 'hover';
  trio.dataset.mode = initialMode;

  // Smooth sliding frosted glass glider
  const glider = document.createElement('span');
  glider.className = 'mode-glider';
  glider.setAttribute('aria-hidden', 'true');
  trio.appendChild(glider);

  const modes = [
    { value: 'off', label: 'Off' },
    { value: 'hover', label: 'Hover' },
    { value: 'always', label: 'Always' }
  ];

  modes.forEach((mode) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mode-btn';
    btn.title = mode.label;
    btn.setAttribute('aria-label', mode.label);
    btn.innerHTML = MODE_ICONS[mode.value];
    if (initialMode === mode.value) btn.classList.add('active');
    btn.addEventListener('click', () => {
      trio.dataset.mode = mode.value;
      trio.querySelectorAll('.mode-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      onChange(mode.value);
    });
    trio.appendChild(btn);
  });

  header.appendChild(label);
  header.appendChild(trio);
  row.appendChild(header);
  return row;
}

function appendSliderToRow(row, slider) {
  slider.className = 'style-row-slider';
  updateSliderBackground(slider);
  row.appendChild(slider);
}

function createColorSliders(labelText, initialColor, onChange) {
  const wrapper = document.createElement('div');
  wrapper.className = 'color-sliders-wrapper';

  const label = document.createElement('span');
  label.textContent = labelText;
  wrapper.appendChild(label);

  const slidersContainer = document.createElement('div');
  slidersContainer.className = 'sliders-container';

  const rgb = VE.hexToRgb(initialColor) || { r: 255, g: 0, b: 100 };
  const preview = document.createElement('div');
  preview.className = 'color-preview';
  preview.style.backgroundColor = `rgb(${rgb.r}, ${rgb.g}, ${rgb.b})`;

  const readCurrentRgb = () => ({
    r: parseInt(rInput.value, 10) || 0,
    g: parseInt(gInput.value, 10) || 0,
    b: parseInt(bInput.value, 10) || 0
  });

  let rInput;
  let gInput;
  let bInput;

  const emitColorParticles = (_event, sliderInput) => {
    const thumb = getRangeThumbPosition(sliderInput);
    const sliderValue = parseInt(sliderInput.value, 10) || 0;
    spawnColorParticles(thumb.x, thumb.y, readCurrentRgb(), sliderValue, sliderInput);
  };

  const makeSlider = (name, value) => {
    const container = document.createElement('label');
    container.textContent = `${name}`;
    const input = document.createElement('input');
    input.type = 'range';
    input.min = '0';
    input.max = '255';
    input.value = String(value);
    input.className = 'color-channel-slider';

    if (name === 'R') {
      input.style.background = `linear-gradient(to right, rgb(0, ${rgb.g}, ${rgb.b}), rgb(255, ${rgb.g}, ${rgb.b}))`;
    } else if (name === 'G') {
      input.style.background = `linear-gradient(to right, rgb(${rgb.r}, 0, ${rgb.b}), rgb(${rgb.r}, 255, ${rgb.b}))`;
    } else if (name === 'B') {
      input.style.background = `linear-gradient(to right, rgb(${rgb.r}, ${rgb.g}, 0), rgb(${rgb.r}, ${rgb.g}, 255))`;
    }

    const valueEl = document.createElement('span');
    valueEl.textContent = String(value);

    const syncColor = (event) => {
      valueEl.textContent = input.value;
      const updated = readCurrentRgb();

      rInput.style.background = `linear-gradient(to right, rgb(0, ${updated.g}, ${updated.b}), rgb(255, ${updated.g}, ${updated.b}))`;
      gInput.style.background = `linear-gradient(to right, rgb(${updated.r}, 0, ${updated.b}), rgb(${updated.r}, 255, ${updated.b}))`;
      bInput.style.background = `linear-gradient(to right, rgb(${updated.r}, ${updated.g}, 0), rgb(${updated.r}, ${updated.g}, 255))`;

      preview.style.backgroundColor = `rgb(${updated.r}, ${updated.g}, ${updated.b})`;
      onChange(VE.rgbToHex(updated));
      emitColorParticles(event, input);
    };

    input.addEventListener('input', syncColor);
    input.addEventListener('pointermove', (event) => {
      if (event.buttons !== 1) return;
      emitColorParticles(event, input);
    });

    container.appendChild(input);
    container.appendChild(valueEl);
    return { container, input };
  };

  const rSlider = makeSlider('R', rgb.r);
  rInput = rSlider.input;
  const gSlider = makeSlider('G', rgb.g);
  gInput = gSlider.input;
  const bSlider = makeSlider('B', rgb.b);
  bInput = bSlider.input;

  slidersContainer.appendChild(rSlider.container);
  slidersContainer.appendChild(gSlider.container);
  slidersContainer.appendChild(bSlider.container);

  wrapper.appendChild(slidersContainer);
  wrapper.appendChild(preview);

  return wrapper;
}

function createLivePreview(ensemble) {
  const wrap = document.createElement('div');
  wrap.className = 'live-preview';

  const stage = document.createElement('div');
  stage.className = 'preview-stage';

  let targetEl = null;
  let isHovered = false;
  const previewSettings = {
    blurAmount: 3,
    borderMultiplier: 1,
    borderColor: '#ff0064',
    textBlurAmount: 2
  };

  if ((ensemble.modality || 'image') === 'image') {
    stage.classList.add('preview-stage-image');
    const imageWrap = document.createElement('div');
    imageWrap.className = 'preview-image-wrap';

    targetEl = document.createElement('img');
    targetEl.width = 752;
    targetEl.height = 560;
    targetEl.decoding = 'async';
    targetEl.src = getPreviewImageUrl();
    targetEl.alt = 'Preview';
    targetEl.addEventListener('load', () => {
      perfMark('preview_loaded');
      requestAnimationFrame(() => {
        if (!document.documentElement.classList.contains('is-popup')) {
          stabilizePopupWidth();
        }
        refresh();
      });
    });

    imageWrap.appendChild(targetEl);
    stage.appendChild(imageWrap);

    stage.addEventListener('mouseenter', () => {
      isHovered = true;
      if (targetEl) VE.applyImageInteractionState(targetEl, 'hover');
    });
    stage.addEventListener('mouseleave', () => {
      isHovered = false;
      if (targetEl) VE.applyImageInteractionState(targetEl, 'rest');
    });
  } else {
    targetEl = document.createElement('p');
    targetEl.className = 'preview-text';
    targetEl.textContent = LOREM;
    stage.appendChild(targetEl);
  }

  const refresh = () => {
    if (!targetEl || !VE) return;
    previewSettings.cornerDockedBadge = cornerDockedBadgeInput ? Boolean(cornerDockedBadgeInput.checked) : true;
    VE.applyPreviewFromEnsemble(targetEl, ensemble, previewSettings, availableClassifiers);
    if (isHovered && (ensemble.modality || 'image') === 'image') {
      VE.applyImageInteractionState(targetEl, 'hover');
    }
  };

  refresh();
  wrap.appendChild(stage);

  const caption = document.createElement('p');
  caption.className = 'preview-caption';
  if ((ensemble.modality || 'image') === 'image') {
    caption.textContent =
      '“The Burning of the Houses of Lords and Commons, October 16, 1834” by real human J. M. W. Turner';
  } else {
    caption.textContent =
      'Eyewitness account by Thomas Carlyle (1834) of the Houses of Parliament burning.';
  }
  wrap.appendChild(caption);

  return { element: wrap, refresh };
}

function createSwitch(checked, onChange) {
  const label = document.createElement('label');
  label.className = 'switch';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = checked;
  const track = document.createElement('span');
  track.className = 'capsule-track';
  track.setAttribute('aria-hidden', 'true');
  const thumb = document.createElement('span');
  thumb.className = 'capsule-thumb';
  const dots = document.createElement('span');
  dots.className = 'capsule-dots';
  dots.innerHTML = '<i></i><i></i><i></i>';
  thumb.appendChild(dots);
  track.appendChild(thumb);
  input.addEventListener('change', () => onChange(input.checked));
  label.appendChild(input);
  label.appendChild(track);
  return label;
}

function generateEnsembleId(modality) {
  const prefix = modality || 'cat';
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function formatModalityLabel(modality) {
  if (!modality) return 'Images';
  switch (String(modality).toLowerCase()) {
    case 'image': return 'Images';
    case 'text': return 'Text';
    case 'video': return 'Video';
    case 'audio': return 'Audio';
    default: return String(modality).charAt(0).toUpperCase() + String(modality).slice(1);
  }
}

function getModalityIconSrc(modality) {
  const mod = String(modality || 'image').toLowerCase();
  if (typeof ext !== 'undefined' && ext.runtime && typeof ext.runtime.getURL === 'function') {
    try {
      return ext.runtime.getURL(`docs/assets/modality-${mod}.png`);
    } catch (_) {}
  }
  return `../docs/assets/modality-${mod}.png`;
}

function getCompatibleClassifiers(modality) {
  const supported = modality || 'image';
  return availableClassifiers.filter((model) => {
    const modalities = Array.isArray(model.modalities)
      ? model.modalities
      : (model.modality ? [model.modality] : []);
    return modalities.length === 0 || modalities.includes(supported);
  });
}

function formatClassifierRate(classifierId, modalities) {
  const t = classifierTimings && classifierTimings[classifierId];
  if (!t || !t.avgMs || t.avgMs <= 0) return '—';
  const perSec = 1000 / t.avgMs;
  const mods = Array.isArray(modalities) ? modalities : (modalities ? [modalities] : []);
  const unit = mods.includes('image')
    ? 'img/s'
    : mods.includes('text')
      ? 'txt/s'
      : mods.includes('video')
        ? 'vid/s'
        : mods.includes('audio')
          ? 'aud/s'
          : '/s';
  return `${perSec.toFixed(3)} ${unit}`;
}

function getAlignedWeights(classifierIds, weights) {
  const sourceWeights = Array.isArray(weights) ? weights : [];
  return classifierIds.map((_, index) => ENS.normalizeEnsembleWeight(sourceWeights[index]));
}

function normalizeWeightsToSumOne(classifierIds, weights) {
  const alignedWeights = getAlignedWeights(classifierIds, weights);
  const total = alignedWeights.reduce((sum, weight) => sum + weight, 0);
  if (!alignedWeights.length) return [];
  if (alignedWeights.length === 1) return [1];
  if (total <= 0) return alignedWeights.map(() => 1 / alignedWeights.length);
  return alignedWeights.map((weight) => weight / total);
}

function redistributeLinkedWeights(classifierIds, currentWeights, activeIndex, nextActiveValue) {
  const count = Array.isArray(classifierIds) ? classifierIds.length : 0;
  if (count <= 0) return [];
  if (count === 1) return [1];

  const nextWeights = normalizeWeightsToSumOne(classifierIds, currentWeights);
  const activeValue = Math.max(0, Math.min(1, Number(nextActiveValue) || 0));
  const otherIndices = classifierIds.map((_, index) => index).filter((index) => index !== activeIndex);

  nextWeights[activeIndex] = activeValue;
  const remaining = Math.max(0, 1 - activeValue);
  const currentOtherTotal = otherIndices.reduce((sum, index) => sum + Math.max(0, nextWeights[index]), 0);

  if (otherIndices.length === 1) {
    nextWeights[otherIndices[0]] = remaining;
  } else if (currentOtherTotal > 0) {
    otherIndices.forEach((index) => {
      nextWeights[index] = (Math.max(0, nextWeights[index]) / currentOtherTotal) * remaining;
    });
  } else {
    const evenShare = remaining / otherIndices.length;
    otherIndices.forEach((index) => {
      nextWeights[index] = evenShare;
    });
  }

  const total = nextWeights.reduce((sum, weight) => sum + weight, 0);
  const correction = 1 - total;
  if (Math.abs(correction) > 1e-9) {
    const correctionIndex = otherIndices.length ? otherIndices[otherIndices.length - 1] : activeIndex;
    nextWeights[correctionIndex] = Math.max(0, nextWeights[correctionIndex] + correction);
  }

  return nextWeights;
}

function updateEnsembleClassifiers(ensemble, nextClassifiers) {
  const currentClassifiers = Array.isArray(ensemble.classifiers) ? ensemble.classifiers : [];
  const currentWeights = Array.isArray(ensemble.weights) ? ensemble.weights : [];
  const weightByClassifier = new Map(
    currentClassifiers.map((classifierId, index) => [classifierId, currentWeights[index]])
  );

  ensemble.classifiers = nextClassifiers;
  ensemble.weights = normalizeWeightsToSumOne(
    nextClassifiers,
    nextClassifiers.map((classifierId) => weightByClassifier.get(classifierId))
  );
  if (ensemble.classifierArgs && typeof ensemble.classifierArgs === 'object') {
    const keepSet = new Set(nextClassifiers);
    Object.keys(ensemble.classifierArgs).forEach((cid) => {
      if (!keepSet.has(cid)) {
        delete ensemble.classifierArgs[cid];
      }
    });
    if (Object.keys(ensemble.classifierArgs).length === 0) {
      delete ensemble.classifierArgs;
    }
  }
}

function getClassifierArgValue(ensemble, classifierId, argDef) {
  const saved = ensemble?.classifierArgs?.[classifierId]?.[argDef.key];
  return saved !== undefined ? saved : argDef.default;
}

function setClassifierArgValue(ensemble, classifierId, argKey, value) {
  if (!ensemble.classifierArgs || typeof ensemble.classifierArgs !== 'object') {
    ensemble.classifierArgs = {};
  }
  if (!ensemble.classifierArgs[classifierId] || typeof ensemble.classifierArgs[classifierId] !== 'object') {
    ensemble.classifierArgs[classifierId] = {};
  }
  ensemble.classifierArgs[classifierId][argKey] = value;
}

function formatClassifierArgSliderValue(value, argDef) {
  const num = Number(value);
  if (!Number.isFinite(num)) return String(value ?? '');
  const stepStr = String(argDef.step ?? '1');
  const dotIdx = stepStr.indexOf('.');
  const decimals = dotIdx >= 0 ? Math.max(0, stepStr.length - dotIdx - 1) : 0;
  const formatted = decimals > 0 ? num.toFixed(decimals) : String(Math.round(num));
  return argDef.unit ? `${formatted}${argDef.unit}` : formatted;
}

function renderClassifierArgumentsDrawer(ensemble, classifierId, argDefs) {
  const drawer = document.createElement('div');
  drawer.className = 'classifier-args-drawer';

  argDefs.forEach((argDef) => {
    if (!argDef || !argDef.key || !argDef.type) return;
    const row = document.createElement('div');
    row.className = 'classifier-arg-row';

    const labelEl = document.createElement('label');
    labelEl.className = 'classifier-arg-label';
    labelEl.textContent = argDef.label || argDef.key;
    const inputId = `clf-arg-${ensemble.id || 'ens'}-${classifierId}-${argDef.key}`.replace(/[^a-zA-Z0-9_-]/g, '_');
    labelEl.htmlFor = inputId;

    const controlWrap = document.createElement('div');
    controlWrap.className = 'classifier-arg-control';

    const currentVal = getClassifierArgValue(ensemble, classifierId, argDef);
    const argType = String(argDef.type).toLowerCase();

    if (argType === 'slider') {
      const sliderWrap = document.createElement('div');
      sliderWrap.className = 'classifier-arg-slider-wrap';

      const slider = document.createElement('input');
      slider.id = inputId;
      slider.type = 'range';
      slider.className = 'classifier-arg-slider';
      slider.min = String(argDef.min ?? 0);
      slider.max = String(argDef.max ?? 1);
      slider.step = String(argDef.step ?? 1);
      slider.value = String(currentVal ?? argDef.min ?? 0);

      const valEl = document.createElement('span');
      valEl.className = 'classifier-arg-slider-value';
      valEl.textContent = formatClassifierArgSliderValue(slider.value, argDef);

      updateSliderBackground(slider);
      slider.addEventListener('input', () => {
        const numericVal = Number(slider.value);
        setClassifierArgValue(ensemble, classifierId, argDef.key, Number.isFinite(numericVal) ? numericVal : argDef.default);
        valEl.textContent = formatClassifierArgSliderValue(slider.value, argDef);
        updateSliderBackground(slider);
        scheduleSaveEnsembles();
      });

      sliderWrap.appendChild(slider);
      sliderWrap.appendChild(valEl);
      controlWrap.appendChild(sliderWrap);
    } else if (argType === 'toggle') {
      const sw = document.createElement('label');
      sw.className = 'switch switch-sm classifier-arg-toggle';
      const checkbox = document.createElement('input');
      checkbox.id = inputId;
      checkbox.type = 'checkbox';
      checkbox.checked = Boolean(currentVal);
      checkbox.addEventListener('change', () => {
        setClassifierArgValue(ensemble, classifierId, argDef.key, Boolean(checkbox.checked));
        saveEnsembles();
      });
      const track = document.createElement('span');
      track.className = 'capsule-track';
      track.setAttribute('aria-hidden', 'true');
      const thumb = document.createElement('span');
      thumb.className = 'capsule-thumb';
      thumb.innerHTML = '<span class="capsule-dots"><i></i><i></i><i></i></span>';
      track.appendChild(thumb);
      sw.appendChild(checkbox);
      sw.appendChild(track);
      controlWrap.appendChild(sw);
    } else if (argType === 'text') {
      const textInput = document.createElement('input');
      textInput.id = inputId;
      textInput.type = 'text';
      textInput.className = 'classifier-arg-text';
      textInput.value = currentVal != null ? String(currentVal) : '';
      if (argDef.placeholder) {
        textInput.placeholder = String(argDef.placeholder);
      }
      textInput.addEventListener('input', () => {
        setClassifierArgValue(ensemble, classifierId, argDef.key, textInput.value);
        scheduleSaveEnsembles();
      });
      controlWrap.appendChild(textInput);
    } else if (argType === 'dropdown') {
      const selectEl = document.createElement('select');
      selectEl.id = inputId;
      selectEl.className = 'classifier-arg-select';
      const opts = Array.isArray(argDef.options) ? argDef.options : [];
      opts.forEach((opt) => {
        if (!opt) return;
        const optEl = document.createElement('option');
        optEl.value = String(opt.value ?? '');
        optEl.textContent = String(opt.label ?? opt.value ?? '');
        selectEl.appendChild(optEl);
      });
      selectEl.value = String(currentVal ?? argDef.default ?? '');
      selectEl.addEventListener('change', () => {
        setClassifierArgValue(ensemble, classifierId, argDef.key, selectEl.value);
        saveEnsembles();
      });
      controlWrap.appendChild(selectEl);
    }

    row.appendChild(labelEl);
    row.appendChild(controlWrap);
    drawer.appendChild(row);
  });

  return drawer;
}

function renderWeightsEditor(ensemble, classifierIds, classifierLookup) {
  const section = document.createElement('div');
  section.className = 'ensemble-weight-editor';



  const alignedWeights = normalizeWeightsToSumOne(classifierIds, ensemble.weights);
  if (!Array.isArray(ensemble.weights) || ensemble.weights.length !== classifierIds.length) {
    ensemble.weights = alignedWeights.slice();
  }

  const weightInputs = [];
  const weightValueEls = [];

  const syncWeights = (nextWeights) => {
    const normalizedWeights = normalizeWeightsToSumOne(classifierIds, nextWeights);
    ensemble.weights = normalizedWeights;
    weightInputs.forEach((slider, index) => {
      slider.value = String(normalizedWeights[index] ?? 0);
      updateSliderBackground(slider);
    });
    weightValueEls.forEach((valueEl, index) => {
      valueEl.textContent = `${Math.round((normalizedWeights[index] ?? 0) * 100)}%`;
    });
  };

  classifierIds.forEach((classifierId, index) => {
    const row = document.createElement('div');
    row.className = 'ensemble-weight-row';

    const rowHeader = document.createElement('div');
    rowHeader.className = 'ensemble-weight-row-header';

    const name = document.createElement('span');
    name.className = 'ensemble-weight-name';
    name.textContent = classifierLookup.get(classifierId) || classifierId;

    const value = document.createElement('span');
    value.className = 'ensemble-weight-value';
    value.textContent = `${Math.round((alignedWeights[index] ?? 0) * 100)}%`;

    const input = document.createElement('input');
    input.type = 'range';
    input.min = '0';
    input.max = '1';
    input.step = '0.01';
    input.value = String(alignedWeights[index] ?? 0);
    updateSliderBackground(input);
    input.addEventListener('input', () => {
      syncWeights(redistributeLinkedWeights(classifierIds, ensemble.weights, index, input.value));
      scheduleSaveEnsembles();
    });

    rowHeader.appendChild(name);
    rowHeader.appendChild(value);
    row.appendChild(rowHeader);
    row.appendChild(input);
    section.appendChild(row);

    weightInputs.push(input);
    weightValueEls.push(value);
  });

  syncWeights(alignedWeights);
  return section;
}

function getDefaultEnsembleName(index) {
  return `Category ${index + 1}`;
}

function getCategoryLabelForSelection(selectedClassifiers, classifierLookup, index, modality = 'image') {
  if (selectedClassifiers.length === 1) {
    const cid = selectedClassifiers[0];
    const fromLookup = classifierLookup && classifierLookup.get(cid);
    if (fromLookup) return fromLookup;
    return modality === 'text' ? 'AI text' : 'AI generated';
  }
  return getDefaultEnsembleName(index);
}

function getCategoryDisplayName(ensemble, index) {
  const selectedClassifiers = Array.isArray(ensemble.classifiers) ? ensemble.classifiers : [];
  if (typeof ensemble.name === 'string' && ensemble.name.trim()) {
    return ensemble.name.trim();
  }
  const labelsMap = new Map();
  availableClassifiers.forEach((m) => {
    if (m && m.id && typeof m.label === 'string' && m.label.trim()) {
      labelsMap.set(m.id, m.label.trim());
    }
  });
  return getCategoryLabelForSelection(selectedClassifiers, labelsMap, index, ensemble.modality || 'image');
}

async function writeStoragePayload(payload) {
  if (!payload || typeof payload !== 'object') return;
  if (ext.storage && ext.storage.local && ext.storage.local.set) {
    try {
      await ext.storage.local.set(payload);
    } catch (e) {
      console.error('Failed to save to local storage:', e);
    }
  }
  if (ext.storage && ext.storage.sync && ext.storage.sync.set) {
    try {
      await ext.storage.sync.set(payload);
    } catch (e) {
      console.warn('Failed to save to sync storage:', e);
    }
  }
}

async function saveEnsembles() {
  await writeStoragePayload({ ensembleConfigsV2: ensembleConfigs });
}

let saveEnsemblesTimer = null;

function scheduleSaveEnsembles() {
  if (saveEnsemblesTimer) clearTimeout(saveEnsemblesTimer);
  saveEnsemblesTimer = setTimeout(() => {
    saveEnsemblesTimer = null;
    saveEnsembles();
  }, 100);
}

function flushSaveEnsembles() {
  if (!saveEnsemblesTimer) return saveEnsembles();
  clearTimeout(saveEnsemblesTimer);
  saveEnsemblesTimer = null;
  return saveEnsembles();
}

document.addEventListener('pointerup', () => {
  if (saveEnsemblesTimer) flushSaveEnsembles();
}, true);

function normalizeSelectedIndex() {
  if (!ensembleConfigs.length) {
    selectedCategoryIndex = 0;
    return;
  }
  if (selectedCategoryIndex < 0 || selectedCategoryIndex >= ensembleConfigs.length) {
    selectedCategoryIndex = 0;
  }
}

function renderCategoryStrip(classifierNamesById) {
  if (!categoryStripEl) return;
  categoryStripEl.innerHTML = '';

  ensembleConfigs.forEach((ensemble, index) => {
    const color = getEnsembleAccentColor(ensemble);
    const name = getCategoryDisplayName(ensemble, index, classifierNamesById);
    const isEnabled = ensemble.enabled !== false;
    const isSelected = categoryPanelState.mode === CATEGORY_PANEL_MODE.DETAIL && index === selectedCategoryIndex;

    // Card Container (Holds Indented Tile & Attached Delete Button Beneath)
    const card = document.createElement('div');
    card.className = `category-card ${isSelected ? 'selected' : ''} ${!isEnabled ? 'disabled-cat' : ''}`;
    card.style.setProperty('--tile-color', color);

    // Indented Tile (Hole in canvas with tint of category color)
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = `category-tile ${isSelected ? 'selected' : ''} ${!isEnabled ? 'disabled-cat' : ''}`;
    tile.dataset.catIndex = String(index);
    tile.setAttribute('role', 'tab');
    tile.setAttribute('aria-selected', isSelected ? 'true' : 'false');
    tile.style.setProperty('--tile-color', color);

    const remainingShield = activeCategoryShieldUntil - performance.now();
    if (remainingShield > 40 && index === activeCategoryShieldIndex) {
      shieldComponentDuringBurst(card, remainingShield);
    }

    const nameEl = document.createElement('span');
    nameEl.className = 'tile-name';
    nameEl.textContent = name;

    const metaEl = document.createElement('span');
    metaEl.className = 'tile-meta';
    const modEl = document.createElement('span');
    modEl.className = 'tile-meta-modality';
    modEl.textContent = formatModalityLabel(ensemble.modality);
    metaEl.appendChild(modEl);

    const footerEl = document.createElement('span');
    footerEl.className = 'tile-footer';

    const statusEl = document.createElement('span');
    statusEl.className = 'tile-status';
    statusEl.textContent = isEnabled ? 'Enabled' : 'Disabled';

    const prioVal =
      typeof ensemble.priority === 'number' && Number.isFinite(ensemble.priority)
        ? Math.max(1, Math.min(10, Math.round(ensemble.priority)))
        : 5;
    const prioEl = document.createElement('span');
    prioEl.className = 'tile-meta-priority';
    prioEl.textContent = String(prioVal);
    prioEl.title = `Classification priority ${prioVal}`;

    footerEl.appendChild(statusEl);
    footerEl.appendChild(prioEl);

    tile.appendChild(nameEl);
    tile.appendChild(metaEl);
    tile.appendChild(footerEl);

    tile.addEventListener('click', () => {
      const prevMode = categoryPanelState.mode;
      const prevIndex = selectedCategoryIndex;
      if (prevMode === CATEGORY_PANEL_MODE.DETAIL && index === prevIndex) return;
      const direction = prevMode !== CATEGORY_PANEL_MODE.DETAIL
        ? 'backward'
        : (index > prevIndex ? 'forward' : 'backward');

      slideCategoryPanel(direction, () => {
        categoryPanelState.mode = CATEGORY_PANEL_MODE.DETAIL;
        categoryPanelState.context = 'edit';
        categoryPanelState.draftModality = null;
        categoryPanelState.targetEnsembleIndex = null;
        selectedCategoryIndex = index;
        renderEnsembles({ scrollStripToSelection: true });
      });
    });

    // Attached Remove Button beneath (3s hold to delete with left-to-right fill)
    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'category-delete-btn';
    deleteBtn.setAttribute('aria-label', `Hold for 3 seconds to remove category ${name}`);

    const fillEl = document.createElement('div');
    fillEl.className = 'category-delete-fill';

    const labelWrap = document.createElement('span');
    labelWrap.className = 'category-delete-label';
    labelWrap.innerHTML = `
      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
        <polyline points="3 6 5 6 21 6"></polyline>
        <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
      </svg>
      <span class="delete-text">Hold to delete</span>
    `;

    deleteBtn.appendChild(fillEl);
    deleteBtn.appendChild(labelWrap);

    let holdTimeout = null;
    let isHolding = false;
    const HOLD_DURATION_MS = 3000;

    const startHold = (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      e.stopPropagation();
      if (isHolding) return;
      isHolding = true;

      deleteBtn.classList.add('holding');
      fillEl.style.transition = `width ${HOLD_DURATION_MS}ms linear`;
      fillEl.style.width = '100%';

      const deleteText = labelWrap.querySelector('.delete-text');
      if (deleteText) deleteText.textContent = 'Deleting...';

      holdTimeout = setTimeout(() => {
        isHolding = false;
        deleteBtn.classList.remove('holding');
        deleteBtn.classList.add('deleted');

        if (typeof spawnClickParticles === 'function') {
          const rect = deleteBtn.getBoundingClientRect();
          spawnClickParticles(rect.left + rect.width / 2, rect.top + rect.height / 2, color);
        }

        ensembleConfigs = ensembleConfigs.filter((_, idx) => idx !== index);
        normalizeSelectedIndex();
        renderEnsembles({ scrollStripToSelection: true });
        saveEnsembles();
      }, HOLD_DURATION_MS);
    };

    const cancelHold = (e) => {
      if (!isHolding) return;
      isHolding = false;
      if (holdTimeout) {
        clearTimeout(holdTimeout);
        holdTimeout = null;
      }
      deleteBtn.classList.remove('holding');
      fillEl.style.transition = 'width 0.22s cubic-bezier(0.25, 1, 0.5, 1)';
      fillEl.style.width = '0%';

      const deleteText = labelWrap.querySelector('.delete-text');
      if (deleteText) deleteText.textContent = 'Hold to delete';
    };

    deleteBtn.addEventListener('pointerdown', startHold);
    deleteBtn.addEventListener('pointerup', cancelHold);
    deleteBtn.addEventListener('pointercancel', cancelHold);
    deleteBtn.addEventListener('pointerleave', cancelHold);
    deleteBtn.addEventListener('contextmenu', (e) => e.preventDefault());

    card.appendChild(tile);
    card.appendChild(deleteBtn);
    categoryStripEl.appendChild(card);
  });

  if (addEnsembleBtn) {
    categoryStripEl.appendChild(addEnsembleBtn);
  }
}

function renderModalityPicker(classifierNamesById) {
  categoryPanelEl.innerHTML = '';

  const container = document.createElement('div');
  container.className = 'wizard-container';

  // Top header with Back/Cancel button and step indicator
  const header = document.createElement('div');
  header.className = 'wizard-header';

  const topBar = document.createElement('div');
  topBar.className = 'wizard-top-bar';

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'wizard-cancel-btn';
  cancelBtn.innerHTML = `
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
      <line x1="18" y1="6" x2="6" y2="18"></line>
      <line x1="6" y1="6" x2="18" y2="18"></line>
    </svg>
    <span>Cancel</span>
  `;
  cancelBtn.addEventListener('click', () => {
    slideCategoryPanel('backward', () => {
      categoryPanelState.mode = CATEGORY_PANEL_MODE.DETAIL;
      categoryPanelState.context = 'edit';
      categoryPanelState.draftModality = null;
      categoryPanelState.targetEnsembleIndex = null;
      if (categoryPanelState.previousIndex >= 0 && categoryPanelState.previousIndex < ensembleConfigs.length) {
        selectedCategoryIndex = categoryPanelState.previousIndex;
      } else {
        normalizeSelectedIndex();
      }
      renderEnsembles({ scrollStripToSelection: true });
    });
  });

  topBar.appendChild(cancelBtn);
  header.appendChild(topBar);

  const title = document.createElement('h3');
  title.className = 'wizard-title';
  title.textContent = 'Choose Category Modality';

  const subtitle = document.createElement('p');
  subtitle.className = 'wizard-subtitle';
  subtitle.textContent = 'Select what type of content this category will inspect and classify.';

  header.appendChild(title);
  header.appendChild(subtitle);
  container.appendChild(header);

  // Modality Grid (2x2)
  const grid = document.createElement('div');
  grid.className = 'modality-picker-grid';

  const modalities = [
    {
      key: 'image',
      name: 'Images',
      desc: 'Detect synthetic photos, digital artwork, and imagery'
    },
    {
      key: 'text',
      name: 'Text',
      desc: 'Detect AI-generated articles, reviews, and written content'
    },
    {
      key: 'video',
      name: 'Video',
      desc: 'Detect synthetic video footage, animations, and deepfakes'
    },
    {
      key: 'audio',
      name: 'Audio',
      desc: 'Detect synthetic voice, speech clones, and generated music'
    }
  ];

  modalities.forEach((mod) => {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'modality-pick-card';

    const count = getCompatibleClassifiers(mod.key).length;
    const countLabel = count === 1 ? '1 model available' : `${count} models available`;
    const iconUrl = getModalityIconSrc(mod.key);

    const iconWrap = document.createElement('div');
    iconWrap.className = 'modality-card-icon';
    const img = document.createElement('img');
    img.src = iconUrl;
    img.alt = mod.name;
    img.className = 'modality-card-img';
    iconWrap.appendChild(img);

    const info = document.createElement('div');
    info.className = 'modality-card-info';
    const titleEl = document.createElement('span');
    titleEl.className = 'modality-card-title';
    titleEl.textContent = mod.name;
    const descEl = document.createElement('span');
    descEl.className = 'modality-card-desc';
    descEl.textContent = mod.desc;
    info.appendChild(titleEl);
    info.appendChild(descEl);

    const countSpan = document.createElement('span');
    countSpan.className = 'modality-card-count';
    countSpan.textContent = countLabel;

    card.appendChild(iconWrap);
    card.appendChild(info);
    card.appendChild(countSpan);

    card.addEventListener('click', () => {
      slideCategoryPanel('forward', () => {
        categoryPanelState.draftModality = mod.key;
        categoryPanelState.mode = CATEGORY_PANEL_MODE.PICK_CLASSIFIER;
        renderCategoryPanel(selectedCategoryIndex, classifierNamesById);
      });
    });

    grid.appendChild(card);
  });

  container.appendChild(grid);
  categoryPanelEl.appendChild(container);
}

function renderClassifierPicker(classifierNamesById) {
  categoryPanelEl.innerHTML = '';

  const isCreate = categoryPanelState.context === 'create';
  const modality = categoryPanelState.draftModality || 'image';
  const modalityLabel = formatModalityLabel(modality);

  const container = document.createElement('div');
  container.className = 'wizard-container';

  // Header
  const header = document.createElement('div');
  header.className = 'wizard-header';

  const topBar = document.createElement('div');
  topBar.className = 'wizard-top-bar';

  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'wizard-back-btn';
  backBtn.innerHTML = `
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
      <polyline points="15 18 9 12 15 6"></polyline>
    </svg>
    <span>Back</span>
  `;

  if (isCreate) {
    backBtn.addEventListener('click', () => {
      slideCategoryPanel('backward', () => {
        categoryPanelState.mode = CATEGORY_PANEL_MODE.PICK_MODALITY;
        renderCategoryPanel(selectedCategoryIndex, classifierNamesById);
      });
    });
  } else {
    backBtn.addEventListener('click', () => {
      slideCategoryPanel('backward', () => {
        categoryPanelState.mode = CATEGORY_PANEL_MODE.DETAIL;
        categoryPanelState.context = 'edit';
        categoryPanelState.draftModality = null;
        categoryPanelState.targetEnsembleIndex = null;
        renderCategoryPanel(selectedCategoryIndex, classifierNamesById);
      });
    });
  }

  topBar.appendChild(backBtn);
  header.appendChild(topBar);

  const titleRow = document.createElement('div');
  titleRow.className = 'wizard-title-row';

  const title = document.createElement('h3');
  title.className = 'wizard-title';

  const targetEnsemble = !isCreate && categoryPanelState.targetEnsembleIndex != null
    ? ensembleConfigs[categoryPanelState.targetEnsembleIndex]
    : null;
  const targetName = targetEnsemble
    ? getCategoryDisplayName(targetEnsemble, categoryPanelState.targetEnsembleIndex, classifierNamesById)
    : '';

  title.textContent = isCreate
    ? 'Select Initial Classifier'
    : `Add Classifier to ${targetName}`;

  titleRow.appendChild(title);
  header.appendChild(titleRow);

  const subtitle = document.createElement('p');
  subtitle.className = 'wizard-subtitle';
  subtitle.textContent = isCreate
    ? `Pick the primary classifier model for your ${modalityLabel.toLowerCase()} category.`
    : `Choose a compatible ${modalityLabel.toLowerCase()} model to add to this ensemble category.`;
  header.appendChild(subtitle);

  container.appendChild(header);

  // List of classifiers
  const list = document.createElement('div');
  list.className = 'classifier-picker-list';

  const compatible = getCompatibleClassifiers(modality);
  const activeClassifierIds = targetEnsemble && Array.isArray(targetEnsemble.classifiers)
    ? targetEnsemble.classifiers
    : [];

  if (compatible.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'classifier-picker-empty';
    empty.innerHTML = `
      <div class="picker-empty-icon">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="10"></circle>
          <line x1="12" y1="8" x2="12" y2="12"></line>
          <line x1="12" y1="16" x2="12.01" y2="16"></line>
        </svg>
      </div>
      <h4>No ${modalityLabel} Classifiers Installed</h4>
      <p>Download ${modalityLabel.toLowerCase()} classifiers from the Classifiers page to create and run categories for this media type.</p>
    `;

    const openHubBtn = document.createElement('button');
    openHubBtn.type = 'button';
    openHubBtn.className = 'btn btn-outline';
    openHubBtn.textContent = 'Download Classifiers';
    openHubBtn.addEventListener('click', () => {
      const msgType = isHostConnected ? 'OPEN_MODELS_HUB' : 'OPEN_ONBOARDING';
      ext.runtime.sendMessage({ type: msgType }).catch(() => {});
    });

    empty.appendChild(openHubBtn);
    if (modality === 'image' || modality === 'text') {
      const forgeBtn = document.createElement('button');
      forgeBtn.type = 'button';
      forgeBtn.className = 'btn btn-outline';
      forgeBtn.style.marginTop = '8px';
      forgeBtn.style.borderColor = 'rgba(52, 211, 153, 0.55)';
      forgeBtn.style.color = '#6ee7b7';
      forgeBtn.textContent = 'Make Your Own Classifier (FvF Bellows)';
      forgeBtn.addEventListener('click', () => {
        ext.runtime.sendMessage({ type: 'OPEN_BELLOWS', modality }).catch(() => {});
      });
      empty.appendChild(forgeBtn);
    }
    list.appendChild(empty);
  } else {
    compatible.forEach((model) => {
      const isAlreadyActive = !isCreate && activeClassifierIds.includes(model.id);

      const card = document.createElement('div');
      card.className = `classifier-pick-card ${isAlreadyActive ? 'is-active' : ''}`;

      const main = document.createElement('div');
      main.className = 'classifier-pick-card-main';

      const nameEl = document.createElement('span');
      nameEl.className = 'classifier-pick-name';
      nameEl.textContent = model.name || model.id;

      const meta = document.createElement('div');
      meta.className = 'classifier-pick-meta';

      const rateEl = document.createElement('span');
      rateEl.className = 'classifier-rate';
      rateEl.textContent = formatClassifierRate(model.id, model.modalities || (model.modality ? [model.modality] : []));

      meta.appendChild(rateEl);
      if (model.description) {
        const descEl = document.createElement('span');
        descEl.className = 'classifier-rate';
        descEl.textContent = `• ${model.description}`;
        meta.appendChild(descEl);
      }

      main.appendChild(nameEl);
      main.appendChild(meta);
      card.appendChild(main);

      const selectBtn = document.createElement('button');
      selectBtn.type = 'button';
      selectBtn.className = `btn-pick-classifier ${isAlreadyActive ? 'is-active' : ''}`;
      selectBtn.disabled = isAlreadyActive;
      selectBtn.textContent = isAlreadyActive
        ? 'Active ✓'
        : (isCreate ? 'Select Classifier' : '+ Add Classifier');

      const handleSelect = async () => {
        if (isAlreadyActive) return;

        if (isCreate) {
          const newEnsemble = createNewEnsemble(modality);
          newEnsemble.classifiers = [model.id];
          const suggestedLabel = typeof model.label === 'string' && model.label.trim()
            ? model.label.trim()
            : (modality === 'text' ? 'AI text' : 'AI generated');
          newEnsemble.name = suggestedLabel;
          newEnsemble.threshold = resolveSuggestedThreshold(model);
          ensembleConfigs.push(newEnsemble);
          selectedCategoryIndex = ensembleConfigs.length - 1;
          await saveEnsembles();
          slideCategoryPanel('forward', () => {
            categoryPanelState.mode = CATEGORY_PANEL_MODE.DETAIL;
            categoryPanelState.context = 'edit';
            categoryPanelState.draftModality = null;
            categoryPanelState.targetEnsembleIndex = null;
            renderEnsembles({ scrollStripToSelection: true });
          });
        } else if (targetEnsemble) {
          const nextClassifiers = [...activeClassifierIds, model.id];
          updateEnsembleClassifiers(targetEnsemble, nextClassifiers);
          await saveEnsembles();
          slideCategoryPanel('backward', () => {
            categoryPanelState.mode = CATEGORY_PANEL_MODE.DETAIL;
            categoryPanelState.context = 'edit';
            categoryPanelState.draftModality = null;
            categoryPanelState.targetEnsembleIndex = null;
            renderEnsembles();
          });
        }
      };

      selectBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        handleSelect();
      });

      if (!isAlreadyActive) {
        card.style.cursor = 'pointer';
        card.addEventListener('click', handleSelect);
      }

      card.appendChild(selectBtn);
      list.appendChild(card);
    });
  }

  if (modality === 'image' || modality === 'text') {
    const bellowsCard = document.createElement('div');
    bellowsCard.className = 'classifier-pick-card';
    bellowsCard.style.borderColor = 'rgba(52, 211, 153, 0.45)';
    bellowsCard.style.background = 'rgba(16, 185, 129, 0.08)';
    bellowsCard.style.cursor = 'pointer';
    bellowsCard.innerHTML = `
      <div class="classifier-pick-card-main">
        <span class="classifier-pick-name" style="color: #6ee7b7;">Make Your Own Classifier (FvF Bellows)</span>
        <div class="classifier-pick-meta">
          <span class="classifier-rate">Train a custom ${modalityLabel.toLowerCase()} classifier locally on your own hardware</span>
        </div>
      </div>
      <button type="button" class="btn-pick-classifier" style="border-color: rgba(52, 211, 153, 0.55); color: #6ee7b7;">Launch Bellows →</button>
    `;
    bellowsCard.addEventListener('click', () => {
      ext.runtime.sendMessage({ type: 'OPEN_BELLOWS', modality }).catch(() => {});
    });
    list.appendChild(bellowsCard);
  }

  container.appendChild(list);
  categoryPanelEl.appendChild(container);
}

function renderCategoryPanel(index, classifierNamesById) {
  refreshActiveReplaceLibrarySelector = null;
  if (!categoryPanelEl) return;

  if (categoryPanelState.mode === CATEGORY_PANEL_MODE.PICK_MODALITY) {
    renderModalityPicker(classifierNamesById);
    return;
  }

  if (categoryPanelState.mode === CATEGORY_PANEL_MODE.PICK_CLASSIFIER) {
    renderClassifierPicker(classifierNamesById);
    return;
  }

  const ensemble = ensembleConfigs[index];
  if (!ensemble) {
    categoryPanelEl.innerHTML = '';
    return;
  }

  applyCategoryPanelThemeColor(getEnsembleAccentColor(ensemble));
  categoryPanelEl.innerHTML = '';

  const preview = createLivePreview(ensemble);
  categoryPanelEl.appendChild(preview.element);

  const header = document.createElement('div');
  header.className = 'category-detail-header';

  const selectedClassifiers = Array.isArray(ensemble.classifiers) ? ensemble.classifiers : [];
  const suggestedModel = selectedClassifiers.length === 1
    ? availableClassifiers.find((m) => m && m.id === selectedClassifiers[0])
    : null;
  const suggestedLabel = (suggestedModel && typeof suggestedModel.label === 'string' && suggestedModel.label.trim())
    ? suggestedModel.label.trim()
    : getCategoryLabelForSelection(selectedClassifiers, null, index, ensemble.modality || 'image');

  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.className = 'input-text';
  nameInput.value = typeof ensemble.name === 'string' && ensemble.name.trim() ? ensemble.name : suggestedLabel;
  nameInput.placeholder = suggestedLabel;
  nameInput.addEventListener('input', () => {
    ensemble.name = nameInput.value.trim();
    scheduleSaveEnsembles();
    const card = categoryStripEl?.children?.[index];
    const nameSpan = card?.querySelector?.('.tile-name');
    if (nameSpan) {
      nameSpan.textContent = getCategoryDisplayName(ensemble, index);
    } else {
      renderCategoryStrip();
    }
    lastRenderedEnsemblesKey = '';
  });
  header.appendChild(nameInput);

  // Modality display badge (display only, not dropdown)
  const modalityBadge = document.createElement('span');
  modalityBadge.className = 'category-modality-badge';
  modalityBadge.textContent = formatModalityLabel(ensemble.modality);
  header.appendChild(modalityBadge);

  const enabledWrap = document.createElement('div');
  enabledWrap.className = 'toggle-row';
  enabledWrap.style.padding = '0';
  const enabledLabel = document.createElement('span');
  enabledLabel.className = 'toggle-row-text';
  enabledLabel.textContent = 'Enabled';
  const enabledSwitch = createSwitch(ensemble.enabled !== false, (checked) => {
    ensemble.enabled = checked;
    saveEnsembles();
    renderCategoryStrip(classifierNamesById);
  });
  enabledWrap.appendChild(enabledLabel);
  enabledWrap.appendChild(enabledSwitch);
  header.appendChild(enabledWrap);

  categoryPanelEl.appendChild(header);

  const thresholdBlock = document.createElement('div');
  thresholdBlock.className = 'threshold-row';
  const thresholdLabel = document.createElement('div');
  thresholdLabel.className = 'field-label';
  const thresholdValue = document.createElement('span');
  thresholdValue.className = 'field-value-inline';
  thresholdValue.textContent = `${Math.round((ensemble.threshold ?? 0.5) * 100)}%`;
  thresholdLabel.appendChild(document.createTextNode('Detection threshold'));
  thresholdLabel.appendChild(thresholdValue);

  const thresholdInput = document.createElement('input');
  thresholdInput.type = 'range';
  thresholdInput.min = '0';
  thresholdInput.max = '1';
  thresholdInput.step = '0.01';
  thresholdInput.value = typeof ensemble.threshold === 'number' ? ensemble.threshold : 0.5;
  updateSliderBackground(thresholdInput);
  thresholdInput.addEventListener('input', () => {
    ensemble.threshold = parseFloat(thresholdInput.value);
    thresholdValue.textContent = `${Math.round(ensemble.threshold * 100)}%`;
    updateSliderBackground(thresholdInput);
    scheduleSaveEnsembles();
  });

  thresholdBlock.appendChild(thresholdLabel);
  thresholdBlock.appendChild(thresholdInput);
  categoryPanelEl.appendChild(thresholdBlock);

  // Category classification priority slider (1-10, full width, beneath detection threshold)
  const currentPriority =
    typeof ensemble.priority === 'number' && Number.isFinite(ensemble.priority)
      ? Math.max(1, Math.min(10, Math.round(ensemble.priority)))
      : 5;
  const formatPriorityLabel = (val) => {
    if (val === 1) return '1 (Highest)';
    if (val === 10) return '10 (Lowest)';
    return String(val);
  };
  const priorityBlock = document.createElement('div');
  priorityBlock.className = 'priority-row';
  const priorityLabel = document.createElement('div');
  priorityLabel.className = 'field-label';
  const priorityValue = document.createElement('span');
  priorityValue.className = 'field-value-inline';
  priorityValue.textContent = formatPriorityLabel(currentPriority);
  priorityLabel.appendChild(document.createTextNode('Classification priority'));
  priorityLabel.appendChild(priorityValue);

  const priorityInput = document.createElement('input');
  priorityInput.type = 'range';
  priorityInput.min = '1';
  priorityInput.max = '10';
  priorityInput.step = '1';
  priorityInput.value = String(currentPriority);
  updateSliderBackground(priorityInput);
  priorityInput.addEventListener('input', () => {
    const val = Math.max(1, Math.min(10, parseInt(priorityInput.value, 10) || 5));
    ensemble.priority = val;
    priorityValue.textContent = formatPriorityLabel(val);
    updateSliderBackground(priorityInput);
    const card = categoryStripEl?.children?.[index];
    const prioEl = card?.querySelector?.('.tile-meta-priority');
    if (prioEl) {
      prioEl.textContent = String(val);
      prioEl.title = `Classification priority ${val}`;
    } else {
      renderCategoryStrip(classifierNamesById);
    }
    lastRenderedEnsemblesKey = '';
    scheduleSaveEnsembles();
  });

  const priorityHints = document.createElement('div');
  priorityHints.className = 'priority-scale-hints';
  priorityHints.innerHTML = '<span>1 (First)</span><span>10 (Last)</span>';

  priorityBlock.appendChild(priorityLabel);
  priorityBlock.appendChild(priorityInput);
  priorityBlock.appendChild(priorityHints);
  categoryPanelEl.appendChild(priorityBlock);

  // Active Classifiers section
  const classifiersLabelRow = document.createElement('div');
  classifiersLabelRow.style.display = 'flex';
  classifiersLabelRow.style.alignItems = 'center';
  classifiersLabelRow.style.justifyContent = 'space-between';
  classifiersLabelRow.style.marginBottom = '6px';

  const classifiersLabel = document.createElement('div');
  classifiersLabel.className = 'section-label';
  classifiersLabel.style.margin = '0';
  classifiersLabel.textContent = 'Classifiers';

  const currentSelected = Array.isArray(ensemble.classifiers) ? ensemble.classifiers : [];
  const countTag = document.createElement('span');
  countTag.className = 'classifier-rate';
  countTag.textContent = `${currentSelected.length} active`;

  classifiersLabelRow.appendChild(classifiersLabel);
  classifiersLabelRow.appendChild(countTag);
  categoryPanelEl.appendChild(classifiersLabelRow);

  const activeList = document.createElement('div');
  activeList.className = 'active-classifier-list';

  if (!currentSelected.length) {
    const empty = document.createElement('div');
    empty.className = 'active-classifier-empty';
    empty.textContent = 'No active classifiers in this category. Add at least one classifier to enable scanning.';
    activeList.appendChild(empty);
  } else {
    currentSelected.forEach((classifierId) => {
      const model = availableClassifiers.find((m) => m.id === classifierId) || { id: classifierId, name: classifierNamesById?.get(classifierId) || classifierId };
      const argDefs = Array.isArray(model.arguments) ? model.arguments : [];
      const hasArgs = argDefs.length > 0;

      const itemWrap = document.createElement('div');
      itemWrap.className = 'active-classifier-item';

      const row = document.createElement('div');
      row.className = hasArgs ? 'active-classifier-row has-args' : 'active-classifier-row';
      row.dataset.classifierId = classifierId;

      const info = document.createElement('div');
      info.className = 'classifier-toggle-info';

      const nameEl = document.createElement('span');
      nameEl.className = 'classifier-toggle-name';
      nameEl.textContent = model.name || model.id || classifierId;

      const rateEl = document.createElement('span');
      rateEl.className = 'classifier-rate';
      rateEl.textContent = formatClassifierRate(classifierId, model.modalities || (model.modality ? [model.modality] : []));

      info.appendChild(nameEl);
      info.appendChild(rateEl);

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'classifier-remove-btn';
      removeBtn.setAttribute('aria-label', `Remove classifier ${nameEl.textContent}`);
      removeBtn.innerHTML = `
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <line x1="18" y1="6" x2="6" y2="18"></line>
          <line x1="6" y1="6" x2="18" y2="18"></line>
        </svg>
        <span>Remove</span>
      `;

      removeBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const nextClassifiers = (ensemble.classifiers || []).filter((id) => id !== classifierId);
        updateEnsembleClassifiers(ensemble, nextClassifiers);
        await saveEnsembles();
        renderEnsembles();
      });

      row.appendChild(info);
      row.appendChild(removeBtn);
      itemWrap.appendChild(row);

      if (hasArgs) {
        itemWrap.appendChild(renderClassifierArgumentsDrawer(ensemble, classifierId, argDefs));
      }

      activeList.appendChild(itemWrap);
    });
  }

  categoryPanelEl.appendChild(activeList);

  const addClassifierBtn = document.createElement('button');
  addClassifierBtn.type = 'button';
  addClassifierBtn.className = 'btn-add-classifier';
  addClassifierBtn.id = 'btn-add-ensemble-classifier';
  addClassifierBtn.innerHTML = `
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
      <line x1="12" y1="5" x2="12" y2="19"></line>
      <line x1="5" y1="12" x2="19" y2="12"></line>
    </svg>
    <span>+ Add Classifier</span>
  `;
  addClassifierBtn.addEventListener('click', () => {
    slideCategoryPanel('forward', () => {
      categoryPanelState = {
        mode: CATEGORY_PANEL_MODE.PICK_CLASSIFIER,
        context: 'add_classifier',
        draftModality: ensemble.modality || 'image',
        targetEnsembleIndex: index,
        previousIndex: index
      };
      renderCategoryPanel(index, classifierNamesById);
    });
  });
  categoryPanelEl.appendChild(addClassifierBtn);

  if (currentSelected.length > 1) {
    categoryPanelEl.appendChild(renderWeightsEditor(ensemble, currentSelected, classifierNamesById));
  }

  const stylesLabel = document.createElement('div');
  stylesLabel.className = 'section-label';
  stylesLabel.textContent = 'Appearance';
  categoryPanelEl.appendChild(stylesLabel);

  // Side-by-side full-width flagging behavior toggles above the Badge control
  const createCompactAppearanceToggle = (labelText, titleText, checked, onChange) => {
    const card = document.createElement('label');
    card.className = 'appearance-toggle-card';
    card.title = titleText;

    const textSpan = document.createElement('span');
    textSpan.className = 'appearance-toggle-label';
    textSpan.textContent = labelText;

    const sw = document.createElement('span');
    sw.className = 'switch switch-sm';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = Boolean(checked);
    input.addEventListener('change', () => onChange(input.checked));
    const track = document.createElement('span');
    track.className = 'capsule-track';
    track.setAttribute('aria-hidden', 'true');
    const thumb = document.createElement('span');
    thumb.className = 'capsule-thumb';
    thumb.innerHTML = '<span class="capsule-dots"><i></i><i></i><i></i></span>';
    track.appendChild(thumb);
    sw.appendChild(input);
    sw.appendChild(track);

    card.appendChild(textSpan);
    card.appendChild(sw);
    return card;
  };

  const appearanceTogglesRow = document.createElement('div');
  appearanceTogglesRow.className = 'appearance-toggles-row';
  appearanceTogglesRow.appendChild(
    createCompactAppearanceToggle(
      'Block by default',
      'Block content immediately when detected, then keep blocked or unblock once classification confirms it is safe',
      Boolean(ensemble.flagByDefault),
      (val) => {
        ensemble.flagByDefault = Boolean(val);
        saveEnsembles();
      }
    )
  );
  appearanceTogglesRow.appendChild(
    createCompactAppearanceToggle(
      'Finished flash',
      'Subtle category-colored flash when classification finishes and content is not blocked',
      Boolean(ensemble.safeFlash),
      (val) => {
        ensemble.safeFlash = Boolean(val);
        saveEnsembles();
      }
    )
  );
  categoryPanelEl.appendChild(appearanceTogglesRow);

  const onPreviewUpdate = () => preview.refresh();
  const onColorChange = (updater) => (value) => {
    updater(value);
    applyCategoryPanelThemeColor(getEnsembleAccentColor(ensemble));
    scheduleSaveEnsembles();
    preview.refresh();
    renderCategoryStrip(classifierNamesById);
  };

  if ((ensemble.modality || 'image') === 'image') {
    const imageStyles = ensemble.styles?.image || {};

    // 1. Replace mode control (off / hover / always) + installed library selector (above Badge)
    const replaceMode = imageStyles.replaceMode || 'off';
    const libraryRow = document.createElement('div');
    libraryRow.className = 'replace-library-row';
    libraryRow.hidden = replaceMode === 'off';

    const renderReplaceLibrarySelector = () => {
      libraryRow.innerHTML = '';
      const installedLibs = (availableImageLibraries || []).filter((lib) => lib && lib.installed);
      const headerRow = document.createElement('div');
      headerRow.className = 'replace-library-header';
      const lbl = document.createElement('span');
      lbl.className = 'replace-library-label';
      lbl.textContent = 'Replacement image library';
      headerRow.appendChild(lbl);

      const manageLink = document.createElement('button');
      manageLink.type = 'button';
      manageLink.className = 'btn btn-outline';
      manageLink.style.cssText = 'font-size: 11px; padding: 3px 8px;';
      manageLink.textContent = 'Manage libraries';
      manageLink.addEventListener('click', () => {
        ext.runtime.sendMessage({ type: 'OPEN_MODELS_HUB' }).catch(() => {
          if (ext.tabs && ext.tabs.create) {
            ext.tabs.create({ url: ext.runtime.getURL('docs/index.html?screen=2&manage=1') });
          }
        });
      });
      headerRow.appendChild(manageLink);
      libraryRow.appendChild(headerRow);

      if (!installedLibs.length) {
        const empty = document.createElement('div');
        empty.className = 'replace-library-empty';
        empty.textContent = 'No image libraries installed yet. Open FvF Classifiers to install NASA/Met packs or link a local folder.';
        libraryRow.appendChild(empty);
        return;
      }

      const selectEl = document.createElement('select');
      selectEl.className = 'replace-library-select';
      installedLibs.forEach((lib) => {
        const opt = document.createElement('option');
        opt.value = lib.id;
        opt.textContent = `${lib.name} (${lib.image_count} images)`;
        selectEl.appendChild(opt);
      });

      const currentLibId = typeof imageStyles.replaceLibraryId === 'string' ? imageStyles.replaceLibraryId : '';
      const hasMatch = installedLibs.some((l) => l.id === currentLibId);
      if (hasMatch) {
        selectEl.value = currentLibId;
      } else {
        selectEl.value = installedLibs[0].id;
        ensemble.styles = ensemble.styles || {};
        ensemble.styles.image = ensemble.styles.image || {};
        ensemble.styles.image.replaceLibraryId = selectEl.value;
        saveEnsembles();
      }

      selectEl.addEventListener('change', () => {
        ensemble.styles = ensemble.styles || {};
        ensemble.styles.image = ensemble.styles.image || {};
        ensemble.styles.image.replaceLibraryId = selectEl.value;
        saveEnsembles();
        onPreviewUpdate();
      });
      libraryRow.appendChild(selectEl);
    };

    const replaceRow = createIconModeControl('Replace', replaceMode, (value) => {
      ensemble.styles = ensemble.styles || {};
      ensemble.styles.image = ensemble.styles.image || {};
      ensemble.styles.image.replaceMode = value;
      libraryRow.hidden = value === 'off';
      if (value !== 'off') {
        renderReplaceLibrarySelector();
      }
      saveEnsembles();
      onPreviewUpdate();
    });
    categoryPanelEl.appendChild(replaceRow);
    renderReplaceLibrarySelector();
    refreshActiveReplaceLibrarySelector = renderReplaceLibrarySelector;
    categoryPanelEl.appendChild(libraryRow);

    // 2. Badge mode control
    const badgeMode = imageStyles.badgeMode || (imageStyles.applyBadge === false ? 'off' : 'hover');
    const badgeRow = createIconModeControl('Badge', badgeMode, (value) => {
      ensemble.styles = ensemble.styles || {};
      ensemble.styles.image = ensemble.styles.image || {};
      ensemble.styles.image.badgeMode = value;
      saveEnsembles();
      onPreviewUpdate();
    });
    categoryPanelEl.appendChild(badgeRow);

    // 3. Blur mode control
    const blurMode = imageStyles.blurMode || (imageStyles.applyBlur === false ? 'off' : 'hover');
    const blurRow = createIconModeControl('Blur', blurMode, (value) => {
      ensemble.styles = ensemble.styles || {};
      ensemble.styles.image = ensemble.styles.image || {};
      ensemble.styles.image.blurMode = value;
      saveEnsembles();
      onPreviewUpdate();
    });
    const blurRange = document.createElement('input');
    blurRange.type = 'range';
    blurRange.min = '0';
    blurRange.max = '20';
    blurRange.value = imageStyles.blurAmount ?? 3;
    blurRange.addEventListener('input', () => {
      ensemble.styles = ensemble.styles || {};
      ensemble.styles.image = ensemble.styles.image || {};
      ensemble.styles.image.blurAmount = parseFloat(blurRange.value) || 0;
      updateSliderBackground(blurRange);
      scheduleSaveEnsembles();
      onPreviewUpdate();
    });
    appendSliderToRow(blurRow, blurRange);
    categoryPanelEl.appendChild(blurRow);

    // 4. Border mode control
    const borderMode = imageStyles.borderMode || (imageStyles.applyBorder === false ? 'off' : 'hover');
    const borderRow = createIconModeControl('Border', borderMode, (value) => {
      ensemble.styles = ensemble.styles || {};
      ensemble.styles.image = ensemble.styles.image || {};
      ensemble.styles.image.borderMode = value;
      saveEnsembles();
      onPreviewUpdate();
    });
    const borderMultiplier = document.createElement('input');
    borderMultiplier.type = 'range';
    borderMultiplier.min = '0';
    borderMultiplier.max = '5';
    borderMultiplier.step = '0.1';
    borderMultiplier.value = imageStyles.borderMultiplier ?? 1;
    borderMultiplier.addEventListener('input', () => {
      ensemble.styles = ensemble.styles || {};
      ensemble.styles.image = ensemble.styles.image || {};
      ensemble.styles.image.borderMultiplier = parseFloat(borderMultiplier.value) || 1;
      updateSliderBackground(borderMultiplier);
      scheduleSaveEnsembles();
      onPreviewUpdate();
    });
    appendSliderToRow(borderRow, borderMultiplier);
    categoryPanelEl.appendChild(borderRow);

    // 5. Renamed 'Border color' simply to 'Color'
    categoryPanelEl.appendChild(
      createColorSliders(
        'Color',
        imageStyles.borderColor || '#ff0064',
        onColorChange((value) => {
          ensemble.styles = ensemble.styles || {};
          ensemble.styles.image = ensemble.styles.image || {};
          ensemble.styles.image.borderColor = value;
        })
      )
    );
  } else {
    const textStyles = ensemble.styles?.text || {};

    const blurMode = textStyles.blurMode || (textStyles.applyBlur === false ? 'off' : 'hover');
    const blurRow = createIconModeControl('Blur', blurMode, (value) => {
      ensemble.styles = ensemble.styles || {};
      ensemble.styles.text = ensemble.styles.text || {};
      ensemble.styles.text.blurMode = value;
      saveEnsembles();
      onPreviewUpdate();
    });
    const blurRange = document.createElement('input');
    blurRange.type = 'range';
    blurRange.min = '0';
    blurRange.max = '10';
    blurRange.step = '0.5';
    blurRange.value = textStyles.blurAmount ?? 2;
    blurRange.addEventListener('input', () => {
      ensemble.styles = ensemble.styles || {};
      ensemble.styles.text = ensemble.styles.text || {};
      ensemble.styles.text.blurAmount = parseFloat(blurRange.value) || 0;
      updateSliderBackground(blurRange);
      scheduleSaveEnsembles();
      onPreviewUpdate();
    });
    appendSliderToRow(blurRow, blurRange);
    categoryPanelEl.appendChild(blurRow);

    const underlineMode = textStyles.underlineMode || (textStyles.applyUnderline === true ? 'hover' : 'off');
    const underlineRow = createIconModeControl('Underline', underlineMode, (value) => {
      ensemble.styles = ensemble.styles || {};
      ensemble.styles.text = ensemble.styles.text || {};
      ensemble.styles.text.underlineMode = value;
      saveEnsembles();
      onPreviewUpdate();
    });
    categoryPanelEl.appendChild(underlineRow);

    const strikeMode =
      textStyles.strikethroughMode || (textStyles.applyStrikethrough === false ? 'off' : 'hover');
    const strikeRow = createIconModeControl('Strikethrough', strikeMode, (value) => {
      ensemble.styles = ensemble.styles || {};
      ensemble.styles.text = ensemble.styles.text || {};
      ensemble.styles.text.strikethroughMode = value;
      saveEnsembles();
      onPreviewUpdate();
    });
    categoryPanelEl.appendChild(strikeRow);

    const lineColor = textStyles.strikethroughColor || textStyles.underlineColor || '#ff0064';
    categoryPanelEl.appendChild(
      createColorSliders(
        'Line color',
        lineColor,
        onColorChange((value) => {
          ensemble.styles = ensemble.styles || {};
          ensemble.styles.text = ensemble.styles.text || {};
          ensemble.styles.text.strikethroughColor = value;
          ensemble.styles.text.underlineColor = value;
        })
      )
    );

    const highlightMode = textStyles.highlightMode || (textStyles.applyHighlight === true ? 'hover' : 'off');
    const highlightRow = createIconModeControl('Highlight', highlightMode, (value) => {
      ensemble.styles = ensemble.styles || {};
      ensemble.styles.text = ensemble.styles.text || {};
      ensemble.styles.text.highlightMode = value;
      saveEnsembles();
      onPreviewUpdate();
    });
    categoryPanelEl.appendChild(highlightRow);

    categoryPanelEl.appendChild(
      createColorSliders(
        'Highlight color',
        textStyles.highlightColor || '#fff3a1',
        onColorChange((value) => {
          ensemble.styles = ensemble.styles || {};
          ensemble.styles.text = ensemble.styles.text || {};
          ensemble.styles.text.highlightColor = value;
        })
      )
    );
  }


}

function compactClassifiersForUi(list) {
  if (!Array.isArray(list)) return [];
  return list.map((m) => {
    if (!m || typeof m !== 'object') return m;
    return {
      id: m.id,
      name: m.name,
      label: m.label,
      modality: m.modality,
      modalities: m.modalities,
      description: m.description,
      suggested_threshold: m.suggested_threshold,
      default_threshold: m.default_threshold,
      arguments: m.arguments
    };
  });
}

function compactImageLibrariesForUi(list) {
  if (!Array.isArray(list)) return [];
  return list.map((lib) => {
    if (!lib || typeof lib !== 'object') return lib;
    return {
      id: lib.id,
      name: lib.name,
      installed: Boolean(lib.installed),
      image_count: lib.image_count || 0
    };
  });
}

function computeEnsemblesRenderKey() {
  return JSON.stringify({
    ensembles: ensembleConfigs,
    classifiers: compactClassifiersForUi(availableClassifiers),
    libs: compactImageLibrariesForUi(availableImageLibraries),
    selectedCategoryIndex,
    mode: categoryPanelState.mode,
    context: categoryPanelState.context,
    draftModality: categoryPanelState.draftModality,
    targetEnsembleIndex: categoryPanelState.targetEnsembleIndex,
    cornerDockedBadge: cornerDockedBadgeInput ? Boolean(cornerDockedBadgeInput.checked) : true,
    orangeCategoryHighlights: Boolean(orangeCategoryHighlights)
  });
}

let lastRenderedEnsemblesKey = '';

function renderEnsembles(options = {}) {
  const renderStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const { scrollStripToSelection = false, force = false } = options;
  const renderKey = computeEnsemblesRenderKey();
  if (!force && renderKey === lastRenderedEnsemblesKey && categoryStripEl && categoryStripEl.childElementCount > 0) {
    if (scrollStripToSelection && ensembleConfigs.length > 0) {
      scrollCategoryStripToSelected();
    }
    return;
  }
  const scrollY = getDocumentScrollY();

  const classifierNamesById = new Map();
  const classifierLabelsById = new Map();
  availableClassifiers.forEach((m) => {
    classifierNamesById.set(m.id, m.name || m.id);
    if (typeof m.label === 'string' && m.label.trim()) {
      classifierLabelsById.set(m.id, m.label.trim());
    }
  });

  let ensemblesDirty = false;
  ensembleConfigs.forEach((ensemble, index) => {
    if (!ensemble.id) {
      ensemble.id = generateEnsembleId(ensemble.modality || 'image');
      ensemblesDirty = true;
    }
    const selected = Array.isArray(ensemble.classifiers) ? ensemble.classifiers : [];
    const curName = typeof ensemble.name === 'string' ? ensemble.name.trim() : '';
    if (selected.length === 1) {
      const cid = selected[0];
      const suggestedLabel = classifierLabelsById.get(cid);
      const rawModelName = classifierNamesById.get(cid);
      const isLegacyModelName = !curName
        || curName === cid
        || (rawModelName && curName === rawModelName)
        || /^(fvf[\s_-]+)?(heimdall|m[ií]mir|huginn|bragi)\b/i.test(curName)
        || /^category\s+\d+$/i.test(curName);
      if (isLegacyModelName) {
        const nextLabel = suggestedLabel || (/^res_net50_spider$/i.test(cid) ? 'Spider' : ((ensemble.modality || 'image') === 'text' ? 'AI text' : 'AI generated'));
        if (curName !== nextLabel) {
          ensemble.name = nextLabel;
          ensemblesDirty = true;
        }
      }
    } else if (!curName) {
      ensemble.name = getDefaultEnsembleName(index);
      ensemblesDirty = true;
    }
  });

  if (ensemblesDirty) {
    scheduleSaveEnsembles();
  }

  normalizeSelectedIndex();

  const hasCategories = ensembleConfigs.length > 0;
  const isWizardMode = categoryPanelState.mode !== CATEGORY_PANEL_MODE.DETAIL;

  if (categoryStripWrapEl) {
    categoryStripWrapEl.hidden = false;
  }
  if (categoryPanelEl) {
    categoryPanelEl.hidden = !hasCategories && !isWizardMode;
  }

  renderCategoryStrip(classifierNamesById);

  if (hasCategories || isWizardMode) {
    renderCategoryPanel(selectedCategoryIndex, classifierNamesById);

    if (scrollStripToSelection && hasCategories) {
      scrollCategoryStripToSelected();
    }
  } else if (categoryPanelEl) {
    categoryPanelEl.innerHTML = '';
  }

  if (scrollY > 0) {
    restoreDocumentScrollY(scrollY);
  }
  lastRenderedEnsemblesKey = computeEnsemblesRenderKey();
  perfMark('render_ensembles', { ms: Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - renderStart) });
  if (!document.documentElement.classList.contains('is-popup')) {
    requestAnimationFrame(stabilizePopupWidth);
  }
}

function resolveSuggestedThreshold(model) {
  const raw = model && (
    typeof model.suggested_threshold === 'number'
      ? model.suggested_threshold
      : (typeof model.default_threshold === 'number' ? model.default_threshold : null)
  );
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw <= 1) {
    return Math.round(raw * 100) / 100;
  }
  return 0.75;
}

const VARIED_CATEGORY_PALETTE = [
  '#FF2E54',
  '#38BDF8',
  '#A855F7',
  '#10B981',
  '#F59E0B',
  '#EC4899',
  '#6366F1',
  '#14B8A6'
];

function pickVariedCategoryColor(modality = 'image') {
  const used = new Set(
    (ensembleConfigs || []).map((ens) => String(getEnsembleAccentColor(ens) || '').toUpperCase())
  );
  const available = VARIED_CATEGORY_PALETTE.find((hex) => !used.has(hex.toUpperCase()));
  if (available) return available;
  const fallbackIdx = ((ensembleConfigs || []).length) % VARIED_CATEGORY_PALETTE.length;
  return VARIED_CATEGORY_PALETTE[fallbackIdx] || (modality === 'text' ? '#38BDF8' : '#FF2E54');
}

function createNewEnsemble(modality = 'image') {
  const id = generateEnsembleId(modality);
  const accentColor = pickVariedCategoryColor(modality);
  if (modality === 'image') {
    return {
      id,
      modality,
      enabled: true,
      threshold: 0.75,
      priority: 5,
      classifiers: [],
      weights: null,
      styles: {
        image: {
          applyBlur: true,
          blurAmount: 3,
          applyBorder: false,
          borderMultiplier: 1,
          borderColor: accentColor,
          applyBadge: true,
          blurMode: 'hover',
          borderMode: 'off',
          badgeMode: 'always'
        }
      }
    };
  }

  if (modality === 'video') {
    return {
      id,
      modality,
      enabled: true,
      threshold: 0.75,
      priority: 5,
      classifiers: [],
      weights: null,
      styles: {
        video: {
          applyBlur: true,
          blurAmount: 3,
          applyBorder: false,
          borderMultiplier: 1,
          borderColor: accentColor,
          applyBadge: true,
          blurMode: 'hover',
          borderMode: 'off',
          badgeMode: 'always'
        }
      }
    };
  }

  if (modality === 'audio') {
    return {
      id,
      modality,
      enabled: true,
      threshold: 0.75,
      priority: 5,
      classifiers: [],
      weights: null,
      styles: {
        audio: {
          applyBadge: true,
          badgeMode: 'always',
          badgeColor: accentColor
        }
      }
    };
  }

  return {
    id,
    modality,
    enabled: true,
    threshold: 0.75,
    priority: 5,
    classifiers: [],
    weights: null,
    styles: {
      text: {
        applyBlur: true,
        blurAmount: 2,
        applyStrikethrough: true,
        strikethroughColor: accentColor,
        applyUnderline: false,
        underlineColor: accentColor,
        applyHighlight: false,
        highlightColor: '#C9B6FF',
        blurMode: 'hover',
        strikethroughMode: 'hover',
        underlineMode: 'off',
        highlightMode: 'off'
      }
    }
  };
}

const UI_SNAPSHOT_CACHE_KEY = 'fvf_options_snapshot_v1';
let lastWrittenSnapshotStr = null;
let snapshotWriteTimer = null;
let snapshotIdleHandle = null;
let pendingSnapshotPayload = null;

function readUiSnapshotCache() {
  try {
    const raw = window.localStorage && window.localStorage.getItem(UI_SNAPSHOT_CACHE_KEY);
    if (!raw) return null;
    lastWrittenSnapshotStr = raw;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_) {
    return null;
  }
}

function flushUiSnapshotCache() {
  if (snapshotIdleHandle !== null && typeof cancelIdleCallback === 'function') {
    cancelIdleCallback(snapshotIdleHandle);
    snapshotIdleHandle = null;
  }
  if (snapshotWriteTimer !== null) {
    clearTimeout(snapshotWriteTimer);
    snapshotWriteTimer = null;
  }
  if (pendingSnapshotPayload == null) return;
  const payload = pendingSnapshotPayload;
  pendingSnapshotPayload = null;
  try {
    if (window.localStorage) {
      window.localStorage.setItem(UI_SNAPSHOT_CACHE_KEY, payload);
    }
  } catch (_) {}
}

function writeUiSnapshotCache() {
  try {
    if (!window.localStorage) return;
    const snapshot = {
      enabled: Boolean(enabledInput?.checked),
      altTextOnly: Boolean(altTextOnlyInput?.checked),
      ignoreSmallImages: Boolean(ignoreSmallImagesInput?.checked),
      investigator: Boolean(investigatorInput?.checked),
      minImageDimension: (() => {
        const parsed = parseInt(minImageDimensionInput?.value ?? '80', 10);
        return Number.isFinite(parsed) ? Math.max(0, Math.min(500, parsed)) : 80;
      })(),
      pauseOnBattery: Boolean(pauseOnBatteryInput?.checked),
      pauseBelowThreshold: (parseInt(batteryThresholdSelect?.value || '0', 10) || 0) > 0,
      batteryThreshold: String(batteryThresholdSelect?.value || '0'),
      pauseOnVramPressure: Boolean(pauseOnVramPressureInput?.checked),
      classificationDelay: parseInt(classificationDelayInput?.value || '100', 10) || 100,
      imageCaptureQuality: parseFloat(imageCaptureQualityInput?.value || '1') || 1,
      verboseLogs: Boolean(verboseLogsInput?.checked),
      lazyLoad: Boolean(lazyLoadInput?.checked),
      disableUpdateNotifications: Boolean(disableUpdateNotifications),
      cornerDockedBadge: cornerDockedBadgeInput ? Boolean(cornerDockedBadgeInput.checked) : true,
      enableManualBlurContextMenu: Boolean(enableManualBlurContextMenuInput?.checked),
      orangeCategoryHighlights: Boolean(orangeCategoryHighlightsInput?.checked),
      disableOptionParticles: Boolean(disableOptionParticlesInput?.checked),
      minTextLength: (() => {
        const parsed = parseInt(minTextLengthInput?.value ?? '250', 10);
        return Number.isFinite(parsed) ? Math.max(0, Math.min(500, parsed)) : 250;
      })(),
      ensembleConfigsV2: ensembleConfigs,
      classifierTimings,
      availableClassifiers: compactClassifiersForUi(availableClassifiers),
      availableImageLibraries: compactImageLibrariesForUi(availableImageLibraries),
      latestUpdateStatus
    };
    const serialized = JSON.stringify(snapshot);
    if (serialized === lastWrittenSnapshotStr) {
      return;
    }
    lastWrittenSnapshotStr = serialized;
    pendingSnapshotPayload = serialized;
    if (snapshotIdleHandle !== null && typeof cancelIdleCallback === 'function') {
      cancelIdleCallback(snapshotIdleHandle);
      snapshotIdleHandle = null;
    }
    if (snapshotWriteTimer !== null) {
      clearTimeout(snapshotWriteTimer);
      snapshotWriteTimer = null;
    }
    if (typeof requestIdleCallback === 'function') {
      snapshotIdleHandle = requestIdleCallback(() => {
        snapshotIdleHandle = null;
        flushUiSnapshotCache();
      }, { timeout: 1000 });
    } else {
      snapshotWriteTimer = setTimeout(() => {
        snapshotWriteTimer = null;
        flushUiSnapshotCache();
      }, 400);
    }
  } catch (_) {}
}

function applySettingsToUI(res, { render = true } = {}) {
  if (!res || typeof res !== 'object') return false;

  if (typeof res.enabled === 'boolean') enabledInput.checked = res.enabled;
  if (typeof res.altTextOnly === 'boolean') {
    altTextOnlyInput.checked = res.altTextOnly;
  } else if (!settingsLoaded) {
    altTextOnlyInput.checked = true;
  }
  if (ignoreSmallImagesInput) {
    if (typeof res.ignoreSmallImages === 'boolean') {
      ignoreSmallImagesInput.checked = res.ignoreSmallImages;
    } else if (!settingsLoaded) {
      ignoreSmallImagesInput.checked = true;
    }
  }
  if (investigatorInput) {
    if (typeof res.investigator === 'boolean') {
      investigatorInput.checked = res.investigator;
    } else if (!settingsLoaded) {
      investigatorInput.checked = true;
    }
  }
  if (minImageDimensionInput) {
    if (typeof res.minImageDimension === 'number' && Number.isFinite(res.minImageDimension)) {
      minImageDimensionInput.value = Math.max(0, Math.min(500, res.minImageDimension));
    }
    if (ignoreSmallImagesInput) {
      minImageDimensionInput.disabled = !ignoreSmallImagesInput.checked;
    }
  }
  if (pauseOnBatteryInput && typeof res.pauseOnBattery === 'boolean') {
    pauseOnBatteryInput.checked = res.pauseOnBattery;
  }
  if (batteryThresholdSelect) {
    if (res.pauseBelowThreshold === false) {
      batteryThresholdSelect.value = '0';
    } else if (typeof res.batteryThreshold === 'number' || typeof res.batteryThreshold === 'string') {
      batteryThresholdSelect.value = String(res.batteryThreshold);
    }
    syncBatteryThresholdAppearance();
  }
  if (pauseOnVramPressureInput && typeof res.pauseOnVramPressure === 'boolean') {
    pauseOnVramPressureInput.checked = res.pauseOnVramPressure;
  }
  if (typeof res.classificationDelay === 'number') {
    classificationDelayInput.value = res.classificationDelay;
  }
  if (typeof res.imageCaptureQuality === 'number') {
    imageCaptureQualityInput.value = res.imageCaptureQuality;
  } else if (imageCaptureQualityInput && !settingsLoaded) {
    imageCaptureQualityInput.value = '1';
  }
  if (typeof res.verboseLogs === 'boolean') verboseLogsInput.checked = res.verboseLogs;
  if (typeof res.lazyLoad === 'boolean') lazyLoadInput.checked = res.lazyLoad;
  if (typeof res.disableUpdateNotifications === 'boolean') {
    disableUpdateNotifications = res.disableUpdateNotifications;
  }
  if (disableUpdateNotificationsInput) {
    disableUpdateNotificationsInput.checked = disableUpdateNotifications;
  }
  if (cornerDockedBadgeInput) {
    if (typeof res.cornerDockedBadge === 'boolean') {
      cornerDockedBadgeInput.checked = res.cornerDockedBadge;
    } else if (!settingsLoaded) {
      cornerDockedBadgeInput.checked = true;
    }
  }
  if (enableManualBlurContextMenuInput) {
    enableManualBlurContextMenuInput.checked = Boolean(res.enableManualBlurContextMenu);
  }
  if (typeof res.orangeCategoryHighlights === 'boolean') {
    orangeCategoryHighlights = res.orangeCategoryHighlights;
  }
  if (orangeCategoryHighlightsInput) {
    orangeCategoryHighlightsInput.checked = Boolean(orangeCategoryHighlights);
  }
  if (typeof res.disableOptionParticles === 'boolean') {
    disableOptionParticles = res.disableOptionParticles;
  }
  if (disableOptionParticlesInput) {
    disableOptionParticlesInput.checked = Boolean(disableOptionParticles);
  }
  if (typeof res.minTextLength === 'number' && Number.isFinite(res.minTextLength)) {
    minTextLengthInput.value = Math.max(0, Math.min(500, res.minTextLength));
  }

  if (Array.isArray(res.availableClassifiers) && res.availableClassifiers.length) {
    availableClassifiers = res.availableClassifiers;
  }
  if (Array.isArray(res.availableImageLibraries)) {
    availableImageLibraries = res.availableImageLibraries;
  }
  if (res.classifierTimings && typeof res.classifierTimings === 'object') {
    classifierTimings = res.classifierTimings;
  }
  if (res.latestUpdateStatus && !disableUpdateNotifications) {
    latestUpdateStatus = res.latestUpdateStatus;
    renderUpdateBanner(latestUpdateStatus);
  } else if (disableUpdateNotifications) {
    renderUpdateBanner(null);
  }

  let ensemblesChanged = false;
  if (Array.isArray(res.ensembleConfigsV2)) {
    const prevStr = JSON.stringify(ensembleConfigs);
    const nextStr = JSON.stringify(res.ensembleConfigsV2);
    if (prevStr !== nextStr) {
      ensembleConfigs = res.ensembleConfigsV2;
      ensemblesChanged = true;
    }
  }

  updateDisplays();
  if (render) {
    renderEnsembles();
  }
  return ensemblesChanged;
}

let hasHydratedFromSnapshot = false;
let bootFreshHost = false;
let bootFreshModels = false;
let bootFreshLibs = false;
let bootFreshBellows = false;
let preloadedCommunityReporting = null;
let initialSnapshot = null;

function applyModelsPayloadData(resp) {
  if (!resp || resp.ok !== true) return false;
  const models = Array.isArray(resp.models) ? resp.models : [];
  const rawClassifiers = resp.raw && Array.isArray(resp.raw.classifiers) ? resp.raw.classifiers : [];
  const nextClassifiers = rawClassifiers.length
    ? rawClassifiers
    : models.map((id) => ({ id, name: id, label: 'AI generated', modalities: [] }));
  const hostTimings = (resp.classifierTimings && typeof resp.classifierTimings === 'object')
    ? resp.classifierTimings
    : (resp.raw && resp.raw.classifierTimings && typeof resp.raw.classifierTimings === 'object' ? resp.raw.classifierTimings : null);
  if (hostTimings) {
    classifierTimings = hostTimings;
  }
  availableClassifiers = nextClassifiers;
  modelsCheckCompleted = true;
  setModelStatus(models.length ? `${models.length} model(s) loaded` : 'No models found');
  if (!disableUpdateNotifications && resp.updates) {
    latestUpdateStatus = resp.updates;
    renderUpdateBanner(latestUpdateStatus);
  } else if (disableUpdateNotifications) {
    renderUpdateBanner(null);
  }
  return true;
}

function applyBellowsStatusData(res) {
  const bellowsEl = document.getElementById('bellows-active-banner');
  const reopenBtn = document.getElementById('bellows-reopen-btn');
  if (!bellowsEl || !reopenBtn) return;
  const st = res && res.status;
  if (st && (res.active || st.state === 'running' || st.state === 'exporting' || st.state === 'initializing' || st.state === 'downloading_backbone')) {
    const pct = Math.round(Number(st.progress_pct || 0));
    reopenBtn.textContent = `🔥 FvF Bellows Training: ${st.model_name || 'Custom'} (${pct}%) — Click to Reopen`;
    reopenBtn.onclick = () => ext.runtime.sendMessage({ type: 'OPEN_BELLOWS', resume: true, jobId: st.job_id }).catch(() => {});
    bellowsEl.hidden = false;
  } else {
    bellowsEl.hidden = true;
  }
}

function applyBootstrapState(boot, { render = true } = {}) {
  if (!boot || !boot.ok) return false;

  if (typeof boot.hostConnected === 'boolean') {
    isHostConnected = boot.hostConnected;
  }
  if (boot.hostFresh) {
    bootFreshHost = true;
  }

  const badgeEl = document.getElementById('host-status-badge');
  const detailEl = document.getElementById('host-detail-text');
  const hostVersionEl = document.getElementById('advanced-host-version');
  if (badgeEl && boot.hostConnected) {
    badgeEl.className = 'host-status-badge connected';
    badgeEl.textContent = '● Connected';
    if (detailEl) detailEl.textContent = 'Local hardware-accelerated AI host is active';
  }
  if (hostVersionEl && boot.hostConnected) {
    hostVersionEl.textContent = boot.hostVersion ? `v${boot.hostVersion}` : 'Connected';
  }

  const act = boot.activity;
  if (act && act.ok) {
    isClassifying = Boolean(act.isLoading);
    classifyCount = Math.max(0, Number(act.activeCount) || 0);
    if (typeof act.isPaused === 'boolean') {
      isPowerPaused = act.isPaused;
    }
    if (act.power) {
      currentPowerStatus = act.power;
    }
    lastRunStateSig = JSON.stringify([
      isClassifying,
      classifyCount,
      isPowerPaused,
      act.power ? [act.power.is_plugged_in, act.power.battery_percent, act.power.charging] : null,
      Boolean(boot.settings ? boot.settings.enabled !== false : enabledInput?.checked)
    ]);
  }

  if (boot.settings && typeof boot.settings === 'object') {
    preloadedCommunityReporting = {
      communityReportingEnabled: boot.settings.communityReportingEnabled,
      communityHfToken: boot.settings.communityHfToken,
      communityHfUsername: boot.settings.communityHfUsername
    };
    applySettingsToUI(boot.settings, { render: false });
    if (boot.settingsLoaded) {
      settingsLoaded = true;
      if (!Array.isArray(boot.settings.ensembleConfigsV2)) {
        ensembleConfigs = ENS.buildDefaultEnsembles();
      }
    }
  }

  if (boot.modelsPayload && applyModelsPayloadData(boot.modelsPayload)) {
    bootFreshModels = true;
  }
  if (boot.librariesPayload && boot.librariesPayload.ok && Array.isArray(boot.librariesPayload.libraries)) {
    availableImageLibraries = boot.librariesPayload.libraries;
    bootFreshLibs = true;
  }
  if (boot.bellowsPayload) {
    applyBellowsStatusData(boot.bellowsPayload);
    bootFreshBellows = true;
  }

  if (currentPowerStatus) {
    updatePowerUI(currentPowerStatus);
  } else {
    updateHeaderStatus();
  }

  if (render && (boot.settingsLoaded || ensembleConfigs.length > 0)) {
    renderEnsembles();
  }
  return Boolean(boot.settingsLoaded);
}

const warmBootstrap = globalThis.__fvfWarmBootstrap;
if (warmBootstrap && warmBootstrap.settingsLoaded) {
  applyBootstrapState(warmBootstrap, { render: true });
  hasHydratedFromSnapshot = true;
  perfMark('warm_bootstrap_hydrated');
} else {
  initialSnapshot = readUiSnapshotCache();
  if (initialSnapshot) {
    applySettingsToUI(initialSnapshot, { render: true });
    hasHydratedFromSnapshot = true;
    perfMark('snapshot_hydrated');
  }
}

async function load() {
  perfMark('load_start');
  try {
    if (warmBootstrap && warmBootstrap.settingsLoaded) {
      writeUiSnapshotCache();
      perfMark('load_done');
      return;
    }

    const prevKey = lastRenderedEnsemblesKey;
    const earlyBoot = globalThis.__fvfEarlyBootstrapPromise
      ? await globalThis.__fvfEarlyBootstrapPromise.catch(() => null)
      : null;

    if (earlyBoot && earlyBoot.settingsLoaded) {
      applyBootstrapState(earlyBoot, { render: false });
      settingsLoaded = true;
      if (computeEnsemblesRenderKey() !== prevKey || !hasHydratedFromSnapshot) {
        renderEnsembles();
      }
      writeUiSnapshotCache();
      perfMark('load_done');
      return;
    }

    const syncArea = ext.storage && ext.storage.sync;
    const localArea = ext.storage && ext.storage.local;
    const keys = [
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
    const safeGet = async (area) => {
      if (!area || typeof area.get !== 'function') return {};
      try {
        const val = await area.get(keys);
        return val && typeof val === 'object' ? val : {};
      } catch {
        return {};
      }
    };
    const [syncRes, localRes] = globalThis.__fvfEarlyStoragePromise
      ? await globalThis.__fvfEarlyStoragePromise
      : await Promise.all([safeGet(syncArea), safeGet(localArea)]);
    let res = { ...syncRes, ...localRes };

    if (!preloadedCommunityReporting && localRes && typeof localRes === 'object') {
      preloadedCommunityReporting = {
        communityReportingEnabled: localRes.communityReportingEnabled,
        communityHfToken: localRes.communityHfToken,
        communityHfUsername: localRes.communityHfUsername
      };
    }

    if (!Array.isArray(res.ensembleConfigsV2) || !res.ensembleConfigsV2.length) {
      if (Array.isArray(localRes.ensembleConfigsV2) && localRes.ensembleConfigsV2.length) {
        res.ensembleConfigsV2 = localRes.ensembleConfigsV2;
      } else if (Array.isArray(syncRes.ensembleConfigsV2) && syncRes.ensembleConfigsV2.length) {
        res.ensembleConfigsV2 = syncRes.ensembleConfigsV2;
      }
    }

    applySettingsToUI(res || {}, { render: false });
    settingsLoaded = true;

    if (!res || !Array.isArray(res.ensembleConfigsV2) || res.ensembleConfigsV2.length === 0) {
      if (initialSnapshot && Array.isArray(initialSnapshot.ensembleConfigsV2) && initialSnapshot.ensembleConfigsV2.length) {
        ensembleConfigs = initialSnapshot.ensembleConfigsV2;
        await saveEnsembles();
      } else if (!res || !Array.isArray(res.ensembleConfigsV2)) {
        ensembleConfigs = ENS.buildDefaultEnsembles();
      }
    }

    if (!hasHydratedFromSnapshot || computeEnsemblesRenderKey() !== prevKey) {
      renderEnsembles();
    }
    writeUiSnapshotCache();
    perfMark('load_done');
  } catch {
    // Ignore load errors for missing storage values.
  }
}

async function saveSetting(key, value) {
  await writeStoragePayload({ [key]: value });
}

const pendingSettingSaves = new Map();

function scheduleSaveSetting(key, value) {
  pendingSettingSaves.set(key, value);
  if (scheduleSaveSetting.timer) clearTimeout(scheduleSaveSetting.timer);
  scheduleSaveSetting.timer = setTimeout(async () => {
    scheduleSaveSetting.timer = null;
    const entries = Array.from(pendingSettingSaves.entries());
    pendingSettingSaves.clear();
    if (entries.length) {
      await writeStoragePayload(Object.fromEntries(entries));
    }
  }, 100);
}

function flushSaveSetting() {
  if (!scheduleSaveSetting.timer && pendingSettingSaves.size === 0) return Promise.resolve();
  if (scheduleSaveSetting.timer) {
    clearTimeout(scheduleSaveSetting.timer);
    scheduleSaveSetting.timer = null;
  }
  const entries = Array.from(pendingSettingSaves.entries());
  pendingSettingSaves.clear();
  if (!entries.length) return Promise.resolve();
  return writeStoragePayload(Object.fromEntries(entries));
}

document.addEventListener('pointerup', () => {
  flushSaveSetting();
}, true);

classificationDelayInput.addEventListener('input', () => {
  updateDisplays();
  const value = Math.max(0, Math.min(500, parseInt(classificationDelayInput.value, 10) || 100));
  updateSliderBackground(classificationDelayInput);
  scheduleSaveSetting('classificationDelay', value);
});

imageCaptureQualityInput.addEventListener('input', () => {
  updateDisplays();
  const value = Math.max(0.2, Math.min(1, parseFloat(imageCaptureQualityInput.value) || 1));
  updateSliderBackground(imageCaptureQualityInput);
  scheduleSaveSetting('imageCaptureQuality', value);
});

enabledInput.addEventListener('change', async () => {
  await saveSetting('enabled', enabledInput.checked);
  writeUiSnapshotCache();
  updateHeaderStatus();
  if (!enabledInput.checked) {
    try {
      await ext.runtime.sendMessage({ type: 'CANCEL_ALL', unloadModels: true });
      const tabs = await ext.tabs.query({});
      await Promise.all(
        (tabs || []).map((tab) =>
          ext.tabs.sendMessage(tab.id, { type: 'CANCEL_ALL_CLASSIFICATIONS' }).catch(() => {})
        )
      );
    } catch (_) {}
    setRunState(false, 0);
  }
});

altTextOnlyInput.addEventListener('change', async () => {
  await saveSetting('altTextOnly', altTextOnlyInput.checked);
});

if (ignoreSmallImagesInput) {
  ignoreSmallImagesInput.addEventListener('change', async () => {
    if (minImageDimensionInput) {
      minImageDimensionInput.disabled = !ignoreSmallImagesInput.checked;
    }
    await saveSetting('ignoreSmallImages', ignoreSmallImagesInput.checked);
  });
}

if (investigatorInput) {
  investigatorInput.addEventListener('change', async () => {
    await saveSetting('investigator', investigatorInput.checked);
  });
}

if (minImageDimensionInput) {
  minImageDimensionInput.addEventListener('input', updateDisplays);
  minImageDimensionInput.addEventListener('change', async () => {
    const parsed = parseInt(minImageDimensionInput.value, 10);
    const value = Number.isFinite(parsed) ? Math.max(0, Math.min(500, parsed)) : 80;
    minImageDimensionInput.value = value;
    updateDisplays();
    await saveSetting('minImageDimension', value);
  });
}

if (pauseOnBatteryInput) {
  pauseOnBatteryInput.addEventListener('change', async () => {
    await saveSetting('pauseOnBattery', pauseOnBatteryInput.checked);
    await refreshPowerStatus();
  });
}

if (batteryThresholdSelect) {
  syncBatteryThresholdAppearance();
  batteryThresholdSelect.addEventListener('change', async () => {
    const val = parseInt(batteryThresholdSelect.value || '0', 10) || 0;
    syncBatteryThresholdAppearance();
    await saveSetting('batteryThreshold', val);
    await saveSetting('pauseBelowThreshold', val > 0);
    await refreshPowerStatus();
  });
}

if (pauseOnVramPressureInput) {
  pauseOnVramPressureInput.addEventListener('change', async () => {
    await saveSetting('pauseOnVramPressure', pauseOnVramPressureInput.checked);
    await refreshPowerStatus();
  });
}

verboseLogsInput.addEventListener('change', async () => {
  await saveSetting('verboseLogs', verboseLogsInput.checked);
});

lazyLoadInput.addEventListener('change', async () => {
  await saveSetting('lazyLoad', lazyLoadInput.checked);
});

if (disableUpdateNotificationsInput) {
  disableUpdateNotificationsInput.addEventListener('change', async () => {
    disableUpdateNotifications = disableUpdateNotificationsInput.checked;
    await saveSetting('disableUpdateNotifications', disableUpdateNotifications);
    if (disableUpdateNotifications) {
      latestUpdateStatus = null;
      renderUpdateBanner(null);
    } else {
      fetchModels({ forceUpdateCheck: false }).catch(() => {});
    }
  });
}

if (cornerDockedBadgeInput) {
  cornerDockedBadgeInput.addEventListener('change', async () => {
    await saveSetting('cornerDockedBadge', cornerDockedBadgeInput.checked);
    writeUiSnapshotCache();
    renderEnsembles();
  });
}

if (enableManualBlurContextMenuInput) {
  enableManualBlurContextMenuInput.addEventListener('change', async () => {
    await saveSetting('enableManualBlurContextMenu', enableManualBlurContextMenuInput.checked);
    writeUiSnapshotCache();
  });
}

if (orangeCategoryHighlightsInput) {
  orangeCategoryHighlightsInput.addEventListener('change', async () => {
    orangeCategoryHighlights = Boolean(orangeCategoryHighlightsInput.checked);
    await saveSetting('orangeCategoryHighlights', orangeCategoryHighlights);
    writeUiSnapshotCache();
    renderEnsembles();
  });
}

if (disableOptionParticlesInput) {
  disableOptionParticlesInput.addEventListener('change', async () => {
    disableOptionParticles = Boolean(disableOptionParticlesInput.checked);
    await saveSetting('disableOptionParticles', disableOptionParticles);
    writeUiSnapshotCache();
  });
}

if (minTextLengthInput) {
  minTextLengthInput.addEventListener('input', updateDisplays);
  minTextLengthInput.addEventListener('change', async () => {
    const parsed = parseInt(minTextLengthInput.value, 10);
    const value = Number.isFinite(parsed) ? Math.max(0, Math.min(500, parsed)) : 250;
    minTextLengthInput.value = value;
    updateDisplays();
    await saveSetting('minTextLength', value);
  });
}

initCollapsibleAnimations();
initInteractionParticles();
load().then(() => {
  if (!document.documentElement.classList.contains('is-popup')) {
    requestAnimationFrame(stabilizePopupWidth);
  }
  if (!bootFreshModels) {
    startupTimers.push(setTimeout(() => {
      fetchModels().catch(() => {});
    }, 80));
  }
  if (!bootFreshLibs) {
    startupTimers.push(setTimeout(() => {
      fetchImageLibraries().catch(() => {});
    }, 160));
  }
  const preloadLoadingIcon = () => {
    try {
      if (ext?.runtime?.getURL) {
        const img = new Image();
        img.src = ext.runtime.getURL('icons/icon-loading-256.png');
      }
    } catch (_) {}
  };
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(preloadLoadingIcon, { timeout: 600 });
  } else {
    startupTimers.push(setTimeout(preloadLoadingIcon, 400));
  }
});
if (!(warmBootstrap && warmBootstrap.settingsLoaded)) {
  refreshRunState();
}
runStateTimer = setInterval(refreshRunState, 1200);

if (ext && ext.storage && ext.storage.onChanged) {
  ext.storage.onChanged.addListener((changes) => {
    if (Object.prototype.hasOwnProperty.call(changes, 'classifierTimings')) {
      classifierTimings = changes.classifierTimings.newValue || {};
      updateClassifierRateLabels();
    }
    if (Object.prototype.hasOwnProperty.call(changes, 'ensembleConfigsV2')) {
      const nextEnsembles = changes.ensembleConfigsV2.newValue;
      if (Array.isArray(nextEnsembles)) {
        const prevStr = JSON.stringify(ensembleConfigs);
        const nextStr = JSON.stringify(nextEnsembles);
        if (prevStr !== nextStr) {
          ensembleConfigs = nextEnsembles;
          normalizeSelectedIndex();
          renderEnsembles();
          writeUiSnapshotCache();
        }
      }
    }
  });
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    refreshRunState();
  }
});

window.addEventListener('beforeunload', () => {
  stopStartupHitchWatcher();
  flushUiSnapshotCache();
  if (runStateTimer) {
    clearInterval(runStateTimer);
    runStateTimer = null;
  }
  if (bellowsBannerTimer) {
    clearInterval(bellowsBannerTimer);
    bellowsBannerTimer = null;
  }
  while (startupTimers.length) {
    clearTimeout(startupTimers.pop());
  }
});

if (addEnsembleBtn) {
  addEnsembleBtn.addEventListener('click', () => {
    slideCategoryPanel('forward', () => {
      categoryPanelState = {
        mode: CATEGORY_PANEL_MODE.PICK_MODALITY,
        context: 'create',
        draftModality: null,
        targetEnsembleIndex: null,
        previousIndex: selectedCategoryIndex
      };
      if (categoryPanelEl) {
        categoryPanelEl.hidden = false;
      }
      renderEnsembles();
      if (categoryStripEl) {
        categoryStripEl.scrollLeft = categoryStripEl.scrollWidth;
      }
    });
    if (categoryPanelEl) {
      categoryPanelEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  });
}

const reclassifyBtn = document.getElementById('reclassify-all');
if (reclassifyBtn) {
  reclassifyBtn.addEventListener('click', async () => {
    try {
      reclassifyBtn.disabled = true;
      reclassifyBtn.textContent = 'Reclassifying…';

      const tabs = await ext.tabs.query({});
      await Promise.all(
        tabs.map((tab) =>
          ext.tabs.sendMessage(tab.id, { type: 'RECLASSIFY_ALL' }).catch(() => {})
        )
      );

      reclassifyBtn.textContent = 'Reclassified!';
      setTimeout(() => {
        reclassifyBtn.disabled = false;
        reclassifyBtn.textContent = 'Reclassify all pages';
      }, 2000);
    } catch (err) {
      console.error('Reclassify error:', err);
      reclassifyBtn.disabled = false;
      reclassifyBtn.textContent = 'Reclassify all pages';
    }
  });
}

const cancelAllBtn = document.getElementById('cancel-all');
if (cancelAllBtn) {
  cancelAllBtn.addEventListener('click', async () => {
    try {
      cancelAllBtn.disabled = true;
      cancelAllBtn.textContent = 'Cancelling…';

      await ext.runtime.sendMessage({ type: 'CANCEL_ALL' });

      const tabs = await ext.tabs.query({});
      await Promise.all(
        tabs.map((tab) =>
          ext.tabs.sendMessage(tab.id, { type: 'CANCEL_ALL_CLASSIFICATIONS' }).catch(() => {})
        )
      );

      cancelAllBtn.textContent = 'Cancelled!';
      setTimeout(() => {
        cancelAllBtn.disabled = false;
        cancelAllBtn.textContent = 'Cancel all classifications';
      }, 2000);
    } catch (err) {
      console.error('Cancel error:', err);
      cancelAllBtn.disabled = false;
      cancelAllBtn.textContent = 'Cancel all classifications';
    }
  });
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function setModelStatus(text, type = 'info') {
  if (!modelStatusEl) return;
  modelStatusEl.textContent = text;
  modelStatusEl.hidden = !text;
  modelStatusEl.style.color = type === 'error' ? '#c04a4a' : '';
}

let updateStatusHideTimer = null;

function renderUpdateBanner(updates) {
  if (!updateBannerWrapEl || !hostUpdateBannerBtn || !classifierUpdateBannerBtn) return;

  const hasTransientStatus = Boolean(updateBannerStatusEl && !updateBannerStatusEl.hidden);

  if (disableUpdateNotifications || !updates || !updates.anyUpdateAvailable) {
    hostUpdateBannerBtn.hidden = true;
    classifierUpdateBannerBtn.hidden = true;
    if (!hasTransientStatus) {
      updateBannerWrapEl.hidden = true;
    }
    return;
  }

  let anyBtnVisible = false;
  const hostInfo = updates.host || {};
  if (hostInfo.updateAvailable) {
    const relTag = hostInfo.releaseTag || '';
    const diffCount = Number(hostInfo.diffCount) || 0;
    hostUpdateBannerBtn.textContent = relTag
      ? `↑ Update Native Host (${relTag})`
      : '↑ Update Native Host';
    const diffSummary = diffCount > 0 ? `${diffCount} file(s) differ from GitHub release` : '';
    hostUpdateBannerBtn.title = [diffSummary, hostInfo.releaseNotes].filter(Boolean).join(' — ') || 'Update local Native Host components now';
    hostUpdateBannerBtn.disabled = false;
    hostUpdateBannerBtn.hidden = false;
    anyBtnVisible = true;
  } else {
    hostUpdateBannerBtn.hidden = true;
  }

  const clfInfo = updates.classifiers || {};
  const outdated = Array.isArray(clfInfo.outdated) ? clfInfo.outdated : [];
  if (clfInfo.updateAvailable && outdated.length > 0) {
    if (outdated.length === 1) {
      const item = outdated[0];
      const prefix = item.reason === 'newer_generation' ? '↑ Newer Classifier' : '↑ Update Classifier';
      classifierUpdateBannerBtn.textContent = `${prefix}: ${item.latestName || item.latestId}`;
    } else {
      classifierUpdateBannerBtn.textContent = `↑ ${outdated.length} Classifier Updates Available`;
    }
    classifierUpdateBannerBtn.title = outdated
      .map((item) => (
        item.reason === 'release_updated'
          ? `${item.installedName || item.installedId}: updated release weights available`
          : `${item.installedName || item.installedId} → ${item.latestName || item.latestId}`
      ))
      .join('\n');
    classifierUpdateBannerBtn.hidden = false;
    anyBtnVisible = true;
  } else {
    classifierUpdateBannerBtn.hidden = true;
  }

  updateBannerWrapEl.hidden = !(anyBtnVisible || hasTransientStatus);
}

async function fetchModels({ forceUpdateCheck = false } = {}) {
  setModelStatus('Loading models…');
  try {
    const resp = await ext.runtime.sendMessage({
      type: 'LIST_MODELS',
      checkUpdates: !disableUpdateNotifications,
      forceUpdateCheck
    });
    if (!resp || resp.ok !== true) throw new Error(resp?.error || 'Failed to list models');
    const models = Array.isArray(resp.models) ? resp.models : [];
    const rawClassifiers = resp.raw && Array.isArray(resp.raw.classifiers) ? resp.raw.classifiers : [];
    const nextClassifiers = rawClassifiers.length
      ? rawClassifiers
      : models.map((id) => ({ id, name: id, label: 'AI generated', modalities: [] }));
    const hostTimings = (resp.classifierTimings && typeof resp.classifierTimings === 'object')
      ? resp.classifierTimings
      : (resp.raw && resp.raw.classifierTimings && typeof resp.raw.classifierTimings === 'object' ? resp.raw.classifierTimings : null);
    if (hostTimings) {
      classifierTimings = hostTimings;
    }
    const classifiersChanged = JSON.stringify(availableClassifiers) !== JSON.stringify(nextClassifiers);
    availableClassifiers = nextClassifiers;
    modelsCheckCompleted = true;
    updateCalloutVisibility();
    if (classifiersChanged || (categoryPanelEl && !categoryPanelEl.hidden && categoryPanelEl.childElementCount === 0)) {
      renderEnsembles();
    } else if (hostTimings) {
      updateClassifierRateLabels();
    }
    setModelStatus(models.length ? `${models.length} model(s) loaded` : 'No models found');

    if (!disableUpdateNotifications && resp.updates) {
      latestUpdateStatus = resp.updates;
      renderUpdateBanner(latestUpdateStatus);
    } else if (disableUpdateNotifications) {
      renderUpdateBanner(null);
    }
    writeUiSnapshotCache();
    perfMark('models_done');
  } catch (err) {
    console.warn('LIST_MODELS failed', err);
    updateCalloutVisibility();
    if (!availableClassifiers.length) {
      renderEnsembles();
    }
    setModelStatus(err.message || 'Failed to list models', 'error');
  }
}

const openOnboardingBtn = document.getElementById('open-onboarding');
if (openOnboardingBtn) {
  openOnboardingBtn.addEventListener('click', () => {
    ext.runtime.sendMessage({ type: 'OPEN_ONBOARDING' }).catch(() => {
      if (ext.tabs && ext.tabs.create) {
        ext.tabs.create({ url: ext.runtime.getURL('docs/index.html?screen=1') });
      }
    });
  });
}

async function fetchImageLibraries() {
  try {
    const resp = await ext.runtime.sendMessage({ type: 'LIST_IMAGE_LIBRARIES' });
    if (resp && resp.ok && Array.isArray(resp.libraries)) {
      const changed = JSON.stringify(availableImageLibraries) !== JSON.stringify(resp.libraries);
      if (changed) {
        availableImageLibraries = resp.libraries;
        writeUiSnapshotCache();
        if (categoryPanelEl && !categoryPanelEl.hidden) {
          if (typeof refreshActiveReplaceLibrarySelector === 'function') {
            refreshActiveReplaceLibrarySelector();
          } else {
            renderEnsembles();
          }
        }
      }
    }
    perfMark('libs_done');
  } catch (_) {}
}

window.addEventListener('focus', () => {
  const now = performance.now();
  if (now - pageOpenedAt < 2500 || now - lastFocusRefreshAt < 2500) {
    return;
  }
  lastFocusRefreshAt = now;
  if (settingsLoaded) {
    fetchModels().catch(() => {});
    fetchImageLibraries().catch(() => {});
    refreshBellowsBanner().catch(() => {});
  }
});

const bellowsBannerEl = document.getElementById('bellows-active-banner');
const bellowsReopenBtn = document.getElementById('bellows-reopen-btn');

async function refreshBellowsBanner() {
  if (!bellowsBannerEl || !bellowsReopenBtn) return;
  try {
    const res = await ext.runtime.sendMessage({ type: 'BELLOWS_GET_STATUS' });
    const st = res && res.status;
    if (st && (res.active || st.state === 'running' || st.state === 'exporting' || st.state === 'initializing' || st.state === 'downloading_backbone')) {
      const pct = Math.round(Number(st.progress_pct || 0));
      bellowsReopenBtn.textContent = `🔥 FvF Bellows Training: ${st.model_name || 'Custom'} (${pct}%) — Click to Reopen`;
      bellowsReopenBtn.onclick = () => ext.runtime.sendMessage({ type: 'OPEN_BELLOWS', resume: true, jobId: st.job_id }).catch(() => {});
      bellowsBannerEl.hidden = false;
      return;
    }
    bellowsBannerEl.hidden = true;
  } catch (_) {
    bellowsBannerEl.hidden = true;
  } finally {
    perfMark('bellows_done');
  }
}

bellowsBannerTimer = setInterval(() => {
  refreshBellowsBanner().catch(() => {});
}, 6000);
if (!bootFreshBellows) {
  startupTimers.push(setTimeout(() => {
    refreshBellowsBanner().catch(() => {});
  }, 300));
}

// Initialize accent sliders on load
[classificationDelayInput, imageCaptureQualityInput].forEach((el) => {
  if (el) updateSliderBackground(el);
});


// ============================================================================
// FLOATING EMBERS ENGINE (BACKGROUND EFFECT)
// ============================================================================

function initFloatingEmbers() {
  if (prefersReducedMotion) return;
  const canvas = document.getElementById('ember-webgl-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const isPopup = (window.innerWidth || 0) < 680 || document.documentElement.classList.contains('is-popup');
  let width = (canvas.width = Math.max(window.innerWidth || 0, document.documentElement.clientWidth || 0, isPopup ? 420 : 680));
  let height = (canvas.height = Math.max(window.innerHeight || 0, document.documentElement.clientHeight || 0, 580));

  const SPRITE_COUNT = 16;
  const SPRITE_SIZE = 32;
  const SPRITE_HALF = SPRITE_SIZE / 2;
  const sprites = [];
  for (let i = 0; i < SPRITE_COUNT; i += 1) {
    const hue = 14 + (i / (SPRITE_COUNT - 1)) * 32;
    const sc = document.createElement('canvas');
    sc.width = SPRITE_SIZE;
    sc.height = SPRITE_SIZE;
    const sctx = sc.getContext('2d');
    if (sctx) {
      const grad = sctx.createRadialGradient(SPRITE_HALF, SPRITE_HALF, 0, SPRITE_HALF, SPRITE_HALF, SPRITE_HALF);
      grad.addColorStop(0, `hsla(${hue}, 100%, 72%, 1)`);
      grad.addColorStop(0.45, `hsla(${hue - 6}, 100%, 54%, 0.45)`);
      grad.addColorStop(1, 'hsla(10, 100%, 40%, 0)');
      sctx.fillStyle = grad;
      sctx.fillRect(0, 0, SPRITE_SIZE, SPRITE_SIZE);
    }
    sprites.push(sc);
  }

  const embers = Array.from({ length: 48 }, () => {
    const spriteIdx = Math.floor(Math.random() * SPRITE_COUNT);
    const r = 1.2 + Math.random() * 2.5;
    return {
      x: Math.random() * width,
      y: Math.random() * height,
      vx: 0.2 + Math.random() * 0.6,
      vy: -0.3 - Math.random() * 0.6,
      r,
      drawR: r * 4.2,
      alpha: 0.18 + Math.random() * 0.55,
      sprite: sprites[spriteIdx]
    };
  });

  function drawCurrentFrame() {
    ctx.clearRect(0, 0, width, height);
    for (let i = 0; i < embers.length; i += 1) {
      const p = embers[i];
      const d = p.drawR;
      ctx.globalAlpha = p.alpha;
      ctx.drawImage(p.sprite, p.x - d, p.y - d, d * 2, d * 2);
    }
    ctx.globalAlpha = 1;
  }

  window.addEventListener('resize', () => {
    const newWidth = Math.max(window.innerWidth || 0, document.documentElement.clientWidth || 0, 1);
    const newHeight = Math.max(window.innerHeight || 0, document.documentElement.clientHeight || 0, 1);
    if (newWidth === width && newHeight === height) return;
    width = canvas.width = newWidth;
    height = canvas.height = newHeight;
    drawCurrentFrame();
  });

  let rafId = null;
  let lastFrameAt = 0;
  function renderEmbers(now) {
    rafId = null;
    if (document.visibilityState === 'hidden') return;
    const elapsed = lastFrameAt ? (now - lastFrameAt) : 16.67;
    lastFrameAt = now;
    const dtScale = Math.min(3, Math.max(0.1, elapsed / 16.67));
    ctx.clearRect(0, 0, width, height);
    for (let i = 0; i < embers.length; i += 1) {
      const p = embers[i];
      p.x += p.vx * dtScale;
      p.y += p.vy * dtScale;
      if (p.x > width + 20) p.x = -10;
      if (p.y < -20) p.y = height + 10;

      const d = p.drawR;
      ctx.globalAlpha = p.alpha;
      ctx.drawImage(p.sprite, p.x - d, p.y - d, d * 2, d * 2);
    }
    ctx.globalAlpha = 1;
    rafId = requestAnimationFrame(renderEmbers);
  }

  function ensureEmbersRunning() {
    if (document.visibilityState !== 'hidden' && rafId === null) {
      lastFrameAt = 0;
      rafId = requestAnimationFrame(renderEmbers);
    }
  }

  document.addEventListener('visibilitychange', ensureEmbersRunning);
  window.addEventListener('focus', ensureEmbersRunning);
  window.addEventListener('pageshow', ensureEmbersRunning);

  drawCurrentFrame();
  rafId = requestAnimationFrame(renderEmbers);
}

// ============================================================================
// NAVIGATION BUTTONS & NATIVE HOST UPDATE SYSTEM
// ============================================================================

function initNavButtonsAndHostUpdater() {
  // 1. Navigation Buttons
  const fullPageBtn = document.getElementById('open-fullpage-btn');
  if (fullPageBtn) {
    fullPageBtn.addEventListener('click', () => {
      ext.runtime.sendMessage({ type: 'OPEN_OPTIONS_FULLPAGE' }).catch(() => {
        if (ext.tabs && ext.tabs.create) {
          ext.tabs.create({ url: ext.runtime.getURL('options/options.html?fullpage=1') });
        }
      });
    });
  }

  const modelsBtn = document.getElementById('open-models-btn');
  if (modelsBtn) {
    modelsBtn.addEventListener('click', () => {
      ext.runtime.sendMessage({ type: 'OPEN_MODELS_HUB' }).catch(() => {
        if (ext.tabs && ext.tabs.create) {
          ext.tabs.create({ url: ext.runtime.getURL('docs/index.html?screen=2&manage=1') });
        }
      });
    });
  }

  const guideBtn = document.getElementById('open-guide-btn');
  if (guideBtn) {
    guideBtn.addEventListener('click', () => {
      ext.runtime.sendMessage({ type: 'OPEN_GUIDE_PAGE' }).catch(() => {
        if (ext.tabs && ext.tabs.create) {
          ext.tabs.create({ url: ext.runtime.getURL('docs/index.html?screen=3') });
        }
      });
    });
  }

  // 2. Native Host Status & Updates
  const badgeEl = document.getElementById('host-status-badge');
  const detailEl = document.getElementById('host-detail-text');
  const checkUpdateBtn = document.getElementById('check-host-update-btn');
  const updateStatusEl = document.getElementById('host-update-status');
  const extVersionEl = document.getElementById('advanced-ext-version');
  const hostVersionEl = document.getElementById('advanced-host-version');

  if (extVersionEl) {
    try {
      const mf = ext && ext.runtime && typeof ext.runtime.getManifest === 'function' ? ext.runtime.getManifest() : null;
      extVersionEl.textContent = mf && mf.version ? `v${mf.version}` : 'Unknown';
    } catch (_) {
      extVersionEl.textContent = 'Unknown';
    }
  }

  async function refreshHostStatus({ force = false } = {}) {
    let hostVer = '';
    try {
      const resp = await ext.runtime.sendMessage({ type: 'CHECK_NATIVE_HOST', force: Boolean(force) });
      isHostConnected = Boolean(resp && resp.connected);
      hostVer = resp && resp.hostResponse && resp.hostResponse.version ? String(resp.hostResponse.version) : '';
      if (badgeEl) {
        if (isHostConnected) {
          badgeEl.className = 'host-status-badge connected';
          badgeEl.textContent = '● Connected';
          if (detailEl) detailEl.textContent = 'Local hardware-accelerated AI host is active';
        } else {
          badgeEl.className = 'host-status-badge disconnected';
          badgeEl.textContent = '○ Not Connected';
          let isMac = /mac/i.test((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || navigator.userAgent || '');
          if (ext && ext.runtime && typeof ext.runtime.getPlatformInfo === 'function') {
            try {
              const pInfo = await ext.runtime.getPlatformInfo();
              if (pInfo && pInfo.os) {
                isMac = String(pInfo.os).toLowerCase() === 'mac';
              }
            } catch (_) {}
          }
          if (detailEl) detailEl.textContent = isMac ? 'Run install APPLE FireVsFire-NativeHost.command to connect' : 'Run install WINDOWS FireVsFire-NativeHost.bat to connect';
        }
      }
    } catch (_) {
      isHostConnected = false;
      if (badgeEl) {
        badgeEl.className = 'host-status-badge disconnected';
        badgeEl.textContent = '○ Disconnected';
      }
    }
    if (hostVersionEl) {
      hostVersionEl.textContent = isHostConnected ? (hostVer ? `v${hostVer}` : 'Connected') : 'Not connected';
    }
    updateHeaderStatus();
    if (force || (!currentPowerStatus && hasAnyPowerPolicyEnabled())) {
      await refreshPowerStatus();
    }
    perfMark('host_status_done');
  }

  const calloutSetupBtn = document.getElementById('callout-setup-host-btn');
  if (calloutSetupBtn) {
    calloutSetupBtn.addEventListener('click', () => {
      ext.runtime.sendMessage({ type: 'OPEN_ONBOARDING' }).catch(() => {
        if (ext.tabs && ext.tabs.create) {
          ext.tabs.create({ url: ext.runtime.getURL('docs/index.html?screen=1') });
        }
      });
    });
  }

  const calloutRecheckBtn = document.getElementById('callout-recheck-host-btn');
  if (calloutRecheckBtn) {
    calloutRecheckBtn.addEventListener('click', async () => {
      calloutRecheckBtn.disabled = true;
      calloutRecheckBtn.textContent = 'Checking…';
      try {
        await refreshHostStatus({ force: true });
        await fetchModels({ forceUpdateCheck: false });
      } finally {
        calloutRecheckBtn.disabled = false;
        calloutRecheckBtn.textContent = 'Check Connection';
      }
    });
  }

  const calloutInstallModelsBtn = document.getElementById('callout-install-models-btn');
  if (calloutInstallModelsBtn) {
    calloutInstallModelsBtn.addEventListener('click', () => {
      ext.runtime.sendMessage({ type: 'OPEN_MODELS_HUB' }).catch(() => {
        if (ext.tabs && ext.tabs.create) {
          ext.tabs.create({ url: ext.runtime.getURL('docs/index.html?screen=2&manage=1') });
        }
      });
    });
  }

  const calloutRecheckModelsBtn = document.getElementById('callout-recheck-models-btn');
  if (calloutRecheckModelsBtn) {
    calloutRecheckModelsBtn.addEventListener('click', async () => {
      calloutRecheckModelsBtn.disabled = true;
      calloutRecheckModelsBtn.textContent = 'Checking…';
      try {
        await fetchModels({ forceUpdateCheck: false });
      } finally {
        calloutRecheckModelsBtn.disabled = false;
        calloutRecheckModelsBtn.textContent = 'Refresh';
      }
    });
  }

  const reconnectBtn = document.getElementById('reconnect-host-btn');
  if (reconnectBtn) {
    reconnectBtn.addEventListener('click', async () => {
      reconnectBtn.disabled = true;
      if (badgeEl) {
        badgeEl.className = 'host-status-badge checking';
        badgeEl.textContent = 'Connecting…';
      }
      if (detailEl) detailEl.textContent = 'Testing native messaging connection…';
      await refreshHostStatus({ force: true });
      reconnectBtn.disabled = false;
    });
  }

  if (hostUpdateBannerBtn) {
    hostUpdateBannerBtn.addEventListener('click', async () => {
      hostUpdateBannerBtn.disabled = true;
      hostUpdateBannerBtn.textContent = 'Updating Native Host…';
      if (updateBannerStatusEl) {
        updateBannerStatusEl.hidden = true;
      }
      try {
        const applyResp = await ext.runtime.sendMessage({ type: 'APPLY_NATIVE_UPDATE' });
        if (applyResp && applyResp.ok && applyResp.result && applyResp.result.ok) {
          const relTag = applyResp.result.releaseTag || '';
          hostUpdateBannerBtn.hidden = true;
          if (updateBannerStatusEl) {
            updateBannerStatusEl.style.color = '#2ecc71';
            updateBannerStatusEl.textContent = applyResp.result.alreadyUpToDate
              ? `✓ Native Host already matches GitHub${relTag ? ` (${relTag})` : ''}`
              : `✓ Native Host updated${relTag ? ` (${relTag})` : ''}${applyResp.restarted ? ' — restarted' : ''}`;
            updateBannerStatusEl.hidden = false;
            updateBannerWrapEl.hidden = false;
          }
          await refreshHostStatus();
          await fetchModels({ forceUpdateCheck: true });
          if (updateStatusHideTimer) clearTimeout(updateStatusHideTimer);
          updateStatusHideTimer = setTimeout(() => {
            if (updateBannerStatusEl) updateBannerStatusEl.hidden = true;
            renderUpdateBanner(latestUpdateStatus);
          }, 3500);
        } else {
          const errText = applyResp?.result?.errors?.join('; ') || applyResp?.error || 'Update failed';
          if (updateBannerStatusEl) {
            updateBannerStatusEl.style.color = '#e74c3c';
            updateBannerStatusEl.textContent = `✕ Native Host update failed: ${errText}`;
            updateBannerStatusEl.hidden = false;
            updateBannerWrapEl.hidden = false;
          }
          hostUpdateBannerBtn.disabled = false;
          renderUpdateBanner(latestUpdateStatus);
        }
      } catch (err) {
        if (updateBannerStatusEl) {
          updateBannerStatusEl.style.color = '#e74c3c';
          updateBannerStatusEl.textContent = `✕ Error: ${err.message || String(err)}`;
          updateBannerStatusEl.hidden = false;
          updateBannerWrapEl.hidden = false;
        }
        hostUpdateBannerBtn.disabled = false;
        renderUpdateBanner(latestUpdateStatus);
      }
    });
  }

  if (classifierUpdateBannerBtn) {
    classifierUpdateBannerBtn.addEventListener('click', () => {
      ext.runtime.sendMessage({ type: 'OPEN_MODELS_HUB' }).catch(() => {
        if (ext.tabs && ext.tabs.create) {
          ext.tabs.create({ url: ext.runtime.getURL('docs/index.html?screen=2&manage=1') });
        }
      });
    });
  }

  if (checkUpdateBtn && updateStatusEl) {
    checkUpdateBtn.addEventListener('click', async () => {
      checkUpdateBtn.disabled = true;
      checkUpdateBtn.innerHTML = '<span>Checking for updates…</span>';
      updateStatusEl.style.display = 'block';
      updateStatusEl.innerHTML = '<span style="color: #f1c40f;">Connecting to GitHub / Native Host…</span>';

      try {
        const resp = await ext.runtime.sendMessage({ type: 'CHECK_NATIVE_UPDATE', force: true });
        checkUpdateBtn.disabled = false;
        checkUpdateBtn.textContent = 'Check for Updates';

        if (resp && resp.ok && resp.updateInfo) {
          const info = resp.updateInfo;
          const clfUpdates = info.classifierUpdates || info.updates?.classifiers || {};
          const outdated = Array.isArray(clfUpdates.outdated) ? clfUpdates.outdated : [];

          if (info.updates && !disableUpdateNotifications) {
            latestUpdateStatus = info.updates;
            renderUpdateBanner(latestUpdateStatus);
          }

          let html = '';
          const relTag = info.releaseTag || info.latestVersion || 'latest';
          const diffCount = Number(info.diffCount) || 0;
          if (info.updateAvailable) {
            const dlUrl = escapeHtml(info.downloadUrl || 'https://github.com/LuckyCowMoo/Fire-vs-Fire/releases/latest');
            const diffDetail = diffCount > 0 ? ` — ${diffCount} file(s) differ` : '';
            html += `
              <div style="color: #ff9d66; font-weight: 600; margin-bottom: 4px;">Host Update Available (${escapeHtml(relTag)}${diffDetail})</div>
              <div style="color: var(--text-muted); font-size: 11px; margin-bottom: 8px;">${escapeHtml(info.releaseNotes || 'Differs from current GitHub release.')}</div>
              <div style="display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: ${outdated.length ? '8px' : '0'};">
                ${resp.connected ? '<button type="button" id="apply-native-update-btn" class="btn btn-outline" style="font-size: 11px; padding: 4px 10px; border-color: #2ecc71; color: #2ecc71;">Update In-Place Now</button>' : ''}
                <a href="${dlUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-outline" style="font-size: 11px; padding: 4px 10px; text-decoration: none;">Download ZIP</a>
              </div>
            `;
          } else if (info.checked === false) {
            html += `<div style="color: #f1c40f; margin-bottom: ${outdated.length ? '6px' : '0'};">Could not verify GitHub release (network unavailable).</div>`;
          } else {
            html += `<div style="color: #2ecc71; margin-bottom: ${outdated.length ? '6px' : '0'};">Native Host matches GitHub release (${escapeHtml(relTag)}).</div>`;
          }

          if (outdated.length > 0) {
            const listItems = outdated
              .map((item) => (
                item.reason === 'release_updated'
                  ? `<li><strong>${escapeHtml(item.installedName || item.installedId)}</strong> — updated weights on GitHub release</li>`
                  : `<li>${escapeHtml(item.installedName || item.installedId)} → <strong>${escapeHtml(item.latestName || item.latestId)}</strong></li>`
              ))
              .join('');
            html += `
              <div style="color: #ffd099; font-weight: 600; margin-bottom: 4px;">Classifier Update${outdated.length > 1 ? 's' : ''} Available:</div>
              <ul style="margin: 0 0 8px 16px; padding: 0; font-size: 11px; color: var(--text-secondary);">${listItems}</ul>
              <button type="button" id="open-classifier-updates-btn" class="btn btn-outline" style="font-size: 11px; padding: 4px 10px; border-color: #ff9838; color: #ffd099;">Open FvF Classifiers</button>
            `;
          }

          updateStatusEl.innerHTML = html;

          const applyBtn = document.getElementById('apply-native-update-btn');
          if (applyBtn) {
            applyBtn.addEventListener('click', async () => {
              applyBtn.disabled = true;
              applyBtn.textContent = 'Updating components…';
              try {
                const applyResp = await ext.runtime.sendMessage({ type: 'APPLY_NATIVE_UPDATE' });
                if (applyResp && applyResp.ok && applyResp.result && applyResp.result.ok) {
                  updateStatusEl.innerHTML = `<span style="color: #2ecc71; font-weight: 600;">${escapeHtml(applyResp.result?.message || 'Updated successfully!')}</span>`;
                  await refreshHostStatus();
                  await fetchModels({ forceUpdateCheck: true });
                } else {
                  updateStatusEl.innerHTML = `<span style="color: #e74c3c;">Update failed: ${escapeHtml(applyResp?.error || 'Unknown error')}</span>`;
                }
              } catch (e) {
                updateStatusEl.innerHTML = `<span style="color: #e74c3c;">Error: ${escapeHtml(e.message)}</span>`;
              }
            });
          }

          const openClfBtn = document.getElementById('open-classifier-updates-btn');
          if (openClfBtn) {
            openClfBtn.addEventListener('click', () => {
              ext.runtime.sendMessage({ type: 'OPEN_MODELS_HUB' }).catch(() => {
                if (ext.tabs && ext.tabs.create) {
                  ext.tabs.create({ url: ext.runtime.getURL('docs/index.html?screen=2&manage=1') });
                }
              });
            });
          }
        } else {
          updateStatusEl.innerHTML = `<span style="color: #e74c3c;">Could not check updates: ${escapeHtml(resp?.error || 'Native Host not responding')}</span>`;
        }
      } catch (err) {
        checkUpdateBtn.disabled = false;
        checkUpdateBtn.textContent = 'Check for Updates';
        updateStatusEl.innerHTML = `<span style="color: #e74c3c;">Error: ${escapeHtml(err.message || String(err))}</span>`;
      }
    });
  }

  if (!bootFreshHost) {
    startupTimers.push(setTimeout(() => {
      refreshHostStatus();
    }, 40));
  }
}

function initCommunityReportingSettings() {
  const toggleEl = document.getElementById('communityReportingEnabled');
  const enterModeBtn = document.getElementById('enter-reporting-mode-btn');
  const enterModeStatusEl = document.getElementById('enter-reporting-mode-status');
  const configEl = document.getElementById('community-reporting-config');
  const instructionsEl = document.getElementById('community-hf-token-instructions');
  const tokenEl = document.getElementById('communityHfToken');
  const toggleTokenVisBtn = document.getElementById('toggle-community-hf-token-btn');
  const verifyBtn = document.getElementById('verify-community-hf-btn');
  const statusEl = document.getElementById('community-hf-status');
  if (enterModeBtn) {
    enterModeBtn.addEventListener('click', async () => {
      if (enterModeStatusEl) {
        enterModeStatusEl.hidden = true;
        enterModeStatusEl.textContent = '';
      }
      enterModeBtn.disabled = true;
      const prevText = enterModeBtn.textContent;
      enterModeBtn.textContent = 'Opening reporting mode…';
      try {
        const res = await ext.runtime.sendMessage({ type: 'ENTER_BATCH_REPORT_MODE' });
        if (!res || !res.ok) {
          if (enterModeStatusEl) {
            enterModeStatusEl.textContent = (res && res.error) ? res.error : 'Open a normal webpage tab first to enter reporting mode.';
            enterModeStatusEl.style.color = '#f87171';
            enterModeStatusEl.hidden = false;
          }
        } else if (window.innerWidth <= 650) {
          window.close();
        }
      } catch (err) {
        if (enterModeStatusEl) {
          enterModeStatusEl.textContent = err?.message || 'Could not enter reporting mode on the active tab.';
          enterModeStatusEl.style.color = '#f87171';
          enterModeStatusEl.hidden = false;
        }
      } finally {
        enterModeBtn.disabled = false;
        enterModeBtn.textContent = prevText;
      }
    });
  }
  if (!toggleEl || !configEl || !tokenEl || !verifyBtn || !statusEl) return;

  let verifySeq = 0;
  let autoVerifyTimer = null;
  let lastVerifiedToken = '';

  function setInstructionsVisible(visible) {
    if (instructionsEl) {
      instructionsEl.hidden = !visible;
    }
  }

  function renderStatus(username, errText = '', infoText = '') {
    const hasValidToken = Boolean(!errText && !infoText && username);
    if (enterModeBtn) {
      enterModeBtn.hidden = !hasValidToken;
    }
    if (errText) {
      statusEl.textContent = errText;
      statusEl.style.color = '#f87171';
      setInstructionsVisible(true);
    } else if (infoText) {
      statusEl.textContent = infoText;
      statusEl.style.color = '#fbbf24';
    } else if (username) {
      statusEl.textContent = `✓ Write permission verified — connected as @${username}`;
      statusEl.style.color = '#34d399';
      setInstructionsVisible(false);
    } else {
      statusEl.textContent = 'Not connected';
      statusEl.style.color = 'var(--text-muted)';
      setInstructionsVisible(true);
    }
  }

  async function runTokenVerification(tokenValue) {
    const seq = ++verifySeq;
    const token = String(tokenValue || '').trim();
    if (!token) {
      lastVerifiedToken = '';
      await ext.storage.local.remove(['communityHfToken', 'communityHfUsername']).catch(() => {});
      if (seq === verifySeq) {
        renderStatus('');
      }
      return;
    }
    if (!token.startsWith('hf_')) {
      lastVerifiedToken = '';
      await ext.storage.local.set({ communityHfToken: token }).catch(() => {});
      await ext.storage.local.remove(['communityHfUsername']).catch(() => {});
      if (seq === verifySeq) {
        renderStatus('', 'Token must start with hf_ (make sure you use a Write token)');
      }
      return;
    }
    if (token.length < 10) {
      lastVerifiedToken = '';
      if (seq === verifySeq) {
        renderStatus('', '', 'Finish pasting your Hugging Face token…');
      }
      return;
    }

    verifyBtn.disabled = true;
    verifyBtn.textContent = 'Checking…';
    if (seq === verifySeq) {
      renderStatus('', '', 'Checking Hugging Face token write permissions…');
    }

    try {
      const resp = await ext.runtime.sendMessage({
        type: 'VERIFY_COMMUNITY_HF_TOKEN',
        token
      });
      if (seq !== verifySeq) return;
      if (resp && resp.ok && resp.username) {
        lastVerifiedToken = token;
        renderStatus(resp.username);
      } else {
        lastVerifiedToken = '';
        renderStatus('', resp?.error || 'Invalid Hugging Face token or missing write permission');
      }
    } catch (err) {
      if (seq !== verifySeq) return;
      lastVerifiedToken = '';
      renderStatus('', err?.message || 'Verification failed');
    } finally {
      if (seq === verifySeq) {
        verifyBtn.disabled = false;
        verifyBtn.textContent = 'Check Token';
      }
    }
  }

  if (toggleTokenVisBtn) {
    toggleTokenVisBtn.addEventListener('click', () => {
      const revealing = tokenEl.type === 'password';
      tokenEl.type = revealing ? 'text' : 'password';
      toggleTokenVisBtn.textContent = revealing ? 'Hide' : 'Show';
      toggleTokenVisBtn.setAttribute('aria-label', revealing ? 'Hide token' : 'Show token');
      toggleTokenVisBtn.setAttribute('aria-pressed', revealing ? 'true' : 'false');
    });
  }

  const applyCommunityReportingState = (res) => {
    const enabled = Boolean(res?.communityReportingEnabled);
    toggleEl.checked = enabled;
    configEl.hidden = !enabled;
    const savedToken = typeof res?.communityHfToken === 'string' ? res.communityHfToken.trim() : '';
    const savedUser = typeof res?.communityHfUsername === 'string' ? res.communityHfUsername.trim() : '';
    if (savedToken) {
      tokenEl.value = savedToken;
    }
    if (savedToken && savedUser) {
      lastVerifiedToken = savedToken;
      renderStatus(savedUser);
    } else if (savedToken) {
      runTokenVerification(savedToken);
    } else {
      renderStatus('');
    }
  };

  if (preloadedCommunityReporting) {
    applyCommunityReportingState(preloadedCommunityReporting);
  } else {
    ext.storage.local
      .get(['communityReportingEnabled', 'communityHfToken', 'communityHfUsername'])
      .then(applyCommunityReportingState)
      .catch(() => {});
  }

  toggleEl.addEventListener('change', async () => {
    const enabled = Boolean(toggleEl.checked);
    configEl.hidden = !enabled;
    try {
      await ext.storage.local.set({ communityReportingEnabled: enabled });
    } catch (_) {}
  });

  tokenEl.addEventListener('input', () => {
    if (autoVerifyTimer) {
      clearTimeout(autoVerifyTimer);
      autoVerifyTimer = null;
    }
    const current = (tokenEl.value || '').trim();
    if (!current) {
      verifySeq += 1;
      lastVerifiedToken = '';
      ext.storage.local.remove(['communityHfToken', 'communityHfUsername']).catch(() => {});
      renderStatus('');
      return;
    }
    if (current !== lastVerifiedToken) {
      setInstructionsVisible(true);
      if (current.startsWith('hf_') && current.length >= 10) {
        renderStatus('', '', 'Checking Hugging Face token write permissions…');
      }
    }
    autoVerifyTimer = setTimeout(() => {
      autoVerifyTimer = null;
      runTokenVerification(tokenEl.value);
    }, 400);
  });

  verifyBtn.addEventListener('click', () => {
    if (autoVerifyTimer) {
      clearTimeout(autoVerifyTimer);
      autoVerifyTimer = null;
    }
    runTokenVerification(tokenEl.value);
  });
}

initFloatingEmbers();
initNavButtonsAndHostUpdater();
initCommunityReportingSettings();
})();
