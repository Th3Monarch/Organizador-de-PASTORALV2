'use strict';

const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default || require('@axe-core/playwright');
const { openApp } = require('./helpers');

// Violaciones críticas ya conocidas (deuda reportada, no regresiones): { id, targetPrefix }.
// Cualquier violación crítica que no esté en axe-known-critical.json hace fallar la prueba.
const KNOWN = JSON.parse(fs.readFileSync(path.join(__dirname, 'axe-known-critical.json'), 'utf8'));
const isKnown = (id, target) => KNOWN.some((k) => k.id === id && target.startsWith(k.targetPrefix));

// Falla solo ante violaciones 'critical' nuevas. Todas las violaciones se guardan como
// baseline JSON (tests/e2e/axe-baseline.<proyecto>.json) para seguimiento en revisiones.
test.describe('Accesibilidad (axe)', () => {
  test('sin violaciones críticas nuevas en el tablero', async ({ page }, testInfo) => {
    await openApp(page);
    await page.waitForTimeout(500);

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

    const unexpected = [];
    for (const v of results.violations.filter((x) => x.impact === 'critical')) {
      const fresh = v.nodes.map((n) => n.target.join(' ')).filter((t) => !isKnown(v.id, t));
      if (fresh.length) unexpected.push({ id: v.id, help: v.help, targets: fresh.slice(0, 5) });
    }
    expect(unexpected, `Violaciones críticas nuevas: ${JSON.stringify(unexpected, null, 2)}`).toEqual([]);
  });
});
