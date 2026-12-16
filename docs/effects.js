(() => {
  'use strict';

  const PARTICLE_COLORS = ['#ff4400', '#ff6622', '#ff8833', '#ffaa44', '#ff0064', '#ff5722'];
  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let disableOptionParticles = false;

  try {
    const ext =
      (typeof chrome !== 'undefined' && chrome.storage)
        ? chrome
        : (typeof browser !== 'undefined' && browser.storage ? browser : null);
    if (ext && ext.storage) {
      const areas = [ext.storage.local, ext.storage.sync].filter(Boolean);
      areas.forEach((area) => {
        try {
          area.get(['disableOptionParticles'], (res) => {
            if (res && typeof res.disableOptionParticles === 'boolean') {
              disableOptionParticles = res.disableOptionParticles;
            }
          });
        } catch (_) {}
      });
      if (ext.storage.onChanged && typeof ext.storage.onChanged.addListener === 'function') {
        ext.storage.onChanged.addListener((changes) => {
          if (changes && changes.disableOptionParticles && typeof changes.disableOptionParticles.newValue === 'boolean') {
            disableOptionParticles = changes.disableOptionParticles.newValue;
          }
        });
      }
    }
  } catch (_) {}

  function shouldSkipParticles() {
    return prefersReducedMotion || disableOptionParticles;
  }

  function getLayers() {
    return {
      front: document.getElementById('particle-layer'),
      back: document.getElementById('particle-back-layer')
    };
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

  function pickParticleColor(options = {}) {
    const colors = Array.isArray(options.colors) && options.colors.length ? options.colors : PARTICLE_COLORS;
    return colors[Math.floor(Math.random() * colors.length)];
  }

  function getParticleColorsForElement(element) {
    if (!element) return PARTICLE_COLORS;
    const checkEl = (el) => {
      if (!el || !el.style || typeof el.style.getPropertyValue !== 'function') return '';
      return el.style.getPropertyValue('--tile-color').trim();
    };
    let color = checkEl(element);
    if (!color && element.closest) {
      const tile = element.closest('.model-tile');
      if (tile) color = checkEl(tile);
    }
    if (color) {
      return [color, color, '#ff6622', '#ffaa44'];
    }
    if (element.id === 'open-bellows-hub-btn' || (element.closest && element.closest('.bellows-banner'))) {
      return ['#10b981', '#34d399', '#6ee7b7', '#ff8833'];
    }
    return PARTICLE_COLORS;
  }

  // ---------------------------------------------------------------------------
  // Point Ember Overlay Canvas Engine (shared for cursor sparks & progress bars)
  // ---------------------------------------------------------------------------
  const pointEmberLayers = new WeakMap();

  function ensurePointEmberState(targetLayer) {
    if (!targetLayer) return null;
    let st = pointEmberLayers.get(targetLayer);
    if (!st) {
      st = { embers: [], canvas: null, ctx: null, running: false, width: 0, height: 0, dpr: 1 };
      pointEmberLayers.set(targetLayer, st);
    }
    const layerRect = typeof targetLayer.getBoundingClientRect === 'function'
      ? targetLayer.getBoundingClientRect()
      : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
    const width = Math.max(1, Math.ceil(layerRect.width || targetLayer.clientWidth || window.innerWidth || 800));
    const height = Math.max(1, Math.ceil(layerRect.height || targetLayer.clientHeight || window.innerHeight || 1200));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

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
    let lastAt = performance.now();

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
        const curl = isBallistic
          ? 0
          : (Math.sin(now * em.freq + em.seed) * 0.042 + Math.cos(now * em.freq * 0.57 + em.seed * 1.3) * 0.028) * dtNorm;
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
          grad.addColorStop(0, pointEmberColorRgba(em, Math.min(1, p + 0.35), 0));
          grad.addColorStop(1, pointEmberColorRgba(em, p * 0.6, alpha));
          st.ctx.strokeStyle = grad;
          st.ctx.lineWidth = Math.max(0.85, em.size * 0.65);
          st.ctx.lineCap = 'round';
          st.ctx.beginPath();
          st.ctx.moveTo(tailX, tailY);
          st.ctx.lineTo(em.x, em.y);
          st.ctx.stroke();

          st.ctx.fillStyle = pointEmberColorRgba(em, 0.1, alpha * 0.95);
          st.ctx.beginPath();
          st.ctx.arc(em.x, em.y, em.size * 0.55, 0, Math.PI * 2);
          st.ctx.fill();
        } else {
          const r = em.size * (1 - p * 0.32);
          const grad = st.ctx.createRadialGradient(em.x, em.y, 0, em.x, em.y, r * 2.1);
          grad.addColorStop(0, pointEmberColorRgba(em, p, fade * 0.95));
          grad.addColorStop(0.5, pointEmberColorRgba(em, p, fade * 0.42));
          grad.addColorStop(1, pointEmberColorRgba(em, p, 0));
          st.ctx.fillStyle = grad;
          st.ctx.beginPath();
          st.ctx.arc(em.x, em.y, r * 2.1, 0, Math.PI * 2);
          st.ctx.fill();
        }
      }

      st.ctx.restore();

      if (st.embers.length > 0) {
        requestAnimationFrame(tick);
      } else {
        st.ctx.clearRect(0, 0, st.width, st.height);
        st.running = false;
      }
    }

    requestAnimationFrame(tick);
  }

  function spawnParticles(clientX, clientY, options = {}) {
    const layers = getLayers();
    const targetLayer = options.layer || layers.front || layers.back;
    if (shouldSkipParticles() || !targetLayer) return;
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
      Array.isArray(options.colors) && options.colors !== PARTICLE_COLORS && options.colors.length > 0;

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

  // ---------------------------------------------------------------------------
  // Shadow, Candlelight & Heat-Mirage Shimmer Engine
  // ---------------------------------------------------------------------------
  const shieldTimers = new WeakMap();
  const shadowRestoreMap = new WeakMap();
  let heatFilterSeq = 0;

  function shieldComponentDuringBurst(element, durationMs) {
    if (!element || !element.classList) return;
    const shieldEl = element.closest ? (element.closest('.model-tile, .glass-card-3d, .byo-classifier-card') || element) : element;
    const prev = shieldTimers.get(shieldEl);
    if (prev) clearTimeout(prev);
    shieldEl.classList.add('fvf-particle-shield');
    const waitMs = Math.max(200, durationMs + 60);
    const tid = setTimeout(() => {
      shieldTimers.delete(shieldEl);
      shieldEl.classList.remove('fvf-particle-shield');
    }, waitMs);
    shieldTimers.set(shieldEl, tid);
  }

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
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const canvas = document.createElement('canvas');
    canvas.className = 'fvf-flame-canvas';
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    canvas.style.left = `${(rect.left - padX - originLeft).toFixed(1)}px`;
    canvas.style.top = `${(rect.top - padTop - originTop).toFixed(1)}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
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

  function sampleRoundedRectPerimeter(elRect, radius, stepCount = 40) {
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
        px = x + r + s;
        py = y;
        nx = 0;
        ny = -1;
      } else if ((s -= straightW) < cornerLen) {
        const a = -Math.PI / 2 + (s / (cornerLen || 1)) * (Math.PI / 2);
        px = x + w - r + Math.cos(a) * r;
        py = y + r + Math.sin(a) * r;
        nx = Math.cos(a);
        ny = Math.sin(a);
      } else if ((s -= cornerLen) < straightH) {
        px = x + w;
        py = y + r + s;
        nx = 1;
        ny = 0;
      } else if ((s -= straightH) < cornerLen) {
        const a = (s / (cornerLen || 1)) * (Math.PI / 2);
        px = x + w - r + Math.cos(a) * r;
        py = y + h - r + Math.sin(a) * r;
        nx = Math.cos(a);
        ny = Math.sin(a);
      } else if ((s -= cornerLen) < straightW) {
        px = x + w - r - s;
        py = y + h;
        nx = 0;
        ny = 1;
      } else if ((s -= straightW) < cornerLen) {
        const a = Math.PI / 2 + (s / (cornerLen || 1)) * (Math.PI / 2);
        px = x + r + Math.cos(a) * r;
        py = y + h - r + Math.sin(a) * r;
        nx = Math.cos(a);
        ny = Math.sin(a);
      } else if ((s -= cornerLen) < straightH) {
        px = x;
        py = y + h - r - s;
        nx = -1;
        ny = 0;
      } else {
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

  function runCandleShadowLight(element, targetLayer, opts = {}) {
    const durationMs = opts.durationMs || 820;
    const intensity = opts.intensity ?? 0.65;
    const maxRadius = opts.maxRadius || 195;
    const skipElementBoxShadow = Boolean(opts.skipElementBoxShadow);
    const rect = opts.rectOverride || element.getBoundingClientRect();
    if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) {
      return;
    }

    const lx = rect.left + rect.width / 2;
    const ly = rect.top + rect.height / 2;
    const root = document.querySelector('.site-shell') || document.body;
    const candidates = root
      ? Array.from(root.querySelectorAll('.model-tile, .image-library-row, .btn-fire, .btn-ember-outline, .btn-lib-uninstall, .modality-shelf-label, .quadrant-header, .byo-classifier-card summary'))
      : [];

    const neighbors = [];
    for (const el of candidates) {
      if (!el || el === element) continue;
      if (el.contains(element) || element.contains(el)) continue;
      const r = el.getBoundingClientRect();
      if (!Number.isFinite(r.width) || !Number.isFinite(r.height) || r.width <= 0 || r.height <= 0) continue;
      const dx = (r.left + r.width / 2) - lx;
      const dy = (r.top + r.height / 2) - ly;
      const dist = Math.hypot(dx, dy);
      if (dist < 4 || dist > maxRadius) continue;
      const att = Math.max(0, 1 - dist / maxRadius) ** 1.4;
      const useDropShadow = el.classList && (el.classList.contains('modality-shelf-label') || el.classList.contains('quadrant-header'));
      acquireShadowTarget(el);
      neighbors.push({ el, nx: dx / dist, ny: dy / dist, att, useDropShadow, rec: shadowRestoreMap.get(el) });
    }

    const layerRect = targetLayer.getBoundingClientRect();
    const originLeft = Number.isFinite(layerRect.left) ? layerRect.left : 0;
    const originTop = Number.isFinite(layerRect.top) ? layerRect.top : 0;

    const colors = opts.colors;
    const customRgb =
      (Array.isArray(colors) && colors !== PARTICLE_COLORS && colors[0])
        ? parseCssColorToRgb(colors[0])
        : null;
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
    const startAt = performance.now();
    const phase = Math.random() * Math.PI * 2;

    function tick(now) {
      const t = Math.min(1, Math.max(0, (now - startAt) / durationMs));
      const envelope = t < 0.16 ? (t / 0.16) : Math.max(0, 1 - (t - 0.16) / 0.84) ** 1.3;
      const flicker = 0.88 + 0.08 * Math.sin(now * 0.021 + phase) + 0.04 * Math.cos(now * 0.037 + phase * 1.4);
      const level = Math.min(1.0, Math.max(0, envelope * flicker * intensity));

      halo.style.opacity = `${Math.min(0.48 * intensity, level * 0.48).toFixed(3)}`;
      halo.style.transform = `scale(${(0.82 + 0.24 * level).toFixed(3)})`;

      if (!skipElementBoxShadow) {
        const elRec = shadowRestoreMap.get(element);
        const selfGlow = `0 0 ${(10 + 10 * level).toFixed(1)}px rgba(${lightRgb.r}, ${lightRgb.g}, ${lightRgb.b}, ${(0.44 * level).toFixed(3)})`;
        element.style.boxShadow = elRec && elRec.origBoxShadow ? `${elRec.origBoxShadow}, ${selfGlow}` : selfGlow;
      }

      for (let i = 0; i < neighbors.length; i += 1) {
        const nb = neighbors[i];
        const strength = level * nb.att;
        const sx = nb.nx * (5.5 + 4.5 * strength);
        const sy = nb.ny * (5.5 + 4.5 * strength) + 1.5;
        const blur = 6 + 6 * strength;
        const darkAlpha = Math.min(0.55, 0.42 * strength);
        const rimAlpha = Math.min(0.42, 0.34 * strength);
        const shadowPart = `${sx.toFixed(1)}px ${sy.toFixed(1)}px ${blur.toFixed(1)}px rgba(0, 0, 0, ${darkAlpha.toFixed(3)})`;

        if (nb.useDropShadow) {
          nb.rec.shadowFilter = `drop-shadow(${shadowPart})`;
          applyComposedFilter(nb.el);
        } else {
          const rx = -nb.nx * 2.2;
          const ry = -nb.ny * 2.2;
          const rimPart = `${rx.toFixed(1)}px ${ry.toFixed(1)}px 6px rgba(${lightRgb.r}, ${lightRgb.g}, ${lightRgb.b}, ${rimAlpha.toFixed(3)})`;
          nb.el.style.boxShadow = nb.rec.origBoxShadow
            ? `${nb.rec.origBoxShadow}, ${shadowPart}, ${rimPart}`
            : `${shadowPart}, ${rimPart}`;
        }
      }

      if (t < 1) {
        requestAnimationFrame(tick);
      } else {
        halo.remove();
        releaseShadowTarget(element);
        for (let i = 0; i < neighbors.length; i += 1) {
          const nb = neighbors[i];
          if (nb.useDropShadow) {
            nb.rec.shadowFilter = '';
            applyComposedFilter(nb.el);
          }
          releaseShadowTarget(nb.el);
        }
      }
    }

    requestAnimationFrame(tick);
  }

  function createHeatBandFilter(defsEl, targetRect, localX, boxW, bandHeight) {
    const svgNs = 'http://www.w3.org/2000/svg';
    heatFilterSeq += 1;
    const id = `fvf-heat-band-${heatFilterSeq}`;
    const padX = Math.max(30, boxW * 0.25);
    const padY = Math.max(40, bandHeight * 1.5);
    const rx = -padX;
    const ry = -padY;
    const rw = targetRect.width + padX * 2;
    const rh = targetRect.height + padY * 2;

    const filter = document.createElementNS(svgNs, 'filter');
    filter.setAttribute('id', id);
    filter.setAttribute('filterUnits', 'userSpaceOnUse');
    filter.setAttribute('primitiveUnits', 'userSpaceOnUse');
    filter.setAttribute('x', rx.toFixed(1));
    filter.setAttribute('y', ry.toFixed(1));
    filter.setAttribute('width', rw.toFixed(1));
    filter.setAttribute('height', rh.toFixed(1));
    filter.setAttribute('color-interpolation-filters', 'sRGB');

    const setRegion = (node) => {
      node.setAttribute('x', rx.toFixed(1));
      node.setAttribute('y', ry.toFixed(1));
      node.setAttribute('width', rw.toFixed(1));
      node.setAttribute('height', rh.toFixed(1));
    };

    const turb = document.createElementNS(svgNs, 'feTurbulence');
    setRegion(turb);
    turb.setAttribute('type', 'fractalNoise');
    turb.setAttribute('baseFrequency', '0.03 0.055');
    turb.setAttribute('numOctaves', '2');
    turb.setAttribute('seed', String(3 + (heatFilterSeq % 19)));
    turb.setAttribute('stitchTiles', 'stitch');
    turb.setAttribute('result', 'noise');

    const offset = document.createElementNS(svgNs, 'feOffset');
    setRegion(offset);
    offset.setAttribute('in', 'noise');
    offset.setAttribute('dx', '0');
    offset.setAttribute('dy', '0');
    offset.setAttribute('result', 'shiftedNoise');

    const neutral = document.createElementNS(svgNs, 'feFlood');
    setRegion(neutral);
    neutral.setAttribute('flood-color', '#808080');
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

    filter.appendChild(turb);
    filter.appendChild(offset);
    filter.appendChild(neutral);
    filter.appendChild(maskFlood);
    filter.appendChild(softMask);
    filter.appendChild(maskedNoise);
    filter.appendChild(finalMap);
    filter.appendChild(disp);
    defsEl.appendChild(filter);
    return { id, filter, turb, offset, disp, maskFlood };
  }

  const SHIMMER_TARGET_SELECTOR = [
    '.quadrant-header',
    '.modality-shelf-label',
    '.model-tile',
    '.image-library-row',
    '.btn-fire',
    '.btn-ember-outline',
    '.btn-lib-uninstall',
    '.byo-classifier-card summary',
    '.screen-header'
  ].join(', ');

  function runWarmHeatShimmer(element, opts = {}) {
    const defsEl = document.getElementById('fvf-heat-defs');
    if (!defsEl || !element) return;
    const rect = opts.rectOverride || element.getBoundingClientRect();
    if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) return;

    const durationMs = opts.durationMs || 980;
    const maxScale = opts.maxScale ?? 30.0;
    const riseDist = opts.riseDist ?? 78;
    const bandHeight = opts.bandHeight ?? 28;
    const boxW = opts.boxW ?? (rect.width + 24);
    const boxX = rect.left + rect.width / 2 - boxW / 2;

    const root = document.querySelector('.site-shell') || document.body;
    const candidates = root ? Array.from(root.querySelectorAll(SHIMMER_TARGET_SELECTOR)) : [];

    const minX = boxX;
    const maxX = boxX + boxW;
    const minY = rect.top - riseDist - bandHeight * 0.5;
    const maxY = rect.top + 6;

    const bands = [];
    for (const el of candidates) {
      if (!el || el === element) continue;
      if (el.contains(element) || element.contains(el)) continue;
      const r = el.getBoundingClientRect();
      if (!Number.isFinite(r.width) || !Number.isFinite(r.height) || r.width <= 0 || r.height <= 0) continue;
      if (r.right < minX || r.left > maxX) continue;
      if (r.bottom < minY || r.top > maxY) continue;
      const cy = r.top + r.height / 2;

      const rec = acquireShadowTarget(el);
      const localX = boxX - r.left;
      const svgNodes = createHeatBandFilter(defsEl, r, localX, boxW, bandHeight);
      rec.shimmerFilter = `url(#${svgNodes.id})`;
      applyComposedFilter(el);
      bands.push({ el, r, cy, rec, ...svgNodes });
    }

    if (bands.length === 0) return;

    const startAt = performance.now();
    const spread = Math.max(36, bandHeight * 1.45);

    function tick(now) {
      const t = Math.min(1, Math.max(0, (now - startAt) / durationMs));
      const fadeEnv = t < 0.14 ? (t / 0.14) : Math.max(0, 1 - (t - 0.14) / 0.86) ** 1.15;
      const waveY = rect.top - riseDist * t;
      const dyScroll = (-(((now - startAt) * 0.065) % 44)).toFixed(2);
      const fx = (0.03 + 0.004 * Math.sin(now * 0.009)).toFixed(4);
      const fy = (0.055 + 0.006 * Math.cos(now * 0.012)).toFixed(4);

      for (let i = 0; i < bands.length; i += 1) {
        const b = bands[i];
        const dist = (b.cy - waveY) / spread;
        const bandEnv = Math.exp(-(dist * dist));
        const scaleVal = maxScale * bandEnv * fadeEnv;
        const maskTop = (waveY - bandHeight / 2) - b.r.top;
        b.maskFlood.setAttribute('y', maskTop.toFixed(1));
        b.disp.setAttribute('scale', scaleVal.toFixed(2));
        b.offset.setAttribute('dy', dyScroll);
        b.turb.setAttribute('baseFrequency', `${fx} ${fy}`);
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
        rgb = parseCssColorToRgb(colors[Math.floor(Math.random() * colors.length)]);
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
      const srcPool = (Math.random() < 0.8 && pickPool.length > 0) ? pickPool : allPerim;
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

    shieldComponentDuringBurst(element, durationMs);
    let lastAt = performance.now();

    function emberColorRgba(em, p, alpha) {
      const a = alpha.toFixed(3);
      if (em.rgb) {
        const { r, g, b } = em.rgb;
        if (p < 0.25) return `rgba(${Math.min(255, Math.round(r * 0.65 + 90))}, ${Math.min(255, Math.round(g * 0.65 + 90))}, ${Math.min(255, Math.round(b * 0.65 + 90))}, ${a})`;
        if (p < 0.68) return `rgba(${r}, ${g}, ${b}, ${a})`;
        return `rgba(${Math.round(r * 0.7)}, ${Math.round(g * 0.7)}, ${Math.round(b * 0.7)}, ${a})`;
      }
      if (p < 0.3) return `rgba(255, 201, 107, ${a})`;
      if (p < 0.68) return `rgba(255, 139, 43, ${a})`;
      return `rgba(200, 60, 16, ${a})`;
    }

    function tick(now) {
      const dtSec = Math.min(0.05, Math.max(0.008, (now - lastAt) / 1000));
      const dtNorm = dtSec * 60;
      lastAt = now;

      ctx.clearRect(0, 0, width, height);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';

      let aliveCount = 0;
      for (let i = 0; i < embers.length; i += 1) {
        const em = embers[i];
        em.life += dtSec;
        const p = em.life / em.maxLife;
        if (p >= 1) continue;
        aliveCount += 1;

        if (em.kind === 'pop' && !em.splitDone && p >= em.splitAt) {
          em.splitDone = true;
          for (let k = -1; k <= 1; k += 2) {
            embers.push({
              kind: 'daughter',
              x: em.x,
              y: em.y,
              vx: em.vx * 0.7 + k * (0.45 + Math.random() * 0.35),
              vy: em.vy * 0.8 - 0.3,
              life: 0,
              maxLife: 0.36 + Math.random() * 0.18,
              rgb: em.rgb,
              size: em.size * 0.56,
              splitAt: 9,
              splitDone: true,
              seed: Math.random() * Math.PI * 2,
              freq: 0.012,
              drag: 0.952,
              buoyancy: -0.04
            });
          }
        }

        const isBallistic = em.kind === 'ballistic';
        const curl = isBallistic
          ? 0
          : (Math.sin(now * em.freq + em.seed) * 0.04 + Math.cos(now * em.freq * 0.57 + em.seed * 1.3) * 0.025) * dtNorm;
        em.vx = (em.vx + curl) * Math.pow(em.drag, dtNorm);
        em.vy = em.vy * Math.pow(em.drag, dtNorm) + em.buoyancy * dtNorm;
        em.x += em.vx * dtNorm;
        em.y += em.vy * dtNorm;

        const fade = p < 0.15 ? (p / 0.15) : Math.max(0, 1 - (p - 0.15) / 0.85);
        if (isBallistic) {
          const tailX = em.x - em.vx * 3.0;
          const tailY = em.y - em.vy * 3.0;
          const grad = ctx.createLinearGradient(tailX, tailY, em.x, em.y);
          const alpha = Math.max(0, 1 - p);
          grad.addColorStop(0, emberColorRgba(em, Math.min(1, p + 0.35), 0));
          grad.addColorStop(1, emberColorRgba(em, p * 0.6, alpha));
          ctx.strokeStyle = grad;
          ctx.lineWidth = Math.max(0.85, em.size * 0.65);
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(tailX, tailY);
          ctx.lineTo(em.x, em.y);
          ctx.stroke();
        } else {
          const r = em.size * (1 - p * 0.3);
          const grad = ctx.createRadialGradient(em.x, em.y, 0, em.x, em.y, r * 2.1);
          grad.addColorStop(0, emberColorRgba(em, p, fade * 0.95));
          grad.addColorStop(0.5, emberColorRgba(em, p, fade * 0.42));
          grad.addColorStop(1, emberColorRgba(em, p, 0));
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(em.x, em.y, r * 2.1, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      ctx.restore();

      if (aliveCount > 0) {
        requestAnimationFrame(tick);
      } else {
        canvas.remove();
      }
    }

    requestAnimationFrame(tick);
  }

  function resolveLayerForElement(element, layers) {
    const insideTiltCard = element && element.closest && (() => {
      const card = element.closest('.glass-card-3d');
      return Boolean(card && card !== element);
    })();
    return insideTiltCard ? (layers.front || layers.back) : (layers.back || layers.front);
  }

  function spawnParticlesBehindComponent(element, options = {}) {
    const layers = getLayers();
    const targetLayer = resolveLayerForElement(element, layers);
    if (shouldSkipParticles() || !targetLayer || !element || !element.getBoundingClientRect) return;

    const rect = element.getBoundingClientRect();
    if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) return;

    const colors = options.colors ?? getParticleColorsForElement(element);
    const areaScale = Math.sqrt(Math.max(1, rect.width * rect.height));
    const autoCount = Math.min(34, Math.max(9, Math.round((rect.width + rect.height) / 22 + areaScale / 8)));
    const isLarge = (options.intensity ?? 1) > 1.05 || (options.count ?? 0) >= 30 || rect.width >= 180;
    const strength = isLarge ? 1.25 : 1.0;

    runCandleShadowLight(element, targetLayer, {
      intensity: isLarge ? 0.85 : 0.65,
      maxRadius: isLarge ? 225 : 185,
      durationMs: 820,
      colors
    });
    runWarmHeatShimmer(element, {
      maxScale: isLarge ? 36.0 : 32.0,
      durationMs: 980,
      riseDist: isLarge ? 88 : 78,
      bandHeight: 28,
      boxW: Math.min(rect.width + 24, 220)
    });
    runWoodEmbers(element, targetLayer, {
      count: options.count ?? autoCount,
      strength,
      durationMs: 950,
      allowSoftPop: true,
      colors
    });
  }

  function spawnSmokeBehindComponent(element, options = {}) {
    const layers = getLayers();
    const targetLayer = resolveLayerForElement(element, layers);
    if (shouldSkipParticles() || !targetLayer || !element || !element.getBoundingClientRect) return;

    const rect = element.getBoundingClientRect();
    if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) return;

    const layerRect = targetLayer.getBoundingClientRect();
    const originLeft = Number.isFinite(layerRect.left) ? layerRect.left : 0;
    const originTop = Number.isFinite(layerRect.top) ? layerRect.top : 0;

    const isLarge = Boolean(options.isMaster || rect.width >= 180);
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const halfW = Math.max(1, rect.width / 2);
    const halfH = Math.max(1, rect.height / 2);
    let maxDurMs = 0;

    const ashCloudCount = isLarge ? 16 : 10;
    const hazeCloudCount = isLarge ? 8 : 5;
    const emberCount = isLarge ? 9 : 5;
    const totalCount = ashCloudCount + hazeCloudCount + emberCount;
    const sparkColors = options.colors ?? getParticleColorsForElement(element);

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

      const pushScale = isLarge ? (isHaze ? 0.9 : 1.15) : (isHaze ? 0.65 : 0.95);
      const speed = ((14 + Math.random() * 20) / 3) * pushScale * (0.45 + 0.55 * radialRatio);
      const pushX = nx * speed + (Math.random() - 0.5) * (isLarge ? 5 : 4);
      const pushY = ny * (speed * 0.36);

      const dur = isHaze ? (1.0 + Math.random() * 0.5) : (0.76 + Math.random() * 0.48);
      if (dur * 1000 > maxDurMs) maxDurMs = dur * 1000;

      const rise = isHaze ? (38 + Math.random() * 34) : (44 + Math.random() * 42);
      const drift = (Math.random() - 0.5) * (isLarge ? 40 : 32);

      const particle = document.createElement('span');

      if (isEmber) {
        particle.className = 'particle particle--smoke particle--smoke-ember';
        const w = (isLarge ? 2.8 : 2.4) + Math.random() * 2.4;
        particle.style.width = `${w.toFixed(1)}px`;
        particle.style.height = `${(w * 1.4).toFixed(1)}px`;
        const sparkColor = pickParticleColor({ colors: sparkColors });
        particle.style.background = sparkColor;
        particle.style.boxShadow = `0 0 6px ${sparkColor}`;
        particle.style.setProperty('--op0', '0.95');
        particle.style.setProperty('--op1', '0.72');
      } else if (isHaze) {
        particle.className = 'particle particle--smoke';
        const size = (isLarge ? 18 : 15) + Math.random() * 12;
        particle.style.width = `${size.toFixed(1)}px`;
        particle.style.height = `${(size * (0.9 + Math.random() * 0.22)).toFixed(1)}px`;
        const g = 60 + Math.floor(Math.random() * 65);
        particle.style.background = `radial-gradient(circle at 42% 40%, rgba(${g}, ${g}, ${g + 4}, 0.88) 0%, rgba(${Math.max(20, g - 30)}, ${Math.max(20, g - 30)}, ${Math.max(24, g - 26)}, 0.42) 55%, rgba(30, 30, 34, 0) 100%)`;
        particle.style.filter = 'blur(6.5px)';
        particle.style.setProperty('--s0', '0.7');
        particle.style.setProperty('--s1', isLarge ? '2.3' : '2.1');
        particle.style.setProperty('--op0', isLarge ? '0.38' : '0.32');
        particle.style.setProperty('--op1', isLarge ? '0.28' : '0.24');
        particle.style.setProperty('--rot', `${((Math.random() - 0.5) * 60).toFixed(1)}deg`);
      } else {
        particle.className = 'particle particle--smoke';
        const size = (isLarge ? 8 : 7) + Math.random() * 8;
        particle.style.width = `${size.toFixed(1)}px`;
        particle.style.height = `${(size * (0.9 + Math.random() * 0.25)).toFixed(1)}px`;
        const g = Math.random() < 0.45
          ? (48 + Math.floor(Math.random() * 44))
          : (92 + Math.floor(Math.random() * 56));
        particle.style.background = `radial-gradient(circle at 42% 40%, rgba(${g}, ${g}, ${g + 4}, 0.92) 0%, rgba(${Math.max(18, g - 34)}, ${Math.max(18, g - 34)}, ${Math.max(20, g - 30)}, 0.46) 55%, rgba(${Math.max(12, g - 55)}, ${Math.max(12, g - 55)}, ${Math.max(15, g - 50)}, 0) 100%)`;
        particle.style.filter = 'blur(3.2px)';
        particle.style.setProperty('--s0', '0.55');
        particle.style.setProperty('--s1', isLarge ? '2.15' : '1.95');
        particle.style.setProperty('--op0', isLarge ? '0.58' : '0.52');
        particle.style.setProperty('--op1', isLarge ? '0.44' : '0.38');
        particle.style.setProperty('--rot', `${((Math.random() - 0.5) * 75).toFixed(1)}deg`);
      }

      particle.style.left = `${px - originLeft}px`;
      particle.style.top = `${py - originTop}px`;
      particle.style.setProperty('--push-x', `${pushX.toFixed(1)}px`);
      particle.style.setProperty('--push-y', `${pushY.toFixed(1)}px`);
      particle.style.setProperty('--tx', `${drift.toFixed(1)}px`);
      particle.style.setProperty('--ty', `${(-rise).toFixed(1)}px`);
      particle.style.setProperty('--smoke-dur', `${dur.toFixed(3)}s`);
      particle.style.setProperty('--mom-dur', `${dur.toFixed(3)}s`);

      targetLayer.appendChild(particle);
      particle.addEventListener('animationend', (e) => {
        if (e.animationName !== 'particleMomentum') particle.remove();
      });
    }

    shieldComponentDuringBurst(element, maxDurMs);
  }

  // ---------------------------------------------------------------------------
  // Leading-Edge Download Progress Bar Sparks
  // ---------------------------------------------------------------------------
  let progressSparksRunning = false;
  let lastProgressSparkTickAt = 0;

  function emitLeadingEdgeSparksForBar(wrapEl, dtSec, st, layerRect) {
    const fill = wrapEl.querySelector('.model-progress-fill, .image-library-progress-fill');
    const bar = wrapEl.querySelector('.model-progress-bar, .image-library-progress-bar');
    if (!fill || !bar) return false;

    const barRect = bar.getBoundingClientRect();
    const fillRect = fill.getBoundingClientRect();
    if (
      !Number.isFinite(barRect.width) ||
      !Number.isFinite(fillRect.width) ||
      barRect.width <= 0 ||
      fillRect.height <= 0
    ) {
      return false;
    }

    const frac = Math.max(0, Math.min(1, fillRect.width / barRect.width));
    if (fillRect.width < 2 || frac <= 0.005 || frac >= 1) {
      // Keep watching while progress wrap is visible cleanly at 0% before first chunk arrives
      return !wrapEl.hidden;
    }

    const originLeft = Number.isFinite(layerRect.left) ? layerRect.left : 0;
    const originTop = Number.isFinite(layerRect.top) ? layerRect.top : 0;
    const tile = wrapEl.closest ? wrapEl.closest('.model-tile') : null;
    const tileColor = tile && tile.style ? tile.style.getPropertyValue('--tile-color').trim() : '';
    const palette = tileColor
      ? [tileColor, '#ffaa44', '#ff6622', '#fff0c2']
      : ['#ffaa44', '#ff7b29', '#ff4400', '#fff0c2'];

    // Progress-scaled strength (0.2 -> 1.5 as completion nears 100%)
    const progCurve = Math.pow(frac, 1.35);
    const ratePerSec = 10 + progCurve * 58;
    const expectedCount = ratePerSec * dtSec;
    let spawnCount = Math.floor(expectedCount);
    if (Math.random() < (expectedCount - spawnCount)) spawnCount += 1;

    const edgeX = fillRect.right - originLeft;
    const topY = fillRect.top - originTop;
    const barH = Math.max(4, fillRect.height);
    const sizeScale = 0.65 + progCurve * 1.05;
    const speedScale = 0.55 + progCurve * 1.15;
    const lifeScale = 0.55 + progCurve * 0.75;

    for (let i = 0; i < spawnCount; i += 1) {
      // Distributed evenly across the vertical height of the leading edge
      const yPos = topY + 1 + Math.random() * Math.max(1, barH - 2);
      const xPos = edgeX - Math.random() * 2.5;
      const isBallistic = Math.random() < (0.04 + progCurve * 0.24);
      const picked = palette[Math.floor(Math.random() * palette.length)];
      const rgb = picked === '#fff0c2' ? null : parseCssColorToRgb(picked);

      if (isBallistic) {
        st.embers.push({
          kind: 'ballistic',
          x: xPos,
          y: yPos,
          vx: (0.7 + Math.random() * 2.4) * speedScale,
          vy: (Math.random() - 0.58) * (1.8 + 1.8 * progCurve) - 0.5 * progCurve,
          life: 0,
          maxLife: (0.28 + Math.random() * 0.22) * lifeScale,
          rgb,
          size: (1.05 + Math.random() * 0.7) * sizeScale,
          seed: Math.random() * Math.PI * 2,
          freq: 0,
          drag: 0.975,
          buoyancy: 0.055 + progCurve * 0.04
        });
      } else {
        st.embers.push({
          kind: 'cinder',
          x: xPos,
          y: yPos,
          vx: (0.25 + Math.random() * 1.1) * speedScale,
          vy: -(0.18 + Math.random() * 0.65) * speedScale + (Math.random() - 0.5) * 0.35,
          life: 0,
          maxLife: (0.26 + Math.random() * 0.28) * lifeScale,
          rgb,
          size: (0.85 + Math.random() * 0.95) * sizeScale,
          seed: Math.random() * Math.PI * 2,
          freq: 0.01 + Math.random() * 0.008,
          drag: 0.952,
          buoyancy: -(0.035 + 0.045 * progCurve)
        });
      }
    }

    return true;
  }

  function stepProgressSparks(now) {
    if (shouldSkipParticles()) {
      progressSparksRunning = false;
      return;
    }

    const activeWraps = Array.from(
      document.querySelectorAll('.model-progress-wrap:not([hidden]), .image-library-progress:not([hidden])')
    );
    if (activeWraps.length === 0) {
      progressSparksRunning = false;
      return;
    }

    const dtSec = lastProgressSparkTickAt
      ? Math.min(0.05, Math.max(0.008, (now - lastProgressSparkTickAt) / 1000))
      : 0.016;
    lastProgressSparkTickAt = now;

    const layers = getLayers();
    const targetLayer = layers.front || layers.back;
    if (!targetLayer) {
      progressSparksRunning = false;
      return;
    }

    const ready = ensurePointEmberState(targetLayer);
    if (!ready) {
      progressSparksRunning = false;
      return;
    }

    const { st, layerRect } = ready;
    let anyActive = false;
    for (let i = 0; i < activeWraps.length; i += 1) {
      if (emitLeadingEdgeSparksForBar(activeWraps[i], dtSec, st, layerRect)) {
        anyActive = true;
      }
    }

    if (st.embers.length > 0) {
      startPointEmberLoop(targetLayer, st);
    }

    if (anyActive) {
      requestAnimationFrame(stepProgressSparks);
    } else {
      progressSparksRunning = false;
    }
  }

  function syncProgressSparks() {
    if (shouldSkipParticles() || progressSparksRunning) return;
    const hasVisible = Boolean(
      document.querySelector('.model-progress-wrap:not([hidden]), .image-library-progress:not([hidden])')
    );
    if (!hasVisible) return;
    progressSparksRunning = true;
    lastProgressSparkTickAt = performance.now();
    requestAnimationFrame(stepProgressSparks);
  }

  function emitProgressCompletionBurst(wrapEl) {
    if (shouldSkipParticles() || !wrapEl || !wrapEl.getBoundingClientRect) return;
    const rect = wrapEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const tile = wrapEl.closest ? wrapEl.closest('.model-tile') : null;
    const colors = getParticleColorsForElement(tile || wrapEl);
    spawnParticlesBehindComponent(wrapEl, { colors, intensity: 1.15, count: 22 });
    spawnParticles(rect.right - 4, rect.top + rect.height / 2, {
      count: 14,
      intensity: 0.9,
      spread: Math.max(8, rect.height * 0.55),
      colors
    });
  }

  // ---------------------------------------------------------------------------
  // Global Interaction Hooks for Manage Installations & Wizard Screens
  // ---------------------------------------------------------------------------
  function initInteractionEffects() {
    const shell = document.querySelector('.site-shell') || document.body;
    if (!shell) return;

    shell.addEventListener(
      'click',
      (event) => {
        if (shouldSkipParticles()) return;
        if (event.target.closest && event.target.closest('summary')) return;
        const btn = event.target.closest
          ? event.target.closest(
              'button, .step-pill, .btn-fire, .btn-ember-outline, .btn-tile-action, .btn-tile-benchmark, .image-library-add-tile'
            )
          : null;
        if (!btn || btn.disabled) return;
        if (btn.classList.contains('btn-tile-uninstall')) return;
        if (btn.classList.contains('btn-lib-uninstall')) {
          spawnSmokeBehindComponent(btn, { colors: getParticleColorsForElement(btn) });
          return;
        }
        spawnParticlesBehindComponent(btn, { colors: getParticleColorsForElement(btn) });
      },
      true
    );

    shell.addEventListener(
      'toggle',
      (event) => {
        if (shouldSkipParticles()) return;
        const details = event.target;
        if (!(details instanceof HTMLDetailsElement)) return;
        requestAnimationFrame(() => {
          if (details.open) {
            spawnParticlesBehindComponent(details, { colors: getParticleColorsForElement(details) });
          } else {
            spawnSmokeBehindComponent(details, { colors: getParticleColorsForElement(details), isMaster: true });
          }
        });
      },
      true
    );
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initInteractionEffects);
  } else {
    initInteractionEffects();
  }

  window.FvfEffects = {
    spawnParticles,
    spawnParticlesBehindComponent,
    spawnSmokeBehindComponent,
    syncProgressSparks,
    emitProgressCompletionBurst,
    setParticlesDisabled: (val) => {
      disableOptionParticles = Boolean(val);
    }
  };
})();
