'use strict';

/**
 * tests/prod-ci.test.js
 * Valida la configuración de calidad automatizada (lint, e2e, CI).
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let failed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}\n    ${err.stack || err.message}`);
  }
}

test('package.json: scripts y devDependencies de calidad', () => {
  const pkg = JSON.parse(read('package.json'));
  for (const s of ['test', 'lint', 'lint:css', 'test:e2e', 'ci']) {
    assert(pkg.scripts[s], `falta el script ${s}`);
  }
  assert.strictEqual(pkg.scripts.test, 'node tests/run-all.js');
  for (const d of ['eslint', 'stylelint', 'stylelint-config-standard', '@playwright/test', '@axe-core/playwright']) {
    assert(pkg.devDependencies[d], `falta devDependency ${d}`);
  }
  assert(fs.existsSync(path.join(ROOT, 'package-lock.json')), 'falta package-lock.json');
  const lock = JSON.parse(read('package-lock.json'));
  assert(lock.packages && lock.packages['node_modules/@playwright/test'], 'package-lock.json sin @playwright/test');
});

test('eslint.config.js: flat config CommonJS válida', () => {
  const cfg = require(path.join(ROOT, 'eslint.config.js'));
  assert(Array.isArray(cfg) && cfg.length >= 3, 'debe exportar un array de configs');
  const browser = cfg.find((c) => c.files && c.files.includes('web/app/**/*.js'));
  assert(browser, 'falta bloque para web/app');
  assert.strictEqual(browser.languageOptions.ecmaVersion, 2022);
  assert.strictEqual(browser.languageOptions.sourceType, 'script');
  assert(browser.languageOptions.globals.window, 'globals de navegador');
  const node = cfg.find((c) => c.files && c.files.includes('main.js'));
  assert(node && node.languageOptions.globals.require, 'globals de node');
});

test('.stylelintrc.json: JSON válido que extiende la config estándar', () => {
  const cfg = JSON.parse(read('.stylelintrc.json'));
  assert.strictEqual(cfg.extends, 'stylelint-config-standard');
});

test('playwright.config.js y servidor estático E2E', () => {
  const cfg = require(path.join(ROOT, 'playwright.config.js'));
  assert.strictEqual(cfg.testDir, './tests/e2e');
  assert(cfg.webServer && /static-server\.js/.test(cfg.webServer.command), 'webServer debe usar static-server.js');
  const names = cfg.projects.map((p) => p.name);
  assert(names.includes('desktop') && names.includes('iphone'), 'proyectos desktop e iphone');
  assert(fs.existsSync(path.join(ROOT, 'tests/e2e/static-server.js')));
  for (const spec of ['load', 'persistence', 'a11y']) {
    assert(fs.existsSync(path.join(ROOT, `tests/e2e/${spec}.spec.js`)), `falta spec ${spec}`);
  }
});

test('ci-release.yml: el job test ejecuta toda la cadena de calidad', () => {
  const yml = read('.github/workflows/ci-release.yml');
  const testJob = yml.slice(yml.indexOf('  test:'), yml.indexOf('  release-windows:'));
  for (const cmd of ['npm ci', 'npm test', 'npm run lint', 'npm run lint:css', 'npx playwright install --with-deps chromium', 'npm run test:e2e']) {
    assert(testJob.includes(cmd), `el job test debe ejecutar: ${cmd}`);
  }
  assert(yml.includes('release-windows:') && yml.includes('npm run dist'), 'job release-windows intacto');
});

if (failed > 0) {
  console.error(`${failed} prueba(s) de CI fallaron`);
  process.exit(1);
}
console.log('prod-ci: OK');
