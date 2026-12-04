/**
 * app.js - Bootstrap fino de plataforma Web / PWA
 */
'use strict';

window.__PASTORAL_PLATFORM__ = 'pwa';
if (typeof document !== 'undefined' && document.documentElement) {
  document.documentElement.dataset.pastoralPlatform = 'pwa';
}
