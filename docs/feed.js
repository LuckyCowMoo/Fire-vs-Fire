(function() {
  'use strict';

  const params = new URLSearchParams(window.location.search);
  const themeBtn = document.getElementById('theme-toggle-btn');
  const themeIcon = document.getElementById('theme-icon');
  const postsContainer = document.getElementById('posts-container');
  const btnGridView = document.getElementById('btn-grid-view');
  const btnSingleView = document.getElementById('btn-single-view');

  // View Mode Switcher: 3 Cards Grid vs Single Column Timeline
  if (btnGridView && btnSingleView && postsContainer) {
    btnGridView.addEventListener('click', function() {
      postsContainer.classList.remove('single-column');
      btnGridView.classList.add('active');
      btnSingleView.classList.remove('active');
    });

    btnSingleView.addEventListener('click', function() {
      postsContainer.classList.add('single-column');
      btnSingleView.classList.add('active');
      btnGridView.classList.remove('active');
    });

    // Check if view URL param is set to timeline
    if (params.get('view') === 'timeline' || params.get('view') === 'single') {
      postsContainer.classList.add('single-column');
      btnSingleView.classList.add('active');
      btnGridView.classList.remove('active');
    }
  }

  // Theme Toggle (Dark / Light)
  if (themeBtn) {
    themeBtn.addEventListener('click', function() {
      const html = document.documentElement;
      const current = html.getAttribute('data-theme') || 'dark';
      const next = current === 'dark' ? 'light' : 'dark';
      html.setAttribute('data-theme', next);
      if (next === 'light') {
        themeIcon.textContent = '🌙';
      } else {
        themeIcon.textContent = '☀️';
      }
    });
  }

  // Tabs
  document.querySelectorAll('.tab-btn').forEach(function(btn) {
    btn.addEventListener('click', function() {
      document.querySelectorAll('.tab-btn').forEach(function(b) { b.classList.remove('active'); });
      btn.classList.add('active');
    });
  });

  // Like button toggle
  document.querySelectorAll('.action-btn.like').forEach(function(btn) {
    btn.addEventListener('click', function() {
      const isLiked = btn.classList.toggle('liked');
      const counter = btn.querySelector('.like-counter');
      let count = parseInt(btn.dataset.count || '0', 10);
      if (isLiked) {
        count += 1;
        btn.dataset.count = String(count);
        counter.textContent = formatCount(count);
      } else {
        count = Math.max(0, count - 1);
        btn.dataset.count = String(count);
        counter.textContent = formatCount(count);
      }
    });
  });

  function formatCount(num) {
    if (num >= 1000000) return (num / 1000000).toFixed(1) + 'M';
    if (num >= 1000) return (num / 1000).toFixed(1) + 'K';
    return String(num);
  }

  // Browsers do not inject content_scripts into extension pages.
  // When feed.html is opened from the extension's induction page, load the extension's
  // visual effects and content script directly so the sample feed is classified live.
  if (
    (window.location.protocol === 'chrome-extension:' ||
      window.location.protocol === 'moz-extension:' ||
      window.location.protocol === 'extension:') &&
    !window.__fvfContentLoaded
  ) {
    window.__fvfContentLoaded = true;
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = '../content/content.css';
    document.head.appendChild(css);

    const scripts = [
      '../shared/visualEffects.js',
      '../shared/ensembles.js',
      '../shared/textUtils.js',
      '../content/content.js'
    ];
    const loadNext = (idx) => {
      if (idx >= scripts.length) return;
      const s = document.createElement('script');
      s.src = scripts[idx];
      s.onload = () => loadNext(idx + 1);
      s.onerror = () => loadNext(idx + 1);
      document.body.appendChild(s);
    };
    loadNext(0);
  }
})();
