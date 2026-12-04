'use strict';

const { test, expect } = require('@playwright/test');
const { openApp } = require('./helpers');

test.describe('Carga de la PWA', () => {
  test('/app/ carga sin errores de consola ni excepciones', async ({ page }) => {
    const { consoleErrors, pageErrors } = await openApp(page);
    await expect(page.locator('body')).toHaveClass(/theme-/);
    await expect(page.locator('#view-dashboard')).toBeAttached();
    await page.waitForTimeout(500);

    // Los fallos de red de recursos externos bloqueados a propósito no cuentan.
    const relevant = consoleErrors.filter((m) => !/Failed to load resource|net::ERR_/i.test(m));
    expect(pageErrors, `Excepciones de página: ${pageErrors.join(' | ')}`).toEqual([]);
    expect(relevant, `Errores de consola: ${relevant.join(' | ')}`).toEqual([]);
  });
});
