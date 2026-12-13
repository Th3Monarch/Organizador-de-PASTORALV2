'use strict';

/**
 * tests/prod-landing.test.js
 * Pruebas unitarias y estructurales de la Landing Web 3D, import-cronograma.js y documentación v2.8.0.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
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

test('web/style.css corrige .btn-nav-cta, contraste AA, canvas pointer-events y navbar móvil', () => {
  const css = read('web/style.css');

  // Sin !important ilegible en .btn-nav-cta
  const navCtaMatch = css.match(/\.btn-nav-cta\s*\{[\s\S]*?\}/);
  assert(navCtaMatch, 'Debe existir regla .btn-nav-cta');
  assert(!/#0f172a\s*!important/i.test(navCtaMatch[0]), '.btn-nav-cta no debe forzar #0f172a !important');
  assert(css.includes('.btn-nav-cta-web'), 'Debe definir .btn-nav-cta-web con alto contraste');
  assert(css.includes('.btn-hero-web'), 'Debe definir .btn-hero-web con alto contraste');

  // Canvas 3D con pointer-events: none
  assert(/#webgl-container[\s\S]*?#webgl-container\s+canvas\s*\{[\s\S]*?pointer-events:\s*none/i.test(css),
    '#webgl-container y #webgl-container canvas deben tener pointer-events: none');

  // Navbar móvil <= 900px evita desbordamiento horizontal
  const media900Idx = css.indexOf('@media (max-width: 900px)');
  assert(media900Idx !== -1, 'Debe existir @media (max-width: 900px)');
  const media900Block = css.slice(media900Idx);
  assert(media900Block.includes('flex-wrap: wrap'), 'Navbar <= 900px debe permitir flex-wrap: wrap');
  assert(media900Block.includes('min-width: 0'), 'Navbar <= 900px debe permitir encoger .nav-brand (min-width: 0)');

  // Contraste claro/oscuro en variables
  assert(css.includes('--primary-text:'), 'Debe definir --primary-text para contraste AA en modo claro y oscuro');
  assert(/body\.theme-light\s*\{[\s\S]*?--text-muted:\s*#475569/i.test(css),
    'Modo claro debe usar --text-muted accesible (#475569)');
});

test('web/index.html corrige logo SVG en modo claro, botones CTA y mantiene CSP estricta', () => {
  const html = read('web/index.html');

  // Logos SVG visibles en ambos temas (sin fill="#f8fafc" fijo)
  const svgMatches = html.match(/<svg class="brand-logo-svg"[\s\S]*?<\/svg>/g) || [];
  assert.strictEqual(svgMatches.length, 2, 'Deben existir 2 logos SVG (navbar y footer)');
  svgMatches.forEach((svg, idx) => {
    assert(!svg.includes('#f8fafc'), `Logo SVG #${idx + 1} no debe fijar fill="#f8fafc"`);
    assert(svg.includes('fill="currentColor"'), `Logo SVG #${idx + 1} debe usar fill="currentColor"`);
  });

  // Botón Web & iOS usa clase accesible sin inline style
  assert(html.includes('class="btn btn-nav-cta btn-nav-cta-web"'), 'Botón navbar Web & iOS debe usar .btn-nav-cta-web');
  assert(html.includes('aria-controls="nav-links"'), 'Botón hamburguesa debe declarar aria-controls="nav-links"');
  assert(html.includes('v2.8.0') && html.includes('Organizador.Pastoral-2.8.0-win-x64.exe') && html.includes('Organizador.Pastoral-Portable-2.8.0.exe'),
    'web/index.html debe apuntar a los instaladores oficiales v2.8.0');
  assert(html.includes('download-hub-grid') && html.includes('bento-features-grid'),
    'web/index.html debe incluir el Centro de Descargas y Bento Grid');

  // CSP estricta sin inline scripts ni handlers on*=
  assert(html.includes('Content-Security-Policy'), 'Debe conservar meta CSP');
  assert(!/script-src[^;]*'unsafe-inline'/i.test(html), 'CSP script-src no debe permitir unsafe-inline');
  const inlineScripts = html.match(/<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/gi) || [];
  assert.strictEqual(inlineScripts.length, 0, 'No debe haber <script> inline');
  const inlineHandlers = html.match(/\son[a-z]+\s*=/gi) || [];
  assert.strictEqual(inlineHandlers.length, 0, 'No debe haber atributos on*= inline');
});

test('web/main.js corrige módulo negativo, limpieza en pagehide/beforeunload, dispose Three.js y webglcontextlost', () => {
  const src = read('web/main.js');
  assert(src.includes('/* global THREE */'), 'web/main.js debe declarar /* global THREE */ para ESLint');
  assert(!/\(\?<=|\(\?<!/.test(src), 'web/main.js no debe usar lookbehinds en regex (Safari iOS)');

  const mainMod = require(path.join(ROOT, 'web/main.js'));

  // 1. Módulo positivo para desplazamientos negativos
  assert.strictEqual(mainMod.positiveMod(-1, 12), 11);
  assert.strictEqual(mainMod.positiveMod(-25, 12), 11);
  assert.strictEqual(mainMod.positiveMod(-100, 12), 8);
  assert.strictEqual(mainMod.transposeChordAtIndex(0, -25), 'Si');
  assert.strictEqual(mainMod.transposeChordAtIndex(0, 12), 'Do');

  // 2. Contraste de texto para paletas
  assert.strictEqual(mainMod.getContrastTextColor('#f59e0b'), '#0f172a');
  assert.strictEqual(mainMod.getContrastTextColor('#0369a1'), '#ffffff');

  // 3. Simulación Three.js + DOM: registro y limpieza ordenada en pagehide
  let disposedGeometries = 0;
  let disposedMaterials = 0;
  let rendererDisposed = 0;
  let rafSeq = 1;
  const cancelledRafs = [];
  const windowListeners = new Map();
  const canvasListeners = new Map();

  function makeTarget(store) {
    return {
      style: {},
      attributes: {},
      parentNode: null,
      setAttribute(k, v) { this.attributes[k] = v; },
      addEventListener(type, fn) {
        if (!store.has(type)) store.set(type, new Set());
        store.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        if (store.has(type)) store.get(type).delete(fn);
      },
      dispatch(type, evt) {
        if (store.has(type)) {
          Array.from(store.get(type)).forEach((fn) => fn(evt));
        }
      },
      appendChild(child) { child.parentNode = this; },
      removeChild(child) { if (child.parentNode === this) child.parentNode = null; }
    };
  }

  const containerEl = makeTarget(new Map());
  const canvasEl = makeTarget(canvasListeners);
  const mobileToggleEl = makeTarget(new Map());
  mobileToggleEl.focus = () => {};
  const navLinksEl = makeTarget(new Map());
  navLinksEl.classList = {
    _set: new Set(),
    toggle(c, force) {
      const next = force !== undefined ? force : !this._set.has(c);
      if (next) this._set.add(c); else this._set.delete(c);
    },
    contains(c) { return this._set.has(c); },
    remove(c) { this._set.delete(c); },
    add(c) { this._set.add(c); }
  };
  navLinksEl.querySelectorAll = () => [];
  const windowTarget = makeTarget(windowListeners);
  windowTarget.innerWidth = 1280;
  windowTarget.innerHeight = 720;
  windowTarget.devicePixelRatio = 1;

  class MockDisposableGeo {
    dispose() { disposedGeometries++; }
  }
  class MockDisposableMat {
    dispose() { disposedMaterials++; }
  }
  class MockObj {
    constructor() { this.children = []; this.position = { set() {}, x: 0, y: 0, z: 0 }; this.rotation = { x: 0, y: 0, z: 0 }; }
    add(c) { this.children.push(c); }
    remove(c) { this.children = this.children.filter((x) => x !== c); }
    getObjectByName(n) { return this.children.find((c) => c.name === n) || null; }
    traverse(fn) {
      fn(this);
      this.children.forEach((c) => (typeof c.traverse === 'function' ? c.traverse(fn) : fn(c)));
    }
  }
  class MockMesh extends MockObj {
    constructor(g, m) { super(); this.geometry = g; this.material = m; }
  }

  const origGlobals = {
    window: global.window,
    document: global.document,
    THREE: global.THREE,
    requestAnimationFrame: global.requestAnimationFrame,
    cancelAnimationFrame: global.cancelAnimationFrame
  };

  try {
    global.window = windowTarget;
    global.document = {
      readyState: 'complete',
      body: { classList: { contains: () => true, add() {}, remove() {} } },
      documentElement: { style: { setProperty() {} } },
      getElementById: (id) => {
        if (id === 'webgl-container') return containerEl;
        if (id === 'mobile-menu-toggle') return mobileToggleEl;
        if (id === 'nav-links') return navLinksEl;
        return null;
      },
      querySelectorAll: () => [],
      querySelector: () => null
    };
    global.requestAnimationFrame = () => rafSeq++;
    global.cancelAnimationFrame = (id) => { cancelledRafs.push(id); };
    global.THREE = {
      ACESFilmicToneMapping: 1,
      AdditiveBlending: 2,
      WebGLRenderer: class {
        constructor() { this.domElement = canvasEl; }
        setSize() {}
        setPixelRatio() {}
        render() {}
        dispose() { rendererDisposed++; }
      },
      Scene: class extends MockObj {},
      FogExp2: class {},
      PerspectiveCamera: class {
        constructor() { this.position = { set() {}, x: 0, y: 0, z: 0 }; }
        lookAt() {}
        updateProjectionMatrix() {}
      },
      AmbientLight: class {},
      PointLight: class {
        constructor() { this.position = { set() {}, x: 0, y: 0, z: 0 }; this.color = { set() {} }; }
      },
      Color: class {},
      Group: class extends MockObj {},
      Clock: class { getElapsedTime() { return 0.5; } },
      MeshStandardMaterial: MockDisposableMat,
      MeshBasicMaterial: MockDisposableMat,
      PointsMaterial: MockDisposableMat,
      BoxGeometry: MockDisposableGeo,
      OctahedronGeometry: MockDisposableGeo,
      TorusGeometry: MockDisposableGeo,
      SphereGeometry: MockDisposableGeo,
      IcosahedronGeometry: MockDisposableGeo,
      BufferGeometry: class extends MockDisposableGeo { setAttribute() {} },
      BufferAttribute: class {},
      Mesh: MockMesh,
      Points: MockMesh
    };

    mainMod.initLandingApp();

    assert.strictEqual(canvasEl.style.pointerEvents, 'none', 'Canvas WebGL debe tener pointerEvents: none');
    assert(windowListeners.get('resize')?.size === 1, 'Debe registrar listener resize');
    assert(windowListeners.get('pointermove')?.size === 1, 'Debe registrar listener pointermove');
    assert(windowListeners.get('keydown')?.size === 1, 'Debe registrar listener keydown');
    assert(windowListeners.get('pagehide')?.size === 1, 'Debe registrar listener pagehide');
    assert(windowListeners.get('beforeunload')?.size === 1, 'Debe registrar listener beforeunload');
    assert(canvasListeners.get('webglcontextlost')?.size === 1, 'Debe registrar webglcontextlost');

    // Probar webglcontextlost con preventDefault
    let prevented = false;
    canvasEl.dispatch('webglcontextlost', { preventDefault: () => { prevented = true; } });
    assert.strictEqual(prevented, true, 'webglcontextlost debe llamar preventDefault()');
    assert(cancelledRafs.length >= 1, 'webglcontextlost debe cancelar requestAnimationFrame');

    // Restaurar contexto
    const prevRafSeq = rafSeq;
    canvasEl.dispatch('webglcontextrestored', {});
    assert(rafSeq > prevRafSeq, 'webglcontextrestored debe reanudar animación');

    // Disparar pagehide: limpieza ordenada
    windowTarget.dispatch('pagehide', {});
    assert(cancelledRafs.length >= 2, 'pagehide debe cancelar requestAnimationFrame');
    assert.strictEqual(windowListeners.get('resize')?.size || 0, 0, 'pagehide debe remover listener resize');
    assert.strictEqual(windowListeners.get('pointermove')?.size || 0, 0, 'pagehide debe remover listener pointermove');
    assert.strictEqual(windowListeners.get('keydown')?.size || 0, 0, 'pagehide debe remover listener keydown');
    assert.strictEqual(canvasListeners.get('webglcontextlost')?.size || 0, 0, 'pagehide debe remover listener webglcontextlost');
    assert(disposedGeometries >= 6, `Debe hacer dispose() de geometrías (${disposedGeometries})`);
    assert(disposedMaterials >= 3, `Debe hacer dispose() de materiales (${disposedMaterials})`);
    assert.strictEqual(rendererDisposed, 1, 'Debe hacer dispose() de WebGLRenderer');
    assert.strictEqual(canvasEl.parentNode, null, 'Debe desmontar canvas del contenedor');
  } finally {
    global.window = origGlobals.window;
    global.document = origGlobals.document;
    global.THREE = origGlobals.THREE;
    global.requestAnimationFrame = origGlobals.requestAnimationFrame;
    global.cancelAnimationFrame = origGlobals.cancelAnimationFrame;
  }
});

