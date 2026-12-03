/**
 * Shared ensemble defaults and weight helpers.
 */
(function initEnsembles(global) {
  'use strict';

  function normalizeEnsembleWeight(value) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric) || numeric < 0) return 1;
    return numeric;
  }

  function buildDefaultEnsembles(settings = {}) {
    const imageColor = settings.borderColor || '#FF2E54';
    const textColor = '#38BDF8';
    return [
      {
        id: 'auto_image_fvf_heimdall04_b',
        name: 'AI generated',
        modality: 'image',
        enabled: true,
        threshold: settings.imageAiThreshold ?? 0.75,
        priority: 5,
        classifiers: ['fvf_heimdall04_b'],
        weights: null,
        styles: {
          image: {
            applyBlur: true,
            blurAmount: settings.blurAmount ?? 3,
            applyBorder: false,
            borderMultiplier: settings.borderMultiplier ?? 1,
            borderColor: imageColor,
            applyBadge: true,
            blurMode: 'hover',
            borderMode: 'off',
            badgeMode: 'always'
          }
        }
      },
      {
        id: 'ai_text',
        name: 'AI text',
        modality: 'text',
        enabled: true,
        threshold: settings.textAiThreshold ?? 0.75,
        priority: 5,
        classifiers: ['fvf_mimir_02'],
        weights: null,
        styles: {
          text: {
            applyBlur: true,
            blurAmount: settings.textBlurAmount ?? 2,
            applyStrikethrough: settings.textStrikethroughEnabled ?? true,
            strikethroughColor: textColor,
            applyUnderline: false,
            underlineColor: textColor,
            applyHighlight: false,
            highlightColor: '#fff3a1'
          }
        }
      }
    ];
  }

  global.FVFEnsembles = {
    buildDefaultEnsembles,
    normalizeEnsembleWeight
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
