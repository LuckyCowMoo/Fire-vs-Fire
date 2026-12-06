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
      if (sibling.classList && (sibling.classList.contains('ai-badge') || sibling.classList.contains('fvf-crossfade-ghost'))) {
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
    const w = el.naturalWidth || el.clientWidth || 0;
    const h = el.naturalHeight || el.clientHeight || 0;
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
    getImageBadgeIds(element).forEach((badgeId) => {
      const badge = badgeId ? document.getElementById(badgeId) : null;
      if (badge) badge.remove();
    });
    if (element.dataset) {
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
    const badgeSig = showBadge ? JSON.stringify(badgeEntries) : '';
    const existingBadgeIds = getImageBadgeIds(element);
    const existingBadges = existingBadgeIds
      .map((badgeId) => (badgeId ? document.getElementById(badgeId) : null))
      .filter(Boolean);
    const badgeAlreadyCurrent = Boolean(
      showBadge &&
      targetContainer &&
      element.dataset?.fvfBadgeSig === badgeSig &&
      existingBadges.length === badgeEntries.length &&
      existingBadges.every((b) => b.isConnected && b.parentElement === targetContainer)
    );

    if (badgeAlreadyCurrent) {
      setImageBadgeOpacity(element, badgeVisibleNow ? '1' : '0');
    } else {
      existingBadges.forEach((existingBadge) => existingBadge.remove());
      if (element.dataset) {
        delete element.dataset.badgeIds;
        delete element.dataset.badgeId;
        delete element.dataset.fvfBadgeSig;
      }

      if (showBadge && targetContainer) {
        if (getComputedStyle(targetContainer).position === 'static') {
          targetContainer.style.setProperty('position', 'relative', 'important');
        }

        const badgeIds = [];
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
    const pct = entry.score * 100;
    const pctText = (pct > 0 && pct < 1) ? `${pct.toFixed(1)}%` : `${Math.round(pct)}%`;
    badge.textContent = `${entry.label} ${pctText}`;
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