test('import-cronograma.js, README.md y web/README.md reflejan la arquitectura v2.8.0', () => {
  const rootReadme = read('README.md');
  const webReadme = read('web/README.md');
  const importSrc = read('import-cronograma.js');

  for (const doc of [rootReadme, webReadme]) {
    assert(doc.includes('2.8.0'), 'Documentación debe reflejar v2.8.0');
    assert(doc.includes('shared/'), 'Documentación debe mencionar shared/');
    assert(doc.includes('scripts/sync-shared.js'), 'Documentación debe mencionar scripts/sync-shared.js');
    assert(doc.includes('api/liturgy.js'), 'Documentación debe mencionar api/liturgy.js');
    assert(doc.includes('npm run sync:shared'), 'Documentación debe mencionar npm run sync:shared');
    assert(doc.includes('npm run ci'), 'Documentación debe mencionar npm run ci');
  }

  assert(importSrc.includes('v2.8.0') && importSrc.includes('shared/pastoral-batch-import.js'),
    'import-cronograma.js debe documentar arquitectura v2.8.0');
  assert(!importSrc.includes('.substr('), 'import-cronograma.js no debe usar .substr() obsoleto');

  const importer = require(path.join(ROOT, 'import-cronograma.js'));
  assert.deepStrictEqual(importer.parseCliArgs(['--file', 'datos.json', '--dry-run']), {
    file: 'datos.json',
    dryRun: true,
    help: false
  });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pastoral-import-'));
  try {
    const dataPath = path.join(tmpDir, 'pastoral-data.json');
    const initial = {
      events: [{ id: 'ev_1', title: 'Misa con Primaria e Inicial', date: '2026-09-30', time: '08:30' }],
      settings: { cloud: { apiKey: 'enc:secret' } }
    };
    fs.writeFileSync(dataPath, JSON.stringify(initial), 'utf8');

    const merged = importer.mergeCronogramaEvents(initial, importer.DEFAULT_CRONOGRAMA_EVENTS);
    assert.strictEqual(merged.skipped, 1, 'Debe omitir evento duplicado');
    assert.strictEqual(merged.added, importer.DEFAULT_CRONOGRAMA_EVENTS.length - 1);
    assert.strictEqual(merged.data.settings.cloud.apiKey, 'enc:secret', 'Debe preservar settings/secretos');

    importer.writeDataSafely(dataPath, merged.data);
    assert(!fs.existsSync(`${dataPath}.tmp`), 'No debe quedar archivo temporal .tmp');
    const backups = fs.readdirSync(path.join(tmpDir, 'backups'));
    assert.strictEqual(backups.length, 1, 'Debe crear respaldo preventivo antes de sobrescribir');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

if (failed > 0) {
  console.error(`${failed} prueba(s) de landing fallaron`);
  process.exit(1);
}
console.log('prod-landing: OK');
