'use strict';

const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default || require('@axe-core/playwright');
const { openApp } = require('./helpers');

// Violaciones permitidas (vacío: 0 excepciones). Cualquier violación critical o serious falla.
const KNOWN = JSON.parse(fs.readFileSync(path.join(__dirname, 'axe-known-critical.json'), 'utf8'));
const isKnown = (id, target) => KNOWN.some((k) => k.id === id && target.startsWith(k.targetPrefix));

test.describe('Accesibilidad (axe WCAG 2.1 AA)', () => {
  test('sin violaciones critical ni serious en el tablero ni en tema oscuro / vistas clave', async ({ page }, testInfo) => {
    await openApp(page);
    await page.waitForTimeout(400);

    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();

    const baseline = results.violations
      .map((v) => ({
        id: v.id,
        impact: v.impact,
        help: v.help,
        nodes: v.nodes.length,
        targets: v.nodes.slice(0, 5).map((n) => n.target.join(' '))
      }))
      .sort((a, b) => a.id.localeCompare(b.id));

    const file = path.join(__dirname, `axe-baseline.${testInfo.project.name}.json`);
    fs.writeFileSync(file, JSON.stringify({ project: testInfo.project.name, violations: baseline }, null, 2) + '\n');

    const blocking = [];
    for (const v of results.violations.filter((x) => x.impact === 'critical' || x.impact === 'serious')) {
      const fresh = v.nodes.map((n) => n.target.join(' ')).filter((t) => !isKnown(v.id, t));
      if (fresh.length) blocking.push({ id: v.id, impact: v.impact, help: v.help, targets: fresh.slice(0, 5) });
    }
    expect(blocking, `Violaciones critical/serious en tablero (claro): ${JSON.stringify(blocking, null, 2)}`).toEqual([]);

    // Verificar vistas clave en tema claro y tablero en tema oscuro
    for (const viewName of ['tasks', 'events', 'songbook', 'settings']) {
      await page.evaluate((vn) => {
        document.querySelector(`.nav-item[data-view="${vn}"]`)?.click();
      }, viewName);
      await page.waitForTimeout(150);
      const viewRes = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze();
      const viewBlocking = viewRes.violations
        .filter((x) => x.impact === 'critical' || x.impact === 'serious')
        .map((v) => ({ id: v.id, impact: v.impact, targets: v.nodes.slice(0, 5).map((n) => n.target.join(' ')) }));
      expect(viewBlocking, `Violaciones critical/serious en vista ${viewName}: ${JSON.stringify(viewBlocking, null, 2)}`).toEqual([]);
    }

    await page.evaluate(() => {
      document.querySelector('.nav-item[data-view="dashboard"]')?.click();
      document.getElementById('theme-toggle-btn')?.click();
    });
    await page.waitForTimeout(200);
    const darkRes = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    const darkBlocking = darkRes.violations
      .filter((x) => x.impact === 'critical' || x.impact === 'serious')
      .map((v) => ({ id: v.id, impact: v.impact, targets: v.nodes.slice(0, 5).map((n) => n.target.join(' ')) }));
    expect(darkBlocking, `Violaciones critical/serious en tema oscuro: ${JSON.stringify(darkBlocking, null, 2)}`).toEqual([]);
  });

  test('gestión de foco en modales (focus trap, Escape y restauración) y tarjetas con teclado', async ({ page }) => {
    await openApp(page);
    await page.waitForTimeout(300);

    // 1. Activar tarjeta estadística con Enter
    const notesCard = page.locator('.stat-card[data-goto="notes"]');
    await notesCard.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#view-notes')).toHaveClass(/active/);

    // Volver al tablero y abrir modal de nuevo evento con botón disparador
    await page.evaluate(() => document.querySelector('.nav-item[data-view="dashboard"]')?.click());
    const trigger = page.locator('#dash-btn-new-event');
    await trigger.focus();
    await trigger.click();

    const modal = page.locator('#generic-modal');
    await expect(modal).toBeVisible();
    await expect(modal).toHaveAttribute('role', 'dialog');
    await expect(modal).toHaveAttribute('aria-modal', 'true');

    // Esperar a que el foco entre al modal
    await page.waitForFunction(() => {
      const m = document.getElementById('generic-modal');
      return m && m.contains(document.activeElement);
    });

    // Focus trap: múltiples Tab / Shift+Tab deben permanecer dentro del modal
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('Tab');
      const inside = await page.evaluate(() => document.getElementById('generic-modal')?.contains(document.activeElement));
      expect(inside).toBe(true);
    }
    await page.keyboard.press('Shift+Tab');
    const insideShift = await page.evaluate(() => document.getElementById('generic-modal')?.contains(document.activeElement));
    expect(insideShift).toBe(true);

    // Escape cierra el modal y restaura el foco al disparador
    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();
    await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'dash-btn-new-event');

    // Escape también cierra cloud-sync-modal y mass-repertoire-modal
    await page.evaluate(() => {
      const m = document.getElementById('cloud-sync-modal');
      if (m) m.style.display = 'flex';
    });
    await expect(page.locator('#cloud-sync-modal')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#cloud-sync-modal')).toBeHidden();

    await page.evaluate(() => {
      document.getElementById('btn-open-mass-repertoire')?.click();
    });
    await expect(page.locator('#mass-repertoire-modal')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#mass-repertoire-modal')).toBeHidden();
  });
});
