/**
 * app.js - Bootstrap fino de plataforma Desktop (Electron)
 */
'use strict';

window.__PASTORAL_PLATFORM__ = 'desktop';
if (typeof document !== 'undefined' && document.documentElement) {
  document.documentElement.dataset.pastoralPlatform = 'desktop';
}
