'use strict';

/**
 * tests/prod-unify.test.js
 * Pruebas autónomas para unificación Desktop/PWA (IMP-PROD-01) y limpieza de package.json (IMP-FIX-22).
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { execFileSync, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const { syncOrCheck, CANONICAL_SOURCES, SHARED_MODULE_NAMES } = require(path.join(ROOT, 'scripts/sync-shared.js'));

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

test('1. scripts/sync-shared.js --check pasa con código 0 y detecta deriva cuando existe', () => {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/sync-shared.js'), '--check'], { stdio: 'pipe', cwd: ROOT });

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pastoral-sync-test-'));
  try {
    for (const entry of CANONICAL_SOURCES) {
      const srcAbs = path.join(tmpRoot, entry.source);
      fs.mkdirSync(path.dirname(srcAbs), { recursive: true });
      fs.writeFileSync(srcAbs, `// ${entry.source}\n`, 'utf8');
      for (const target of entry.targets) {
        const tAbs = path.join(tmpRoot, target);
        fs.mkdirSync(path.dirname(tAbs), { recursive: true });
        fs.writeFileSync(tAbs, `// ${entry.source}\n`, 'utf8');
      }
    }
    for (const mod of SHARED_MODULE_NAMES) {
      const rAbs = path.join(tmpRoot, 'renderer', mod);
      const pAbs = path.join(tmpRoot, 'web/app', mod);
      fs.mkdirSync(path.dirname(rAbs), { recursive: true });
      fs.mkdirSync(path.dirname(pAbs), { recursive: true });
      fs.writeFileSync(rAbs, `// ${mod}\n`, 'utf8');
      fs.writeFileSync(pAbs, `// ${mod}\n`, 'utf8');
    }

    assert.strictEqual(syncOrCheck({ rootDir: tmpRoot, checkOnly: true }).ok, true);

    // Introducir deriva en renderer/app-core.js y en un módulo compartido
    fs.writeFileSync(path.join(tmpRoot, 'renderer/app-core.js'), '// DRIFT\n', 'utf8');
    fs.writeFileSync(path.join(tmpRoot, 'renderer/markdown.js'), '// DRIFT MD\n', 'utf8');
    const driftedRes = syncOrCheck({ rootDir: tmpRoot, checkOnly: true });
    assert.strictEqual(driftedRes.ok, false);
    assert(driftedRes.drifted.length >= 2);

    // Verificar CLI real con código != 0 ante deriva
    const scriptCopy = path.join(tmpRoot, 'scripts/sync-shared.js');
    fs.mkdirSync(path.dirname(scriptCopy), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'scripts/sync-shared.js'), scriptCopy);
    const proc = spawnSync(process.execPath, [scriptCopy, '--check'], { cwd: tmpRoot, encoding: 'utf8' });
    assert.notStrictEqual(proc.status, 0, '--check debe salir con código distinto de 0 ante deriva');

    // Reparar ejecutando sync y re-verificar
    const fixedRes = syncOrCheck({ rootDir: tmpRoot, checkOnly: false });
    assert.strictEqual(fixedRes.ok, true);
    assert.strictEqual(syncOrCheck({ rootDir: tmpRoot, checkOnly: true }).ok, true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('2. Bootstraps finos <= 25 líneas definen window.__PASTORAL_PLATFORM__', () => {
  const cases = [
    ['renderer/app.js', 'desktop'],
    ['web/app/app.js', 'pwa']
  ];
  for (const [rel, expectedPlatform] of cases) {
    const src = read(rel);
    const lines = src.trimEnd().split(/\r?\n/);
    assert(lines.length <= 25, `${rel} debe tener <= 25 líneas (tiene ${lines.length})`);
    assert(src.includes(`'${expectedPlatform}'`), `${rel} debe definir plataforma '${expectedPlatform}'`);

    const sandbox = { window: {}, document: { documentElement: { dataset: {} } } };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(src, sandbox);
    assert.strictEqual(sandbox.__PASTORAL_PLATFORM__, expectedPlatform, `${rel} debe establecer window.__PASTORAL_PLATFORM__`);
  }
});

test('3. Carga ordenada de styles-base.css -> styles.css y app-core.js -> app.js en ambos index.html y sw.js', () => {
  const deskHtml = read('renderer/index.html');
  assert(deskHtml.indexOf('href="styles-base.css"') !== -1);
  assert(deskHtml.indexOf('href="styles.css"') !== -1);
  assert(deskHtml.indexOf('href="styles-base.css"') < deskHtml.indexOf('href="styles.css"'), 'Desktop debe cargar styles-base.css antes de styles.css');
  assert(deskHtml.indexOf('src="app-core.js"') !== -1);
  assert(deskHtml.indexOf('src="app.js"') !== -1);
  assert(deskHtml.indexOf('src="app-core.js"') < deskHtml.indexOf('src="app.js"'), 'Desktop debe cargar app-core.js antes de app.js');

  const pwaHtml = read('web/app/index.html');
  assert(pwaHtml.indexOf('href="styles-base.css?v=2.7.0"') !== -1);
  assert(pwaHtml.indexOf('href="styles.css?v=2.7.0"') !== -1);
  assert(pwaHtml.indexOf('href="styles-base.css?v=2.7.0"') < pwaHtml.indexOf('href="styles.css?v=2.7.0"'), 'PWA debe cargar styles-base.css antes de styles.css');
  assert(pwaHtml.indexOf('src="app-core.js?v=2.7.0"') !== -1);
  assert(pwaHtml.indexOf('src="app.js?v=2.7.0"') !== -1);
  assert(pwaHtml.indexOf('src="app-core.js?v=2.7.0"') < pwaHtml.indexOf('src="app.js?v=2.7.0"'), 'PWA debe cargar app-core.js antes de app.js');

  const sw = read('web/app/sw.js');
  for (const asset of ['./styles-base.css?v=2.7.0', './styles.css?v=2.7.0', './app-core.js?v=2.7.0', './app.js?v=2.7.0']) {
    assert(sw.includes(`'${asset}'`), `sw.js debe precachear ${asset}`);
  }
});

test('4. renderer/index.html sincroniza UI v2.7.0 sin barras móviles exclusivas de PWA', () => {
  const deskHtml = read('renderer/index.html');
  const required = [
    'settings-card-custom-celebrations',
    'custom-liturgical-templates-container',
    'btn-export-diagnostics',
    'chat-pdf-progress',
    'sidebar-cloud-sync-badge',
    'role="dialog"',
    'aria-modal="true"',
    'src="song-data.js"',
    'src="liturgical-templates.js"',
    'src="pastoral-docx.js"',
    'src="pastoral-chat-extract.js"',
    'src="pastoral-logger.js"',
    'src="app-core.js"'
  ];
  for (const token of required) {
    assert(deskHtml.includes(token), `renderer/index.html debe incluir ${token}`);
  }
  const forbidden = [
    'mobile-top-bar',
    'ios-mobile-bottom-nav',
    'pwa-install-banner',
    'pastoral-pwa-adapter.js',
    'pastoral-idb-store.js'
  ];
  for (const token of forbidden) {
    assert(!deskHtml.includes(token), `renderer/index.html NO debe incluir ${token}`);
  }
});

test('5. CSS separado limpiamente (PWA móvil en web/app/styles.css, Desktop mínimo en renderer/styles.css) y cero lookbehinds', () => {
  const pwaCss = read('web/app/styles.css');
  assert(pwaCss.includes('.mobile-top-bar'));
  assert(pwaCss.includes('.ios-mobile-bottom-nav'));
  assert(pwaCss.includes('.ios-pwa-install-banner'));
  assert(pwaCss.includes('safe-area-inset-bottom'));
  assert(!pwaCss.includes('.projector-overlay'), 'web/app/styles.css no debe duplicar reglas base compartidas');

  const deskCss = read('renderer/styles.css');
  assert(!deskCss.includes('.mobile-top-bar') && !deskCss.includes('.ios-mobile-bottom-nav'));
  assert(!/user-select\s*:\s*none/i.test(deskCss));
  assert(deskCss.split(/\r?\n/).length <= 30, 'renderer/styles.css debe ser un override mínimo');

  for (const rel of ['shared/app-core.js', 'renderer/app-core.js', 'web/app/app-core.js', 'renderer/app.js', 'web/app/app.js']) {
    const src = read(rel);
    assert(!/\(\?<[=!]/.test(src), `${rel} no debe usar regex lookbehind (Safari iOS)`);
  }
});

test('6. package.json sin firebase sin usar, scripts sync/check y eslint.config.js cubre shared/ y scripts/', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.strictEqual(pkg.scripts['sync:shared'], 'node scripts/sync-shared.js');
  assert.strictEqual(pkg.scripts['check:shared'], 'node scripts/sync-shared.js --check');
  assert(!pkg.dependencies || !pkg.dependencies.firebase, 'firebase sin usar debe eliminarse de package.json');

  const lock = JSON.parse(read('package-lock.json'));
  const rootDeps = lock.packages?.['']?.dependencies || {};
  assert(!rootDeps.firebase, 'package-lock.json no debe conservar dependencia raíz firebase');

  const eslintCfg = require(path.join(ROOT, 'eslint.config.js'));
  const browserBlock = eslintCfg.find((c) => Array.isArray(c.files) && c.files.includes('web/app/**/*.js'));
  const nodeBlock = eslintCfg.find((c) => Array.isArray(c.files) && c.files.includes('main.js'));
  assert(browserBlock.files.includes('shared/**/*.js'), 'eslint.config.js debe cubrir shared/**/*.js');
  assert(nodeBlock.files.includes('scripts/**/*.js'), 'eslint.config.js debe cubrir scripts/**/*.js');
});

test('7. shared/app-core.js protege pushState en Desktop y banner PWA solo en PWA', () => {
  const core = read('shared/app-core.js');
  assert(core.includes("window.__PASTORAL_PLATFORM__ === 'desktop'"), 'shared/app-core.js debe diferenciar Desktop al llamar pushState tras saveData');
  assert(core.includes("window.__PASTORAL_PLATFORM__ !== 'desktop'"), 'shared/app-core.js debe activar rutas/banner PWA solo fuera de Desktop');
});

if (failed > 0) {
  console.error(`${failed} prueba(s) de unify fallaron`);
  process.exit(1);
}
console.log('prod-unify: OK');
