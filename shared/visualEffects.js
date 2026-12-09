/**
 * Shared AI visual effect helpers used by the content script and options preview.
 */
(function initVisualEffects(global) {
  'use strict';

  const textHoverHandlers = new WeakMap();
  const elementReplacementUrls = new WeakMap();
  const mirroredSurfaces = new WeakMap();
  const surfaceToImage = new WeakMap();
  const mirroredOrigStyles = new WeakMap();

  function saveMirroredOrigProps(targetEl, propNames) {
    if (!targetEl || !targetEl.style) return;
    let saved = mirroredOrigStyles.get(targetEl);
    if (!saved) {
      saved = new Map();
      mirroredOrigStyles.set(targetEl, saved);
    }
    for (let i = 0; i < propNames.length; i++) {
      const prop = propNames[i];
      if (!saved.has(prop)) {
        saved.set(prop, {
          value: targetEl.style.getPropertyValue(prop) || '',
          priority: targetEl.style.getPropertyPriority(prop) || ''
        });
      }
    }
  }

  function restoreMirroredProps(targetEl, propNames) {
    if (!targetEl || !targetEl.style) return;
    const saved = mirroredOrigStyles.get(targetEl);
    for (let i = 0; i < propNames.length; i++) {
      const prop = propNames[i];
      if (saved && saved.has(prop)) {
        const entry = saved.get(prop);
        if (entry && entry.value) {
          targetEl.style.setProperty(prop, entry.value, entry.priority || '');
        } else {
          targetEl.style.removeProperty(prop);
        }
        saved.delete(prop);
      } else {
        targetEl.style.removeProperty(prop);
      }
    }
    if (saved && saved.size === 0) {
      mirroredOrigStyles.delete(targetEl);
    }
  }

  function getBackdropSearchParent(element) {
    const parent = element && element.parentElement;
    if (!parent) return null;
    if (parent.tagName && parent.tagName.toLowerCase() === 'picture') {
      return parent.parentElement || null;
    }
    return parent;
  }

  function findHiddenImgBackdropLayer(element, options = {}) {
    if (!element || !element.tagName || element.tagName.toLowerCase() !== 'img') return null;
    if (!options.ignoreReplacement && element.dataset && element.dataset.fvfShowingReplacement === '1') {
      return null;
    }
    if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return null;
    let cs;
    try {
      cs = window.getComputedStyle(element);
    } catch {
      return null;
    }
    if (!cs) return null;
    const opacity = parseFloat(cs.opacity || '1');
    const zIdx = parseInt(cs.zIndex, 10);
    const isTransparent = Number.isFinite(opacity) && opacity <= 0.02;
    const isNegativeZ = Number.isFinite(zIdx) && zIdx < 0;
    if (!isTransparent && !isNegativeZ) return null;

    const parent = getBackdropSearchParent(element);
    if (!parent || !parent.children) return null;
    const imgRect = typeof element.getBoundingClientRect === 'function' ? element.getBoundingClientRect() : null;
    const ownChild = element.parentElement && element.parentElement.tagName?.toLowerCase() === 'picture'
      ? element.parentElement
      : element;

    for (let i = 0; i < parent.children.length; i++) {
      const sibling = parent.children[i];
      if (!sibling || sibling === ownChild || sibling === element) continue;
      if (sibling.classList && (sibling.classList.contains('ai-badge') || sibling.classList.contains('ai-badge-dock') || sibling.classList.contains('fvf-crossfade-ghost'))) {
        continue;
      }
      let sibCs = null;
      try {
        sibCs = window.getComputedStyle(sibling);
      } catch {}
      const inlineBg = sibling.style && sibling.style.backgroundImage;
      let sibBg = inlineBg && inlineBg !== 'none' ? inlineBg : '';
      if (!sibBg && sibCs && sibCs.backgroundImage && sibCs.backgroundImage !== 'none') {
        sibBg = sibCs.backgroundImage;
      }
      if (!sibBg || !sibBg.includes('url(')) continue;
      if (sibCs && (sibCs.display === 'none' || sibCs.visibility === 'hidden' || parseFloat(sibCs.opacity || '1') <= 0.02)) {
        continue;
      }
      if (imgRect && imgRect.width > 0 && imgRect.height > 0 && typeof sibling.getBoundingClientRect === 'function') {
        const sr = sibling.getBoundingClientRect();
        if (sr.width < 8 || sr.height < 8) continue;
      }
      let borderEl = sibling;
      if (imgRect && imgRect.width > 0 && imgRect.height > 0 && typeof parent.getBoundingClientRect === 'function') {
        const pr = parent.getBoundingClientRect();
        if (Math.abs(pr.width - imgRect.width) <= 4 && Math.abs(pr.height - imgRect.height) <= 4) {
          borderEl = parent;
        }
      }
      return { filterEl: sibling, borderEl };
    }
    return null;
  }

  function hasVisibleBackdropLayer(element) {
    return Boolean(findHiddenImgBackdropLayer(element, { ignoreReplacement: true }));
  }

  function getImageForVisualSurface(el) {
    if (!el) return null;
    return surfaceToImage.get(el) || null;
  }

  function clearMirroredBackdrop(element) {
    const entry = mirroredSurfaces.get(element);
    if (!entry) return;
    if (entry.filterEl) {
      restoreMirroredProps(entry.filterEl, ['filter', 'animation', 'transition']);
      if (surfaceToImage.get(entry.filterEl) === element) {
        surfaceToImage.delete(entry.filterEl);
      }
    }
    if (entry.borderEl) {
      restoreMirroredProps(entry.borderEl, ['outline', 'outline-offset', 'box-shadow']);
      if (surfaceToImage.get(entry.borderEl) === element) {
        surfaceToImage.delete(entry.borderEl);
      }
    }
    mirroredSurfaces.delete(element);
  }

  function resolveMirroredBackdrop(element) {
    const resolved = findHiddenImgBackdropLayer(element);
    const existing = mirroredSurfaces.get(element);
    if (!resolved) {
      if (existing) clearMirroredBackdrop(element);
      return null;
    }
    if (existing && (existing.filterEl !== resolved.filterEl || existing.borderEl !== resolved.borderEl)) {
      clearMirroredBackdrop(element);
    }
    mirroredSurfaces.set(element, resolved);
    if (resolved.filterEl) surfaceToImage.set(resolved.filterEl, element);
    if (resolved.borderEl) surfaceToImage.set(resolved.borderEl, element);
    return resolved;
  }

  function syncMirroredBackdropBlur(element, blurPx, showBlur) {
    const entry = resolveMirroredBackdrop(element);
    if (!entry || !entry.filterEl) return;
    const { filterEl } = entry;
    const hadMirroredFilter = Boolean(filterEl.style.getPropertyValue('filter'));
    saveMirroredOrigProps(filterEl, ['filter', 'animation', 'transition']);
    if (hadMirroredFilter || !showBlur) {
      filterEl.style.setProperty('transition', 'filter 0.3s ease', 'important');
    } else {
      filterEl.style.setProperty('transition', 'none', 'important');
    }
    if (showBlur && blurPx > 0) {
      filterEl.style.setProperty('filter', `blur(${blurPx}px) saturate(1) brightness(0.85)`, 'important');
      filterEl.style.setProperty('animation', 'ai-pulse 2s ease-in-out infinite', 'important');
    } else {
      filterEl.style.setProperty('filter', 'blur(0px) saturate(1) brightness(1)', 'important');
      filterEl.style.setProperty('animation', 'none', 'important');
    }
  }

  function syncMirroredBackdropBorder(element, bw, borderColor) {
    const entry = resolveMirroredBackdrop(element);
    if (!entry || !entry.borderEl) return;
    const { borderEl } = entry;
    if (bw > 0) {
      saveMirroredOrigProps(borderEl, ['outline', 'outline-offset', 'box-shadow']);
      borderEl.style.setProperty('outline', `${bw}px solid ${borderColor}`, 'important');
      borderEl.style.setProperty('outline-offset', `-${bw}px`, 'important');
      borderEl.style.setProperty('box-shadow', 'none', 'important');
    } else {
      restoreMirroredProps(borderEl, ['outline', 'outline-offset', 'box-shadow']);
    }
  }

  function setSwappingSrcGuard(element) {
    if (!element || !element.dataset) return;
    element.dataset.fvfSwappingSrc = '1';
    setTimeout(() => {
      if (element.dataset && element.dataset.fvfSwappingSrc === '1') {
        delete element.dataset.fvfSwappingSrc;
      }
    }, 150);
  }

  const activeCrossfadeGhosts = new WeakMap();
  let activeCrossfadeGhostCount = 0;
  const MAX_ACTIVE_CROSSFADE_GHOSTS = 10;

  function clearCrossfadeGhost(element) {
    const entry = activeCrossfadeGhosts.get(element);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    if (entry.scrollHandler) {
      window.removeEventListener('scroll', entry.scrollHandler, { capture: true });
    }
    if (entry.ghost && entry.ghost.parentNode) {
      entry.ghost.remove();
    }
    activeCrossfadeGhosts.delete(element);
    activeCrossfadeGhostCount = Math.max(0, activeCrossfadeGhostCount - 1);
  }

  function isElementInViewportForFade(element) {
    if (!element || !element.isConnected || !element.getBoundingClientRect) return false;
    if (typeof document !== 'undefined' && document.hidden) return false;
    const rect = element.getBoundingClientRect();
    if (!rect || rect.width < 2 || rect.height < 2) return false;
    const vw = window.innerWidth || document.documentElement?.clientWidth || 0;
    const vh = window.innerHeight || document.documentElement?.clientHeight || 0;
    return rect.bottom > 0 && rect.top < vh && rect.right > 0 && rect.left < vw;
  }

  function snapshotVisualOverlay(element) {
    if (activeCrossfadeGhostCount >= MAX_ACTIVE_CROSSFADE_GHOSTS) return null;
    if (!isElementInViewportForFade(element)) return null;
    const oldSrc = element.currentSrc || element.src || '';
    if (!oldSrc) return null;
    const rect = element.getBoundingClientRect();
    const cs = typeof window.getComputedStyle === 'function' ? window.getComputedStyle(element) : null;
    const hostRoot = document.documentElement || document.body;
    if (!hostRoot) return null;

    const ghost = document.createElement('img');
    ghost.className = 'fvf-crossfade-ghost';
    ghost.setAttribute('aria-hidden', 'true');
    if (ghost.dataset) {
      ghost.dataset.fvfSwappingSrc = '1';
      ghost.dataset.fvfOriginalSrc = '';
    }
    ghost.src = oldSrc;
    ghost.style.setProperty('position', 'fixed', 'important');
    ghost.style.setProperty('left', `${rect.left}px`, 'important');
    ghost.style.setProperty('top', `${rect.top}px`, 'important');
    ghost.style.setProperty('width', `${rect.width}px`, 'important');
    ghost.style.setProperty('height', `${rect.height}px`, 'important');
    ghost.style.setProperty('margin', '0', 'important');
    ghost.style.setProperty('padding', '0', 'important');
    ghost.style.setProperty('border', 'none', 'important');
    ghost.style.setProperty('box-shadow', 'none', 'important');
    ghost.style.setProperty('max-width', 'none', 'important');
    ghost.style.setProperty('max-height', 'none', 'important');
    ghost.style.setProperty('pointer-events', 'none', 'important');
    ghost.style.setProperty('z-index', '2147483644', 'important');
    ghost.style.setProperty('object-fit', (cs && cs.objectFit) || 'fill', 'important');
    ghost.style.setProperty('object-position', (cs && cs.objectPosition) || '50% 50%', 'important');
    ghost.style.setProperty('border-radius', (cs && cs.borderRadius) || '0px', 'important');
    if (cs && cs.filter && cs.filter !== 'none') {
      ghost.style.setProperty('filter', cs.filter, 'important');
    }
    ghost.style.setProperty('opacity', (cs && cs.opacity) || '1', 'important');
    ghost.style.setProperty('transition', 'opacity 180ms ease', 'important');

    hostRoot.appendChild(ghost);

    const scrollHandler = () => {
      if (!ghost.isConnected || !element.isConnected) return;
      const r = element.getBoundingClientRect();
      ghost.style.setProperty('left', `${r.left}px`, 'important');
      ghost.style.setProperty('top', `${r.top}px`, 'important');
    };
    window.addEventListener('scroll', scrollHandler, { capture: true, passive: true });

    const entry = { ghost, scrollHandler, timer: null };
    activeCrossfadeGhosts.set(element, entry);
    activeCrossfadeGhostCount += 1;
    return entry;
  }

  function startGhostFadeOut(element, ghostEntry) {
    if (!ghostEntry || !ghostEntry.ghost) return;
    const { ghost } = ghostEntry;
    const decodeWait =
      typeof element.decode === 'function'
        ? Promise.race([
            element.decode().catch(() => {}),
            new Promise((res) => setTimeout(res, 80))
          ])
        : Promise.resolve();

    decodeWait.then(() => {
      if (activeCrossfadeGhosts.get(element) !== ghostEntry || !ghost.isConnected) return;
      requestAnimationFrame(() => {
        if (activeCrossfadeGhosts.get(element) !== ghostEntry || !ghost.isConnected) return;
        ghost.style.setProperty('opacity', '0', 'important');
        ghostEntry.timer = setTimeout(() => {
          if (activeCrossfadeGhosts.get(element) === ghostEntry) {
            clearCrossfadeGhost(element);
          } else if (ghost.parentNode) {
            ghost.remove();
          }
        }, 200);
      });
    });
  }

  function stashPictureSources(element) {
    const parent = element && element.parentElement;
    if (!parent || !parent.tagName || parent.tagName.toLowerCase() !== 'picture') return;
    parent.querySelectorAll('source').forEach((source) => {
      if (source.dataset && source.dataset.fvfOriginalSrcset === undefined && source.hasAttribute('srcset')) {
        source.dataset.fvfOriginalSrcset = source.getAttribute('srcset') || '';
        source.removeAttribute('srcset');
      }
    });
  }

  function restorePictureSources(element) {
    const parent = element && element.parentElement;
    if (!parent || !parent.tagName || parent.tagName.toLowerCase() !== 'picture') return;
    parent.querySelectorAll('source').forEach((source) => {
      if (source.dataset && source.dataset.fvfOriginalSrcset !== undefined) {
        const orig = source.dataset.fvfOriginalSrcset;
        if (orig) {
          source.setAttribute('srcset', orig);
        }
        delete source.dataset.fvfOriginalSrcset;
      }
    });
  }

  function applyReplacementSrc(element, dataUrl) {
    if (!element || !dataUrl || element.tagName?.toLowerCase() !== 'img') return false;
    if (element.dataset) {
      if (element.dataset.fvfOriginalSrc === undefined) {
        element.dataset.fvfOriginalSrc = element.getAttribute('src') || element.currentSrc || element.src || '';
        element.dataset.fvfOriginalSrcset = element.getAttribute('srcset') || '';
        element.dataset.fvfOriginalLoading = element.getAttribute('loading') || '';
        element.dataset.fvfOriginalObjectFit = element.style.getPropertyValue('object-fit') || '';
        element.dataset.fvfOriginalAspectRatio = element.style.getPropertyValue('aspect-ratio') || '';
        element.dataset.fvfOriginalInlineOpacity = element.style.getPropertyValue('opacity') || '';
        element.dataset.fvfOriginalInlineZIndex = element.style.getPropertyValue('z-index') || '';
      }
      if (
        element.dataset.fvfShowingReplacement !== '1' ||
        element.hasAttribute('srcset') ||
        element.src !== dataUrl ||
        (element.currentSrc && element.currentSrc !== dataUrl)
      ) {
        clearMirroredBackdrop(element);
        clearCrossfadeGhost(element);
        const ghostEntry = snapshotVisualOverlay(element);
        const rect = element.getBoundingClientRect ? element.getBoundingClientRect() : null;
        if (rect && rect.width > 0 && rect.height > 0 && !element.style.getPropertyValue('aspect-ratio')) {
          element.style.setProperty('aspect-ratio', `${Math.round(rect.width)} / ${Math.round(rect.height)}`, 'important');
        }
        setSwappingSrcGuard(element);
        stashPictureSources(element);
        if (element.hasAttribute('srcset')) {
          element.removeAttribute('srcset');
        }
        if (element.getAttribute('loading') === 'lazy') {
          element.setAttribute('loading', 'eager');
        }
        let needsForegroundReveal = false;
        if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
          try {
            const cs = window.getComputedStyle(element);
            const op = parseFloat(cs?.opacity || '1');
            const zi = parseInt(cs?.zIndex, 10);
            needsForegroundReveal = (Number.isFinite(op) && op <= 0.02) || (Number.isFinite(zi) && zi < 0);
          } catch {}
        }
        if (needsForegroundReveal) {
          element.style.setProperty('transition', 'none', 'important');
          element.style.setProperty('opacity', '1', 'important');
          element.style.setProperty('z-index', '1', 'important');
        } else {
          element.style.removeProperty('opacity');
        }
        element.style.setProperty('object-fit', 'cover', 'important');
        element.src = dataUrl;
        element.dataset.fvfShowingReplacement = '1';
        if (ghostEntry) {
          startGhostFadeOut(element, ghostEntry);
        }
      }
    }
    element.style.setProperty('filter', 'blur(0px) saturate(1) brightness(1)', 'important');
    element.style.setProperty('animation', 'none', 'important');
    setImageBadgeOpacity(element, '1');
    return true;
  }

  function restoreOriginalSrc(element, immediate = false) {
    if (!element || !element.dataset || element.dataset.fvfOriginalSrc === undefined) return;
    if (element.dataset.fvfShowingReplacement === '1') {
      clearCrossfadeGhost(element);
      const ghostEntry = immediate ? null : snapshotVisualOverlay(element);
      setSwappingSrcGuard(element);
      restorePictureSources(element);
      const origSrc = element.dataset.fvfOriginalSrc;
      const origSrcset = element.dataset.fvfOriginalSrcset;
      if (origSrcset) {
        element.setAttribute('srcset', origSrcset);
      } else {
        element.removeAttribute('srcset');
      }
      if (origSrc) {
        element.setAttribute('src', origSrc);
      }
      const origLoading = element.dataset.fvfOriginalLoading;
      if (origLoading) {
        element.setAttribute('loading', origLoading);
      }
      const origFit = element.dataset.fvfOriginalObjectFit;
      if (origFit) {
        element.style.setProperty('object-fit', origFit);
      } else {
        element.style.removeProperty('object-fit');
      }
      const origAspect = element.dataset.fvfOriginalAspectRatio;
      if (origAspect) {
        element.style.setProperty('aspect-ratio', origAspect);
      } else {
        element.style.removeProperty('aspect-ratio');
      }
      const origOpacity = element.dataset.fvfOriginalInlineOpacity;
      if (origOpacity) {
        element.style.setProperty('opacity', origOpacity);
      } else {
        element.style.removeProperty('opacity');
      }
      const origZIndex = element.dataset.fvfOriginalInlineZIndex;
      if (origZIndex) {
        element.style.setProperty('z-index', origZIndex);
      } else {
        element.style.removeProperty('z-index');
      }
      element.style.removeProperty('transition');
      element.dataset.fvfShowingReplacement = '0';
      if (ghostEntry) {
        startGhostFadeOut(element, ghostEntry);
      }
    }
  }

  function computeBorderWidth(el, multiplier = 1) {
    if (!el) return 0;
    if (multiplier === 0) return 0;
    let w = el.naturalWidth || el.clientWidth || 0;
    let h = el.naturalHeight || el.clientHeight || 0;
    if ((w <= 0 || h <= 0) && typeof el.getBoundingClientRect === 'function') {
      const r = el.getBoundingClientRect();
      w = w || r.width || 0;
      h = h || r.height || 0;
    }
    const minSide = Math.max(1, Math.min(w, h));
    const base = Math.max(2, Math.min(10, Math.round(minSide * 0.02)));
    return Math.max(0, Math.round(base * multiplier));
  }

  function hexToRgb(hex) {
    if (!hex || typeof hex !== 'string') return null;
    const clean = hex.startsWith('#') ? hex.slice(1) : hex;
    if (clean.length !== 6) return null;
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
    return { r, g, b };
  }

  function rgbToHex({ r, g, b }) {
    const clamp = (n) => Math.max(0, Math.min(255, Math.round(n)));
    return `#${clamp(r).toString(16).padStart(2, '0')}${clamp(g).toString(16).padStart(2, '0')}${clamp(b).toString(16).padStart(2, '0')}`.toUpperCase();
  }

  function averageColors(colors) {
    if (!colors || !colors.length) return null;
    let r = 0;
    let g = 0;
    let b = 0;
    let count = 0;
    colors.forEach((c) => {
      const rgb = hexToRgb(c);
      if (rgb) {
        r += rgb.r;
        g += rgb.g;
        b += rgb.b;
        count += 1;
      }
    });
    if (!count) return null;
    return rgbToHex({ r: r / count, g: g / count, b: b / count });
  }

  function resolveCombinedMode(candidates) {
    if (candidates.some((c) => c.mode === 'always')) return 'always';
    if (candidates.some((c) => c.mode === 'hover')) return 'hover';
    return 'off';
  }

  function isUsableOverlayContainer(el) {
    if (!el || !(el instanceof Element)) return false;
    const tag = el.tagName ? el.tagName.toLowerCase() : '';
    if (!tag || tag === 'picture' || tag === 'html' || tag === 'body') return false;
    // Appending light-DOM children to a Shadow DOM host hides them unless slotted.
    if (el.shadowRoot) return false;
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      try {
        const cs = window.getComputedStyle(el);
        if (
          cs.display === 'inline' ||
          cs.display === 'contents' ||
          cs.display === 'none' ||
          parseFloat(cs.opacity || '1') <= 0.02
        ) {
          return false;
        }
      } catch {
        return false;
      }
    }
    return true;
  }

  function getOverlayContainer(imgEl) {
    if (!imgEl || !(imgEl instanceof Element)) return null;
    const imgRect = typeof imgEl.getBoundingClientRect === 'function' ? imgEl.getBoundingClientRect() : null;
    const hasImgBox = Boolean(imgRect && imgRect.width >= 8 && imgRect.height >= 8);

    // Prefer the outermost box-matching ancestor up to 4 levels so custom wrappers
    // (e.g. YouTube <yt-image>, <a id="thumbnail">, <yt-thumbnail-view-model>) host
    // the badge above native thumbnail overlays without picking inline <a> or full cards.
    let bestTight = null;
    let firstValid = null;
    let cur = imgEl.parentElement;
    for (let depth = 0; cur && depth < 5; depth += 1) {
      if (isUsableOverlayContainer(cur)) {
        if (!firstValid) firstValid = cur;
        if (hasImgBox && typeof cur.getBoundingClientRect === 'function') {
          const r = cur.getBoundingClientRect();
          const fitsImg =
            r.width >= imgRect.width - 4 &&
            r.height >= imgRect.height - 4 &&
            r.width <= imgRect.width + 32 &&
            r.height <= imgRect.height + 32;
          if (fitsImg) {
            bestTight = cur;
          } else if (bestTight) {
            break;
          }
        }
      }
      cur = cur.parentElement;
    }

    if (bestTight) return bestTight;
    if (firstValid) return firstValid;

    const preferred = imgEl.closest('figure, a, div, article, section');
    if (preferred && preferred.tagName.toLowerCase() !== 'picture' && !preferred.shadowRoot) {
      return preferred;
    }
    const parent = imgEl.parentElement;
    if (parent && parent.tagName.toLowerCase() !== 'picture' && !parent.shadowRoot) return parent;
    return null;
  }

  function getImageBadgeIds(element) {
    if (!element || !element.dataset) return [];
    if (element.dataset.badgeIds) {
      try {
        const ids = JSON.parse(element.dataset.badgeIds);
        return Array.isArray(ids) ? ids : [];
      } catch {
        return [];
      }
    }
    return element.dataset.badgeId ? [element.dataset.badgeId] : [];
  }

  function setImageBadgeOpacity(element, opacity) {
    const dockId = element?.dataset?.fvfBadgeDockId;
    if (dockId) {
      const dock = document.getElementById(dockId);
      if (dock) {
        dock.style.setProperty('opacity', opacity === '0' ? '0' : '0.94', 'important');
        return;
      }
    }
    getImageBadgeIds(element).forEach((badgeId) => {
      const badge = badgeId ? document.getElementById(badgeId) : null;
      if (badge) {
        badge.style.setProperty('opacity', opacity, 'important');
      }
    });
  }

  function showImageAi(el) {
    if (!el) return;
    el.style.setProperty('filter', 'blur(0px) saturate(1) brightness(1)', 'important');
    el.style.setProperty('animation', 'none', 'important');
    setImageBadgeOpacity(el, '0');
    syncMirroredBackdropBlur(el, 0, false);
  }

  function hideImageAi(el, blurAmount = 4) {
    if (!el) return;
    const blurPx = blurAmount != null ? blurAmount : 4;
    const mirrored = resolveMirroredBackdrop(el);
    el.style.setProperty('filter', `blur(${blurPx}px) saturate(1) brightness(0.85)`, 'important');
    // Keep hidden mirror-backed <img> elements (e.g. Twitter .css-9pa8cd) from pulsing visible behind transparent images.
    el.style.setProperty('animation', mirrored ? 'none' : 'ai-pulse 2s ease-in-out infinite', 'important');
    setImageBadgeOpacity(el, '1');
    syncMirroredBackdropBlur(el, blurPx, true);
  }

  function clearImageStyles(element) {
    if (!element) return;
    clearMirroredBackdrop(element);
    clearCrossfadeGhost(element);
    restoreOriginalSrc(element, true);
    elementReplacementUrls.delete(element);
    element.classList.remove('ai-detected');
    element.removeAttribute('data-ai-score');
    if (element.dataset && element.dataset.fvfTitleSet === '1') {
      element.removeAttribute('title');
      delete element.dataset.fvfTitleSet;
    }
    element.style.setProperty('filter', 'blur(0px) saturate(1) brightness(1)', 'important');
    element.style.setProperty('animation', 'none', 'important');
    element.style.setProperty('outline', 'none', 'important');
    element.style.setProperty('box-shadow', 'none', 'important');
    element.style.removeProperty('opacity');
    element.style.removeProperty('z-index');
    element.style.removeProperty('transition');
    if (element.dataset) {
      delete element.dataset.aiBlur;
      delete element.dataset.fvfOriginalSrc;
      delete element.dataset.fvfOriginalSrcset;
      delete element.dataset.fvfOriginalLoading;
      delete element.dataset.fvfOriginalObjectFit;
      delete element.dataset.fvfOriginalAspectRatio;
      delete element.dataset.fvfOriginalInlineOpacity;
      delete element.dataset.fvfOriginalInlineZIndex;
      delete element.dataset.fvfShowingReplacement;
    }
    const dockId = element.dataset?.fvfBadgeDockId;
    if (dockId) {
      const dock = document.getElementById(dockId);
      if (dock) dock.remove();
    }
    getImageBadgeIds(element).forEach((badgeId) => {
      const badge = badgeId ? document.getElementById(badgeId) : null;
      if (badge) badge.remove();
    });
    if (element.dataset) {
      delete element.dataset.fvfBadgeDockId;
      delete element.dataset.badgeIds;
      delete element.dataset.badgeId;
      delete element.dataset.fvfBadgeSig;
      delete element.dataset.aiImageStyle;
      delete element.dataset.aiToggleAttached;
      delete element.dataset.aiPreview;
    }
  }

  function clearTextStyles(element) {
    if (!element) return;
    const handlers = textHoverHandlers.get(element);
    if (handlers) {
      element.removeEventListener('mouseenter', handlers.enterHandler);
      element.removeEventListener('mouseleave', handlers.leaveHandler);
      textHoverHandlers.delete(element);
    }
    element.classList.remove('ai-detected-text');
    element.style.removeProperty('filter');
    element.style.removeProperty('text-decoration');
    element.style.removeProperty('text-decoration-color');
    element.style.removeProperty('text-decoration-thickness');
    element.style.removeProperty('background-color');
    element.style.removeProperty('padding');
    element.style.removeProperty('cursor');
    element.style.removeProperty('transition');
    if (element.dataset) {
      delete element.dataset.aiTextStyle;
      delete element.dataset.aiTextHoverAttached;
      delete element.dataset.aiPreview;
    }
  }

  function applyImageInteractionState(element, phase, settings = {}) {
    const raw = element?.dataset?.aiImageStyle;
    if (!raw) return;
    let state;
    try {
      state = JSON.parse(raw);
    } catch {
      return;
    }

    const useAlwaysModes = phase === 'hover';
    const repUrl = elementReplacementUrls.get(element) || '';
    const showReplace =
      Boolean(repUrl) &&
      (useAlwaysModes ? state.replaceMode === 'always' : state.replaceMode !== 'off');

    if (showReplace) {
      applyReplacementSrc(element, repUrl);
    } else {
      restoreOriginalSrc(element);
      const showBlur = useAlwaysModes ? state.blurMode === 'always' : state.blurMode !== 'off';
      if (showBlur && state.blurAmount > 0) {
        hideImageAi(element, state.blurAmount);
      } else {
        showImageAi(element);
      }
    }

    const showBorder = useAlwaysModes ? state.borderMode === 'always' : state.borderMode !== 'off';
    const bw = showBorder && state.borderMultiplier > 0
      ? computeBorderWidth(element, state.borderMultiplier)
      : 0;
    if (bw > 0) {
      element.style.setProperty('outline', `${bw}px solid ${state.borderColor}`, 'important');
      element.style.setProperty('outline-offset', `-${bw}px`, 'important');
    } else {
      element.style.setProperty('outline', 'none', 'important');
    }
    element.style.setProperty('box-shadow', 'none', 'important');
    syncMirroredBackdropBorder(element, bw, state.borderColor);

    const showBadge = useAlwaysModes ? state.badgeMode === 'always' : state.badgeMode !== 'off';
    setImageBadgeOpacity(element, showBadge ? '1' : '0');
  }

  function applyTextInteractionState(element, phase) {
    const raw = element?.dataset?.aiTextStyle;
    if (!raw) return;
    let state;
    try {
      state = JSON.parse(raw);
    } catch {
      return;
    }

    const useAlwaysModes = phase === 'hover';
    const showBlur = useAlwaysModes ? state.blurMode === 'always' : state.blurMode !== 'off';
    const showStrike = useAlwaysModes ? state.strikeMode === 'always' : state.strikeMode !== 'off';
    const showUnderline = useAlwaysModes ? state.underlineMode === 'always' : state.underlineMode !== 'off';
    const showHighlight = useAlwaysModes ? state.highlightMode === 'always' : state.highlightMode !== 'off';

    if (showBlur && state.blurAmount > 0) {
      element.style.setProperty('filter', `blur(${state.blurAmount}px)`, 'important');
    } else {
      element.style.removeProperty('filter');
    }

    const decorations = [];
    if (showStrike) decorations.push('line-through');
    if (showUnderline) decorations.push('underline');
    if (decorations.length) {
      element.style.setProperty('text-decoration', decorations.join(' '), 'important');
      element.style.setProperty(
        'text-decoration-color',
        showUnderline ? state.underlineColor : state.strikeColor,
        'important'
      );
      element.style.setProperty('text-decoration-thickness', '2px', 'important');
    } else {
      element.style.removeProperty('text-decoration');
      element.style.removeProperty('text-decoration-color');
      element.style.removeProperty('text-decoration-thickness');
    }

    if (showHighlight && state.highlightColor) {
      element.style.setProperty('background-color', state.highlightColor, 'important');
      element.style.setProperty('padding', '0 2px', 'important');
    } else {
      element.style.removeProperty('background-color');
      element.style.removeProperty('padding');
    }
  }

  function applyImageMatchedStyles(element, matched, settings = {}, options = {}) {
    if (!element || !matched.length) {
      clearImageStyles(element);
      return;
    }

    const blurCandidates = matched.map(({ cfg }) => {
      const styles = cfg.styles?.image || {};
      const mode = styles.blurMode || (styles.applyBlur === false ? 'off' : 'hover');
      const amount = styles.blurAmount ?? settings.blurAmount ?? 3;
      return { mode, amount };
    });

    const borderCandidates = matched.map(({ cfg }) => {
      const styles = cfg.styles?.image || {};
      const mode = styles.borderMode || (styles.applyBorder === false ? 'off' : 'hover');
      const multiplier = styles.borderMultiplier ?? settings.borderMultiplier ?? 1;
      const color = styles.borderColor ?? settings.borderColor;
      return { mode, multiplier, color };
    });

    const badgeCandidates = matched.map(({ cfg }) => {
      const styles = cfg.styles?.image || {};
      const mode = styles.badgeMode || (styles.applyBadge === false ? 'off' : 'hover');
      return { mode };
    });

    const replaceCandidates = matched.map(({ cfg }) => {
      const styles = cfg.styles?.image || {};
      const libId = typeof styles.replaceLibraryId === 'string' ? styles.replaceLibraryId.trim() : '';
      const mode = libId ? (styles.replaceMode || 'off') : 'off';
      return { mode, libId };
    });

    const blurMode = resolveCombinedMode(blurCandidates);
    const borderMode = resolveCombinedMode(borderCandidates);
    const badgeMode = resolveCombinedMode(badgeCandidates);
    const replaceMode = resolveCombinedMode(replaceCandidates);

    if (options.replacementDataUrl) {
      elementReplacementUrls.set(element, options.replacementDataUrl);
    } else if (replaceMode === 'off') {
      elementReplacementUrls.delete(element);
    }
    const repUrl = elementReplacementUrls.get(element) || '';

    const blurAmounts = blurCandidates.filter((c) => c.mode !== 'off').map((c) => c.amount);
    const blurAmount = blurAmounts.length
      ? blurAmounts.reduce((a, b) => a + b, 0) / blurAmounts.length
      : 0;
    const borderMultipliers = borderCandidates.filter((c) => c.mode !== 'off').map((c) => c.multiplier);
    const borderMultiplier = borderMultipliers.length
      ? borderMultipliers.reduce((a, b) => a + b, 0) / borderMultipliers.length
      : 0;
    const borderColor = averageColors(borderCandidates.filter((c) => c.mode !== 'off').map((c) => c.color))
      || settings.borderColor
      || '#ff0064';

    element.classList.add('ai-detected');
    const maxScore = Math.max(...matched.map((m) => m.score));
    const badgeLabel = matched.find((m) => m.displayLabel && m.displayLabel !== 'AI generated')?.displayLabel
      || matched[0]?.displayLabel
      || 'AI generated';
    element.setAttribute('data-ai-score', maxScore);
    element.title = `${badgeLabel} (${(maxScore * 100).toFixed(1)}% confidence)`;
    if (element.dataset) {
      element.dataset.fvfTitleSet = '1';
    }
    element.style.setProperty('pointer-events', 'auto', 'important');

    const isHoverActive = Boolean(element.classList && element.classList.contains('fvf-hover-active'));
    const showReplace = Boolean(repUrl) && (isHoverActive ? replaceMode === 'always' : replaceMode !== 'off');
    if (showReplace) {
      applyReplacementSrc(element, repUrl);
    } else {
      restoreOriginalSrc(element);
      const showBlur = isHoverActive ? blurMode === 'always' : blurMode !== 'off';
      if (showBlur && blurAmount > 0) {
        hideImageAi(element, blurAmount);
      } else {
        showImageAi(element);
      }
    }
    element.dataset.aiBlur = String(blurAmount);

    const showBorder = isHoverActive ? borderMode === 'always' : borderMode !== 'off';
    const bw = showBorder && borderMultiplier > 0 ? computeBorderWidth(element, borderMultiplier) : 0;
    if (bw > 0) {
      element.style.setProperty('outline', `${bw}px solid ${borderColor}`, 'important');
      element.style.setProperty('outline-offset', `-${bw}px`, 'important');
    } else {
      element.style.setProperty('outline', 'none', 'important');
    }
    element.style.setProperty('box-shadow', 'none', 'important');
    syncMirroredBackdropBorder(element, bw, borderColor);

    const showBadge = badgeMode !== 'off';
    const badgeVisibleNow = isHoverActive ? badgeMode === 'always' : showBadge;
    const targetContainer = showBadge ? getOverlayContainer(element) : null;
    const badgeEntries = showBadge
      ? matched.map(({ cfg, score, displayLabel }) => ({
          label: cfg?.name || displayLabel || badgeLabel || 'AI generated',
          score,
          color: cfg?.styles?.image?.borderColor || borderColor
        }))
      : [];
    const cornerDockLayout = (showBadge && targetContainer)
      ? resolveCornerDockLayout(element, targetContainer, badgeEntries, settings, borderColor)
      : null;
    const badgeSig = showBadge
      ? JSON.stringify({ entries: badgeEntries, dock: cornerDockLayout })
      : '';
    const existingDockId = element.dataset?.fvfBadgeDockId || '';
    const existingDock = existingDockId ? document.getElementById(existingDockId) : null;
    const existingBadgeIds = getImageBadgeIds(element);
    const existingBadges = existingBadgeIds
      .map((badgeId) => (badgeId ? document.getElementById(badgeId) : null))
      .filter(Boolean);
    const badgeAlreadyCurrent = Boolean(
      showBadge &&
      targetContainer &&
      element.dataset?.fvfBadgeSig === badgeSig &&
      existingBadges.length === badgeEntries.length &&
      (!cornerDockLayout || (existingDock && existingDock.isConnected && existingDock.parentElement === targetContainer)) &&
      (cornerDockLayout || existingBadges.every((b) => b.isConnected && b.parentElement === targetContainer))
    );

    if (badgeAlreadyCurrent) {
      setImageBadgeOpacity(element, badgeVisibleNow ? '1' : '0');
    } else {
      if (existingDock) existingDock.remove();
      existingBadges.forEach((existingBadge) => existingBadge.remove());
      if (element.dataset) {
        delete element.dataset.fvfBadgeDockId;
        delete element.dataset.badgeIds;
        delete element.dataset.badgeId;
        delete element.dataset.fvfBadgeSig;
      }

      if (showBadge && targetContainer) {
        if (getComputedStyle(targetContainer).position === 'static') {
          targetContainer.style.setProperty('position', 'relative', 'important');
        }

        const badgeIds = [];
        if (cornerDockLayout) {
          const { dock, itemBadges, finalizeLayout } = createCornerDockedBadgeElement(
            badgeEntries,
            borderColor,
            cornerDockLayout,
            badgeVisibleNow
          );
          const dockId = `ai-badge-dock-${Math.random().toString(36).slice(2, 8)}`;
          dock.id = dockId;
          targetContainer.appendChild(dock);
          if (typeof finalizeLayout === 'function') {
            finalizeLayout();
          }
          // Read final badge IDs in top-to-bottom DOM order after width sorting
          const orderedBadges = Array.from(dock.querySelectorAll('.ai-badge-dock-item'));
          (orderedBadges.length ? orderedBadges : itemBadges).forEach((badge) => {
            const bid = `ai-badge-${Math.random().toString(36).slice(2, 8)}`;
            badge.id = bid;
            badgeIds.push(bid);
            if (!badge.dataset.aiToggleAttached) {
              badge.dataset.aiToggleAttached = 'true';
            }
          });
          if (element.dataset) {
            element.dataset.fvfBadgeDockId = dockId;
          }
        } else {
          badgeEntries.forEach((entry, index) => {
            const badge = createImageBadgeElement(entry, index, borderColor);
            badge.style.setProperty('opacity', badgeVisibleNow ? '1' : '0', 'important');

            const bid = `ai-badge-${Math.random().toString(36).slice(2, 8)}`;
            badge.id = bid;
            badgeIds.push(bid);
            targetContainer.appendChild(badge);

            if (!badge.dataset.aiToggleAttached) {
              badge.dataset.aiToggleAttached = 'true';
            }
          });
        }

        if (badgeIds.length && element.dataset) {
          element.dataset.badgeIds = JSON.stringify(badgeIds);
          element.dataset.badgeId = badgeIds[0];
          element.dataset.fvfBadgeSig = badgeSig;
        }
      }
    }

    element.dataset.aiImageStyle = JSON.stringify({
      blurMode,
      blurAmount,
      borderMode,
      borderMultiplier,
      borderColor,
      badgeMode,
      replaceMode
    });

    if (!element.dataset.aiToggleAttached) {
      element.dataset.aiToggleAttached = 'true';
    }

    if (options.preview) {
      element.dataset.aiPreview = 'true';
    }

    if (element.classList && element.classList.contains('fvf-hover-active')) {
      applyImageInteractionState(element, 'hover', settings);
    }

    if (typeof options.onApplied === 'function') {
      options.onApplied();
    }
  }

  function applyTextMatchedStyles(element, matched, settings = {}, options = {}) {
    if (!element || !matched.length) {
      clearTextStyles(element);
      return;
    }

    const blurCandidates = matched.map(({ cfg }) => {
      const styles = cfg.styles?.text || {};
      const mode = styles.blurMode || (styles.applyBlur === false ? 'off' : 'hover');
      const amount = styles.blurAmount ?? settings.textBlurAmount ?? 2;
      return { mode, amount };
    });

    const strikeCandidates = matched.map(({ cfg }) => {
      const styles = cfg.styles?.text || {};
      const mode = styles.strikethroughMode || (styles.applyStrikethrough === false ? 'off' : 'hover');
      const color = styles.strikethroughColor ?? settings.borderColor;
      return { mode, color };
    });

    const underlineCandidates = matched.map(({ cfg }) => {
      const styles = cfg.styles?.text || {};
      const mode = styles.underlineMode || (styles.applyUnderline === true ? 'hover' : 'off');
      const color = styles.underlineColor ?? settings.borderColor;
      return { mode, color };
    });

    const highlightCandidates = matched.map(({ cfg }) => {
      const styles = cfg.styles?.text || {};
      const mode = styles.highlightMode || (styles.applyHighlight === true ? 'hover' : 'off');
      const color = styles.highlightColor ?? '#fff3a1';
      return { mode, color };
    });

    const blurMode = resolveCombinedMode(blurCandidates);
    const strikeMode = resolveCombinedMode(strikeCandidates);
    const underlineMode = resolveCombinedMode(underlineCandidates);
    const highlightMode = resolveCombinedMode(highlightCandidates);

    const blurAmounts = blurCandidates.filter((c) => c.mode !== 'off').map((c) => c.amount);
    const blurAmount = blurAmounts.length
      ? blurAmounts.reduce((a, b) => a + b, 0) / blurAmounts.length
      : 0;

    const strikeColor = averageColors(strikeCandidates.filter((c) => c.mode !== 'off').map((c) => c.color))
      || settings.borderColor
      || '#ff0064';
    const underlineColor = averageColors(underlineCandidates.filter((c) => c.mode !== 'off').map((c) => c.color))
      || settings.borderColor
      || '#ff0064';
    const highlightColor = averageColors(highlightCandidates.filter((c) => c.mode !== 'off').map((c) => c.color))
      || null;

    element.classList.add('ai-detected-text');
    const maxScore = Math.max(...matched.map((m) => m.score));
    const textLabel = matched.find((m) => m.displayLabel && m.displayLabel !== 'AI generated')?.displayLabel
      || matched[0]?.displayLabel
      || 'AI-generated text';
    element.setAttribute('data-ai-score', maxScore);
    element.title = `${textLabel} (${(maxScore * 100).toFixed(1)}% confidence)`;

    element.dataset.aiTextStyle = JSON.stringify({
      blurMode,
      blurAmount,
      strikeMode,
      strikeColor,
      underlineMode,
      underlineColor,
      highlightMode,
      highlightColor
    });

    applyTextInteractionState(element, 'rest');

    element.style.setProperty('cursor', 'pointer', 'important');
    element.style.setProperty('transition', 'all 0.2s ease', 'important');

    if (options.preview) {
      element.dataset.aiPreview = 'true';
    }

    if (!element.dataset.aiTextHoverAttached) {
      element.dataset.aiTextHoverAttached = 'true';
      const enterHandler = () => {
        applyTextInteractionState(element, 'hover');
      };
      const leaveHandler = () => {
        if (typeof options.onMouseLeave === 'function') {
          options.onMouseLeave();
        }
      };
      element.addEventListener('mouseenter', enterHandler);
      element.addEventListener('mouseleave', leaveHandler);
      textHoverHandlers.set(element, { enterHandler, leaveHandler });
    }
  }

  function getClassifierBadgeLabel(model) {
    if (!model) return 'AI generated';
    const label = typeof model.label === 'string' ? model.label.trim() : '';
    return label || 'AI generated';
  }

  function findClassifierModel(availableClassifiers, classifierId) {
    if (!Array.isArray(availableClassifiers) || !classifierId) return null;
    return availableClassifiers.find((model) => model && model.id === classifierId) || null;
  }

  const transparentBgElementCache = new WeakMap();

  function formatBadgeText(entry) {
    const pct = entry.score * 100;
    const pctText = (pct > 0 && pct < 1) ? `${pct.toFixed(1)}%` : `${Math.round(pct)}%`;
    return `${entry.label} ${pctText}`;
  }

  function hasTransparentImageBackground(element) {
    if (!element || !(element instanceof Element)) return false;
    if (element.dataset && element.dataset.fvfTransparentBg === '1') return true;
    if (resolveMirroredBackdrop(element)) return true;

    try {
      const cs = getComputedStyle(element);
      const clipPath = cs.clipPath || '';
      const maskImage = cs.maskImage || cs.webkitMaskImage || '';
      if ((clipPath && clipPath !== 'none') || (maskImage && maskImage !== 'none')) {
        return true;
      }
    } catch {}

    const src = String(element.currentSrc || element.src || element.getAttribute?.('src') || '');
    const lowerSrc = src.toLowerCase();
    if (lowerSrc.startsWith('data:image/svg+xml') || /\.svg(\?|$|#)/.test(lowerSrc)) {
      return true;
    }
    if (lowerSrc.startsWith('data:image/jpeg') || lowerSrc.startsWith('data:image/jpg') || /\.jpe?g(\?|$|#)/.test(lowerSrc)) {
      return false;
    }

    if (element.tagName?.toLowerCase() === 'img' && element.complete && (element.naturalWidth || 0) > 0 && (element.naturalHeight || 0) > 0) {
      const cached = transparentBgElementCache.get(element);
      if (cached && cached.src === src) {
        return cached.transparent;
      }
      try {
        const size = 16;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          ctx.clearRect(0, 0, size, size);
          ctx.drawImage(element, 0, 0, size, size);
          const data = ctx.getImageData(0, 0, size, size).data;
          canvas.width = 0;
          canvas.height = 0;
          let transparent = false;
          for (let y = 0; y < size && !transparent; y += 1) {
            for (let x = 0; x < size; x += 1) {
              if (x === 0 || y === 0 || x === size - 1 || y === size - 1) {
                if (data[(y * size + x) * 4 + 3] < 245) {
                  transparent = true;
                  break;
                }
              }
            }
          }
          transparentBgElementCache.set(element, { src, transparent });
          return transparent;
        }
      } catch {
        transparentBgElementCache.set(element, { src, transparent: false });
      }
    }
    return false;
  }

  function parseTopRightRadiusPx(el, boxWidth, boxHeight) {
    if (!el || !(el instanceof Element)) return 0;
    try {
      const raw = String(getComputedStyle(el).borderTopRightRadius || '').trim();
      if (!raw || raw === '0' || raw === '0px') return 0;
      const firstToken = raw.split(/\s+/)[0];
      if (firstToken.endsWith('%')) {
        const pct = parseFloat(firstToken);
        if (!Number.isFinite(pct) || pct <= 0) return 0;
        return Math.round((Math.min(boxWidth, boxHeight) * pct) / 100);
      }
      const px = parseFloat(firstToken);
      return Number.isFinite(px) && px > 0 ? Math.round(px) : 0;
    } catch {
      return 0;
    }
  }

  function getEffectiveTopRightRadius(element, targetContainer, imgRect) {
    if (!element || !imgRect) return 0;
    let bestR = parseTopRightRadiusPx(element, imgRect.width, imgRect.height);
    let cur = element.parentElement;
    for (let depth = 0; cur && depth < 5; depth += 1) {
      let cs = null;
      try { cs = getComputedStyle(cur); } catch {}
      const ov = cs ? `${cs.overflow || ''} ${cs.overflowX || ''} ${cs.overflowY || ''}` : '';
      const clips = ov.includes('hidden') || ov.includes('clip') || cur === targetContainer;
      if (clips) {
        const cr = typeof cur.getBoundingClientRect === 'function' ? cur.getBoundingClientRect() : imgRect;
        // Only inherit wrapper radius if its top-right corner touches/hugs the image's top-right corner
        const rightGap = Math.abs((cr.right || 0) - imgRect.right);
        const topGap = Math.abs((cr.top || 0) - imgRect.top);
        if (rightGap <= 4 && topGap <= 4) {
          const r = parseTopRightRadiusPx(cur, cr.width || imgRect.width, cr.height || imgRect.height);
          if (r > bestR) bestR = r;
        }
      }
      if (cur === targetContainer) break;
      cur = cur.parentElement;
    }
    return bestR;
  }

  function resolveCornerDockLayout(element, targetContainer, badgeEntries, settings) {
    if (!element || !targetContainer || !Array.isArray(badgeEntries) || !badgeEntries.length) return null;
    if (settings && settings.cornerDockedBadge === false) return null;
    if (hasTransparentImageBackground(element)) return null;

    const imgRect = typeof element.getBoundingClientRect === 'function' ? element.getBoundingClientRect() : null;
    const contRect = typeof targetContainer.getBoundingClientRect === 'function' ? targetContainer.getBoundingClientRect() : null;
    if (!imgRect || !contRect || imgRect.width <= 0 || imgRect.height <= 0) return null;

    const rowHeight = badgeEntries.length === 1 ? 25 : 23;
    const stackH = badgeEntries.length * rowHeight;
    const maxChars = badgeEntries.reduce((acc, e) => Math.max(acc, formatBadgeText(e).length), 8);
    const estStackW = Math.round(maxChars * 7.4 + 22);
    const filletR = 10;

    // Require enough room so the docked corner tab + outward fillets fit cleanly inside the image bounds
    if (imgRect.width < Math.max(124, estStackW + filletR + 12)) return null;
    if (imgRect.height < Math.max(54, stackH + filletR + 12)) return null;

    const cornerR = getEffectiveTopRightRadius(element, targetContainer, imgRect);
    const maxCircularCorner = Math.min(imgRect.width, imgRect.height) * 0.42;
    if (cornerR > maxCircularCorner) {
      // Circular / pill images (e.g. 50% avatars) fall back to classic floating pill
      return null;
    }

    const contClientTop = targetContainer.clientTop || 0;
    const contClientLeft = targetContainer.clientLeft || 0;
    const contPadRightEdge = (contRect.left || 0) + contClientLeft + (targetContainer.clientWidth || contRect.width || 0);
    const topOffset = Math.max(0, Math.round(imgRect.top - (contRect.top + contClientTop)));
    const rightOffset = Math.max(0, Math.round(contPadRightEdge - imgRect.right));

    return {
      topOffset,
      rightOffset,
      cornerRadius: cornerR,
      filletRadius: filletR,
      stackHeightEstimate: stackH,
      imgHeight: Math.round(imgRect.height)
    };
  }

  function createConcaveFilletSvg(rgbColor, filletR = 10) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', String(filletR));
    svg.setAttribute('height', String(filletR));
    svg.setAttribute('viewBox', `0 0 ${filletR} ${filletR}`);
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', `M 0 0 L ${filletR} 0 L ${filletR} ${filletR} A ${filletR} ${filletR} 0 0 0 0 0 Z`);
    path.setAttribute('fill', rgbColor);
    svg.appendChild(path);
    svg.style.setProperty('display', 'block', 'important');
    svg.style.setProperty('width', `${filletR}px`, 'important');
    svg.style.setProperty('height', `${filletR}px`, 'important');
    svg.style.setProperty('pointer-events', 'none', 'important');
    return svg;
  }

  function createCornerDockedBadgeElement(badgeEntries, fallbackColor, layout, visibleNow) {
    const filletR = layout.filletRadius || 10;
    const cornerR = Math.max(0, layout.cornerRadius || 0);
    const defaultBottomLeftR = Math.min(11, Math.max(8, cornerR || 10));

    // Pre-sort longest text first (tie-break higher confidence score)
    const sortedEntries = badgeEntries.slice().sort((a, b) => {
      const lenDiff = formatBadgeText(b).length - formatBadgeText(a).length;
      if (lenDiff !== 0) return lenDiff;
      return (b.score || 0) - (a.score || 0);
    });

    const dock = document.createElement('div');
    dock.className = 'ai-badge-dock';
    dock.style.setProperty('position', 'absolute', 'important');
    dock.style.setProperty('top', `${layout.topOffset}px`, 'important');
    dock.style.setProperty('right', `${layout.rightOffset}px`, 'important');
    dock.style.setProperty('z-index', '2147483640', 'important');
    dock.style.setProperty('display', 'flex', 'important');
    dock.style.setProperty('flex-direction', 'column', 'important');
    dock.style.setProperty('align-items', 'flex-end', 'important');
    dock.style.setProperty('pointer-events', 'none', 'important');
    dock.style.setProperty('margin', '0', 'important');
    dock.style.setProperty('padding', '0', 'important');
    dock.style.setProperty('border', '0', 'important');
    dock.style.setProperty('box-sizing', 'border-box', 'important');
    dock.style.setProperty('opacity', visibleNow ? '0.94' : '0', 'important');
    dock.style.setProperty('transition', 'opacity 0.2s ease', 'important');

    const stack = document.createElement('div');
    stack.className = 'ai-badge-dock-stack';
    stack.style.setProperty('position', 'relative', 'important');
    stack.style.setProperty('display', 'flex', 'important');
    stack.style.setProperty('flex-direction', 'column', 'important');
    stack.style.setProperty('align-items', 'flex-end', 'important');
    stack.style.setProperty('gap', '0', 'important');
    stack.style.setProperty('overflow', 'visible', 'important');
    stack.style.setProperty('margin', '0', 'important');
    stack.style.setProperty('padding', '0', 'important');
    stack.style.setProperty('border', '0', 'important');
    stack.style.setProperty('box-sizing', 'border-box', 'important');

    const singleMinHeight = (sortedEntries.length === 1 && cornerR > 25 && layout.imgHeight >= cornerR + 30)
      ? Math.min(34, cornerR)
      : 0;

    const rows = sortedEntries.map((entry) => {
      const rgb = hexToRgb(entry.color || fallbackColor) || { r: 255, g: 0, b: 100 };
      const bg = `rgb(${rgb.r}, ${rgb.g}, ${rgb.b})`;

      const row = document.createElement('div');
      row.className = 'ai-badge-dock-row';
      row.style.setProperty('position', 'relative', 'important');
      row.style.setProperty('display', 'flex', 'important');
      row.style.setProperty('align-items', 'stretch', 'important');
      row.style.setProperty('justify-content', 'flex-end', 'important');
      row.style.setProperty('width', 'fit-content', 'important');
      row.style.setProperty('margin', '0', 'important');
      row.style.setProperty('padding', '0', 'important');
      row.style.setProperty('border', '0', 'important');
      row.style.setProperty('box-sizing', 'border-box', 'important');

      const badge = document.createElement('span');
      badge.className = 'ai-badge ai-badge-dock-item';
      badge.textContent = formatBadgeText(entry);
      badge.style.setProperty('display', 'flex', 'important');
      badge.style.setProperty('align-items', 'center', 'important');
      badge.style.setProperty('justify-content', 'flex-end', 'important');
      badge.style.setProperty('margin', '0', 'important');
      badge.style.setProperty('padding', sortedEntries.length === 1 ? '4px 10px' : '3.5px 10px', 'important');
      if (singleMinHeight > 0) {
        badge.style.setProperty('min-height', `${singleMinHeight}px`, 'important');
      }
      badge.style.setProperty('color', '#fff', 'important');
      badge.style.setProperty('font-size', '12px', 'important');
      badge.style.setProperty('font-weight', '700', 'important');
      badge.style.setProperty('line-height', '1.35', 'important');
      badge.style.setProperty('border', '0', 'important');
      badge.style.setProperty('background', bg, 'important');
      badge.style.setProperty('cursor', 'pointer', 'important');
      badge.style.setProperty('user-select', 'none', 'important');
      badge.style.setProperty('white-space', 'nowrap', 'important');
      badge.style.setProperty('box-sizing', 'border-box', 'important');
      badge.style.setProperty('pointer-events', 'auto', 'important');
      badge.style.setProperty('opacity', '1', 'important');
      badge.style.setProperty('visibility', 'visible', 'important');

      row.appendChild(badge);
      stack.appendChild(row);
      return { row, badge, bg, entry };
    });

    dock.appendChild(stack);

    const applySteppedCurvature = () => {
      // Measure actual rendered widths (falling back to text-width estimate if unmounted/mocked)
      rows.forEach((item) => {
        let w = 0;
        if (typeof item.badge.getBoundingClientRect === 'function') {
          const br = item.badge.getBoundingClientRect();
          if (br && br.width > 0) w = br.width;
        }
        item.measuredWidth = w > 0 ? w : (item.badge.textContent.length * 7.4 + 20);
      });

      // Strictly keep widest badges higher than narrower ones
      rows.sort((a, b) => {
        const wDiff = b.measuredWidth - a.measuredWidth;
        if (Math.abs(wDiff) > 0.5) return wDiff;
        return (b.entry.score || 0) - (a.entry.score || 0);
      });

      // Re-append rows in widest-to-narrowest order and remove any stale fillets
      rows.forEach((item) => {
        Array.from(item.row.children).forEach((ch) => {
          if (ch !== item.badge) ch.remove();
        });
        stack.appendChild(item.row);
      });

      rows.forEach((item, idx) => {
        const isFirst = idx === 0;
        const isLast = idx === rows.length - 1;
        const prevItem = idx > 0 ? rows[idx - 1] : null;
        const nextItem = !isLast ? rows[idx + 1] : null;

        const deltaBelow = nextItem ? Math.max(0, item.measuredWidth - nextItem.measuredWidth) : 999;
        // Top tag always curves away at bottom-left cleanly (unless nearly identical width leaves <4px step)
        let blRadius = defaultBottomLeftR;
        if (!isLast) {
          if (deltaBelow < 4) {
            blRadius = 0;
          } else if (deltaBelow < defaultBottomLeftR + 6) {
            blRadius = Math.max(4, Math.round(deltaBelow * 0.55));
          }
        }

        const trRadius = isFirst ? cornerR : 0;
        item.badge.style.setProperty('border-top-left-radius', '0', 'important');
        item.badge.style.setProperty('border-top-right-radius', `${trRadius}px`, 'important');
        item.badge.style.setProperty('border-bottom-right-radius', '0', 'important');
        item.badge.style.setProperty('border-bottom-left-radius', `${blRadius}px`, 'important');

        if (prevItem && item.bg === prevItem.bg) {
          item.badge.style.setProperty('border-top', '1px solid rgba(255, 255, 255, 0.24)', 'important');
        } else {
          item.badge.style.removeProperty('border-top');
        }

        if (isFirst) {
          const tlFillet = createConcaveFilletSvg(item.bg, filletR);
          tlFillet.setAttribute('class', 'ai-badge-dock-fillet-tl');
          tlFillet.style.setProperty('position', 'absolute', 'important');
          tlFillet.style.setProperty('top', '0', 'important');
          tlFillet.style.setProperty('right', 'calc(100% - 0.5px)', 'important');
          item.row.appendChild(tlFillet);
        } else if (prevItem) {
          const deltaAbove = Math.max(0, prevItem.measuredWidth - item.measuredWidth);
          const prevBlRadius = parseFloat(prevItem.badge.style.getPropertyValue('border-bottom-left-radius') || '0') || 0;
          const availForFillet = Math.max(0, deltaAbove - prevBlRadius);
          const stepFilletR = Math.min(filletR, Math.floor(availForFillet));
          if (stepFilletR >= 3) {
            const stepFillet = createConcaveFilletSvg(item.bg, stepFilletR);
            stepFillet.setAttribute('class', 'ai-badge-dock-fillet-tl');
            stepFillet.style.setProperty('position', 'absolute', 'important');
            stepFillet.style.setProperty('top', '0', 'important');
            stepFillet.style.setProperty('right', 'calc(100% - 0.5px)', 'important');
            item.row.appendChild(stepFillet);
          }
        }

        if (isLast && cornerR <= Math.max(layout.stackHeightEstimate, singleMinHeight)) {
          const brFillet = createConcaveFilletSvg(item.bg, filletR);
          brFillet.setAttribute('class', 'ai-badge-dock-fillet-br');
          brFillet.style.setProperty('position', 'absolute', 'important');
          brFillet.style.setProperty('top', 'calc(100% - 0.5px)', 'important');
          brFillet.style.setProperty('right', '0', 'important');
          item.row.appendChild(brFillet);
        }
      });
    };

    applySteppedCurvature();
    return {
      dock,
      itemBadges: rows.map((r) => r.badge),
      finalizeLayout: applySteppedCurvature
    };
  }

  function createImageBadgeElement(entry, index, fallbackColor) {
    const badge = document.createElement('span');
    badge.className = 'ai-badge';
    badge.style.setProperty('position', 'absolute', 'important');
    badge.style.setProperty('top', `${6 + (index * 28)}px`, 'important');
    badge.style.setProperty('right', '6px', 'important');
    badge.style.setProperty('padding', '4px 6px', 'important');
    badge.style.setProperty('color', '#fff', 'important');
    badge.style.setProperty('font-size', '12px', 'important');
    badge.style.setProperty('font-weight', '700', 'important');
    badge.style.setProperty('line-height', '1.25', 'important');
    badge.style.setProperty('border-radius', '4px', 'important');
    badge.style.setProperty('z-index', String(2147483640 - index), 'important');
    badge.style.setProperty('cursor', 'pointer', 'important');
    badge.style.setProperty('user-select', 'none', 'important');
    badge.style.setProperty('opacity', '1', 'important');
    badge.style.setProperty('visibility', 'visible', 'important');
    badge.style.setProperty('transition', 'opacity 0.2s ease', 'important');
    badge.style.setProperty('display', 'inline-block', 'important');
    badge.style.setProperty('white-space', 'nowrap', 'important');
    badge.style.setProperty('box-sizing', 'border-box', 'important');
    badge.style.setProperty('pointer-events', 'auto', 'important');
    badge.textContent = formatBadgeText(entry);
    const badgeRgb = hexToRgb(entry.color || fallbackColor) || { r: 255, g: 0, b: 100 };
    badge.style.setProperty('background', `rgba(${badgeRgb.r}, ${badgeRgb.g}, ${badgeRgb.b}, 0.9)`, 'important');
    return badge;
  }

  function getImageBadgeLabel(element, fallback = 'tag') {
    const badgeIds = getImageBadgeIds(element);
    if (!badgeIds.length) return fallback;
    const badge = document.getElementById(badgeIds[0]);
    if (!badge || !badge.textContent) return fallback;
    const match = badge.textContent.match(/^(.+?)\s+\d+%$/);
    return match ? match[1] : badge.textContent.split(' ')[0];
  }

  function buildPreviewMatchFromEnsemble(ensemble, availableClassifiers = [], score = 0.85) {
    const classifierIds = Array.isArray(ensemble.classifiers) ? ensemble.classifiers : [];
    const ensembleLabel = typeof ensemble.name === 'string' && ensemble.name.trim()
      ? ensemble.name.trim()
      : 'AI generated';

    if (classifierIds.length === 1) {
      const classifierId = classifierIds[0];
      const model = findClassifierModel(availableClassifiers, classifierId);
      const tagLabel = getClassifierBadgeLabel(model);
      return [{
        cfg: ensemble,
        score,
        displayLabel: tagLabel,
        classifiers: {
          [classifierId]: {
            score,
            label: tagLabel
          }
        }
      }];
    }

    const classifierDetails = {};
    classifierIds.forEach((classifierId) => {
      const model = findClassifierModel(availableClassifiers, classifierId);
      classifierDetails[classifierId] = {
        score,
        label: getClassifierBadgeLabel(model)
      };
    });

    return [{
      cfg: ensemble,
      score,
      displayLabel: ensembleLabel,
      classifiers: classifierDetails
    }];
  }

  function applyPreviewFromEnsemble(element, ensemble, settings = {}, availableClassifiers = []) {
    if (!element || !ensemble) return;
    const matched = buildPreviewMatchFromEnsemble(ensemble, availableClassifiers);
    const modality = ensemble.modality || 'image';

    if (modality === 'image') {
      applyImageMatchedStyles(element, matched, settings, { preview: true });
      return;
    }

    applyTextMatchedStyles(element, matched, settings, {
      preview: true,
      onMouseLeave: () => applyPreviewFromEnsemble(element, ensemble, settings, availableClassifiers)
    });
  }

  function getReplacementUrl(element) {
    return elementReplacementUrls.get(element) || '';
  }

  global.FVFVisualEffects = {
    computeBorderWidth,
    hexToRgb,
    rgbToHex,
    averageColors,
    resolveCombinedMode,
    getOverlayContainer,
    getImageBadgeIds,
    getImageBadgeLabel,
    setImageBadgeOpacity,
    showImageAi,
    hideImageAi,
    clearImageStyles,
    clearTextStyles,
    applyImageInteractionState,
    applyTextInteractionState,
    applyImageMatchedStyles,
    applyTextMatchedStyles,
    buildPreviewMatchFromEnsemble,
    applyPreviewFromEnsemble,
    getReplacementUrl,
    hasVisibleBackdropLayer,
    getImageForVisualSurface
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
