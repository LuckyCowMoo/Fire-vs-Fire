// Immediately restore the last known native host state to prevent flash of wrong status or layout lag
(function() {
  try {
    const cached = localStorage.getItem('fvf_last_host_connected');
    const applyState = (isConnected) => {
      const runStateEl = document.getElementById('run-state');
      const runStateTextEl = document.getElementById('run-state-text');
      const calloutEl = document.getElementById('host-disconnected-callout');
      if (runStateEl && runStateTextEl) {
        if (!isConnected) {
          runStateEl.className = 'run-state disconnected';
          runStateTextEl.textContent = 'Native Host Disconnected';
        } else {
          runStateEl.className = 'run-state idle';
          runStateTextEl.textContent = 'Connected \u2014 Idle';
          if (calloutEl) calloutEl.hidden = true;
        }
      }
    };

    if (cached !== null) {
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => applyState(cached === 'true'), { once: true });
      } else {
        applyState(cached === 'true');
      }
    }

    const ext = typeof browser !== 'undefined' ? browser : chrome;
    if (ext && ext.storage && ext.storage.local && ext.storage.local.get) {
      ext.storage.local.get(['fvf_last_host_connected']).then((res) => {
        if (typeof res?.fvf_last_host_connected === 'boolean') {
          const isConn = res.fvf_last_host_connected;
          const nextVal = String(isConn);
          if (localStorage.getItem('fvf_last_host_connected') !== nextVal) {
            localStorage.setItem('fvf_last_host_connected', nextVal);
            applyState(isConn);
          }
        }
      }).catch(() => {});
    }
  } catch (_) {}
})();
