'use strict';

const { test, expect } = require('@playwright/test');
const { openApp, readState } = require('./helpers');

// Esta prueba cubre ERR-LOG-09: en la base (sin feat/storage) persistData() lanza
// ReferenceError (isProcessingRemoteUpdate) y nada se guarda tras recargar.
test.describe('Persistencia tras recargar', () => {
  test('una nota y un evento creados sobreviven a recargar la página', async ({ page }) => {
    const noteTitle = 'Nota E2E ' + Date.now();
    const eventTitle = 'Evento E2E ' + Date.now();

    const { pageErrors, consoleErrors } = await openApp(page);

    // --- Nota (desde el tablero, disponible en escritorio y móvil) ---
    await page.locator('#dash-btn-new-note').click();
    await expect(page.locator('#note-editor-modal')).toBeVisible();
    await page.locator('#note-editor-input-title').fill(noteTitle);
    await page.locator('#note-editor-input-body').fill('Contenido de prueba automatizada');
    await page.locator('#note-editor-save-btn').click();
    await expect(page.locator('#note-editor-modal')).toBeHidden();

    // --- Evento ---
    await page.locator('#dash-btn-new-event').click();
    await expect(page.locator('#modal-ev-title')).toBeVisible();
    await page.locator('#modal-ev-title').fill(eventTitle);
    await page.locator('#modal-save-btn').click();
    await expect(page.locator('#modal-ev-title')).toBeHidden();

    // Margen para el guardado asíncrono y detección explícita del ReferenceError.
    await page.waitForTimeout(800);
    const refErrors = pageErrors.concat(consoleErrors).filter((m) => /isProcessingRemoteUpdate|ReferenceError|not defined/i.test(m));
    expect(refErrors, `persistData lanzó: ${refErrors.join(' | ')}`).toEqual([]);

    await page.reload({ waitUntil: 'load' });

    const state = await readState(page);
    expect(state, 'window.pastoral.getData() debe devolver datos').toBeTruthy();
    expect((state.notes || []).some((n) => n.title === noteTitle), 'la nota debe persistir').toBe(true);
    expect((state.events || []).some((e) => e.title === eventTitle), 'el evento debe persistir').toBe(true);
  });
});
