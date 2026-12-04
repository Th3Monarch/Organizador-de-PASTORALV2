'use strict';

/**
 * Utilidades compartidas por los specs E2E.
 * Los recursos externos (Firebase SDK, CDN) se sustituyen por scripts vacíos para
 * que las pruebas sean deterministas y no dependan de la red.
 */

async function openApp(page, options = {}) {
  const consoleErrors = [];
  const pageErrors = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(String(err && err.message ? err.message : err)));

  if (!options.keepExternal) {
    await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (route) => {
      const url = route.request().url();
      if (/\.js(\?|$)/.test(url)) {
        return route.fulfill({ status: 200, contentType: 'text/javascript', body: '' });
      }
      return route.abort();
    });
  }

  await page.goto('/app/', { waitUntil: 'load' });
  await dismissWelcome(page);
  return { consoleErrors, pageErrors };
}

async function dismissWelcome(page) {
  const btn = page.locator('#welcome-continue-btn');
  try {
    await btn.waitFor({ state: 'visible', timeout: 3000 });
    await btn.click();
  } catch (_) {
    // La pantalla de bienvenida es opcional.
  }
}

async function readState(page) {
  return page.evaluate(async () => {
    if (!window.pastoral || typeof window.pastoral.getData !== 'function') return null;
    return window.pastoral.getData();
  });
}

module.exports = { openApp, dismissWelcome, readState };
