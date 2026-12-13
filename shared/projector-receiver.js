/**
 * projector-receiver.js
 * Pantalla receptora dedicada del Proyector de Asamblea (Segunda Pantalla Electron / PWA).
 * Recibe el estado en tiempo real vía IPC (`window.pastoral.projector.onState`) y `BroadcastChannel`.
 */
(function (global) {
  'use strict';

  const CHANNEL_NAME = 'pastoral-projector-v1';

  function escapeHtml(text) {
    return String(text || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function renderPlainLyricsHtml(lines) {
    if (!Array.isArray(lines) || lines.length === 0) return '';
    return lines.map((entry) => {
      if (!entry || entry.type === 'empty') {
        return '<div class="ext-proj-spacer"></div>';
      }
      if (entry.type === 'section') {
        return `<div class="ext-proj-section">${escapeHtml(entry.text)}</div>`;
      }
      return `<div class="ext-proj-line">${escapeHtml(entry.text)}</div>`;
    }).join('');
  }

  function initProjectorReceiver() {
    if (typeof document === 'undefined') return null;

    const headerEl = document.getElementById('ext-proj-header');
    const roleEl = document.getElementById('ext-proj-role');
    const titleEl = document.getElementById('ext-proj-title');
    const waitingEl = document.getElementById('ext-proj-waiting');
    const stageEl = document.getElementById('ext-proj-stage');
    const canvasEl = document.getElementById('ext-proj-canvas');
    const blackoutEl = document.getElementById('ext-proj-blackout');
    const fullscreenBtn = document.getElementById('ext-proj-fullscreen-btn');

    let lastSeq = -1;
    let lastSongTitle = '';
    let channel = null;

    function applyState(payload) {
      if (!payload || typeof payload !== 'object') return;
      if (payload.type === 'projector-hello') return;

      const seq = Number(payload.seq);
      if (Number.isFinite(seq) && seq >= 0 && seq < lastSeq) {
        return;
      }
      if (Number.isFinite(seq) && seq >= 0) {
        lastSeq = seq;
      }

      if (payload.active === false) {
        lastSongTitle = '';
        if (headerEl) headerEl.hidden = true;
        if (stageEl) stageEl.hidden = true;
        if (waitingEl) waitingEl.hidden = false;
        if (blackoutEl) blackoutEl.hidden = true;
        return;
      }

      if (blackoutEl) {
        blackoutEl.hidden = !payload.blackout;
      }

      if (waitingEl) waitingEl.hidden = true;
      if (headerEl) headerEl.hidden = false;
      if (stageEl) stageEl.hidden = false;

      if (roleEl) {
        const roleText = String(payload.role || '').trim();
        roleEl.textContent = roleText;
        roleEl.hidden = !roleText;
      }
      const nextTitle = String(payload.title || 'Canto Litúrgico');
      const songChanged = nextTitle !== lastSongTitle;
      lastSongTitle = nextTitle;
      if (titleEl) {
        titleEl.textContent = nextTitle;
      }

      const scale = Number.isFinite(Number(payload.fontScale))
        ? Math.max(0.8, Math.min(2.6, Number(payload.fontScale)))
        : 1.45;

      if (canvasEl) {
        canvasEl.style.fontSize = `${(1.35 * scale).toFixed(2)}rem`;
        canvasEl.innerHTML = renderPlainLyricsHtml(payload.lines || []);
        if (songChanged && canvasEl.classList) {
          canvasEl.classList.remove('is-transitioning');
          void canvasEl.offsetWidth;
          canvasEl.classList.add('is-transitioning');
        }
      }

      if (stageEl && Number.isFinite(Number(payload.scrollRatio))) {
        const ratio = Math.max(0, Math.min(1, Number(payload.scrollRatio)));
        const maxScroll = Math.max(0, stageEl.scrollHeight - stageEl.clientHeight);
        stageEl.scrollTop = Math.round(maxScroll * ratio);
      }
    }

    function toggleFullscreen() {
      if (document.fullscreenElement) {
        document.exitFullscreen?.().catch(() => {});
      } else {
        document.documentElement?.requestFullscreen?.().catch(() => {});
      }
    }

    fullscreenBtn?.addEventListener('click', toggleFullscreen);

    document.addEventListener('keydown', (e) => {
      if (!e || e.defaultPrevented) return;
      if (e.key && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        toggleFullscreen();
      }
    });

    if (global.pastoral && global.pastoral.projector && typeof global.pastoral.projector.onState === 'function') {
      global.pastoral.projector.onState(applyState);
    }

    if (typeof global.BroadcastChannel === 'function') {
      try {
        channel = new global.BroadcastChannel(CHANNEL_NAME);
        channel.onmessage = (event) => {
          applyState(event?.data);
        };
        channel.postMessage({ type: 'projector-hello', at: Date.now() });
      } catch (_) {}
    }

    global.addEventListener?.('beforeunload', () => {
      try { channel?.close(); } catch (_) {}
    });

    return { applyState };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { CHANNEL_NAME, renderPlainLyricsHtml, initProjectorReceiver };
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initProjectorReceiver);
    } else {
      initProjectorReceiver();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
