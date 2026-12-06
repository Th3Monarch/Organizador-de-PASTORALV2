'use strict';

/**
 * tests/prod-uipolish.test.js
 * Pruebas autónomas para UI Polish: CSS compartido/Desktop/PWA, Proyector (listeners/foco) y Service Worker offline/update.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}\n    ${err.stack || err.message}`);
  }
}

async function main() {
  // 1. CSS compartido: variables, z-index, santoral, toasts, modales, grids, print y categorías
  await test('1. shared/styles-base.css (y paridad) corrige variables, z-index, temas, toasts, modales, print y categorías', () => {
    for (const rel of ['shared/styles-base.css', 'renderer/styles-base.css', 'web/app/styles-base.css']) {
      const css = read(rel);

      // ERR-UI-01: z-index del drawer > backdrop y sin duplicado de .cal-drawer-backdrop
      const backdropMatches = css.match(/\.cal-drawer-backdrop\s*\{[\s\S]*?\}/g) || [];
      assert.strictEqual(backdropMatches.length, 1, `${rel} debe definir .cal-drawer-backdrop una sola vez`);
      const backdropZ = Number((backdropMatches[0].match(/z-index:\s*(\d+)/) || [])[1]);
      const drawerBlock = (css.match(/\.cal-day-detail-drawer\s*\{[\s\S]*?\}/) || [''])[0];
      const drawerZ = Number((drawerBlock.match(/z-index:\s*(\d+)/) || [])[1]);
      assert.strictEqual(backdropZ, 1040, `${rel} .cal-drawer-backdrop z-index debe ser 1040`);
      assert(drawerZ > backdropZ && drawerZ >= 1050, `${rel} .cal-day-detail-drawer z-index (${drawerZ}) debe ser > 1040`);

      // ERR-UI-04: variables CSS definidas en :root y body.theme-dark (y ninguna var() sin definir)
      const rootBlock = (css.match(/:root\s*\{[\s\S]*?\}/) || [''])[0];
      const darkBlock = (css.match(/body\.theme-dark\s*\{[\s\S]*?\}/) || [''])[0];
      for (const v of ['--bg-secondary', '--bg-hover', '--primary-dark']) {
        assert(rootBlock.includes(`${v}:`), `${rel} :root debe definir ${v}`);
        assert(darkBlock.includes(`${v}:`), `${rel} body.theme-dark debe definir ${v}`);
      }
      const definedVars = new Set([...css.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)].map((m) => m[1]));
      const usedVars = new Set([...css.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,|\))/g)].map((m) => m[1]));
      for (const uv of usedVars) {
        assert(definedVars.has(uv), `${rel} usa ${uv} sin definir`);
      }

      // ERR-UI-05: santoral y btn-google-login alineados con body.theme-dark sin [data-theme="dark"]
      assert(!css.includes('[data-theme="dark"]'), `${rel} no debe conservar selectores muertos [data-theme="dark"]`);
      assert(css.includes('body.theme-dark .saint-tag'), `${rel} debe tener body.theme-dark .saint-tag`);
      assert(css.includes('body.theme-dark .saint-avatar-icon'), `${rel} debe tener body.theme-dark .saint-avatar-icon`);
      assert(css.includes('body.theme-dark .saint-title-rank'), `${rel} debe tener body.theme-dark .saint-title-rank`);
      assert(css.includes('body.theme-dark .btn-google-login'), `${rel} debe tener body.theme-dark .btn-google-login`);

      // ERR-UI-15: toasts, modal-xl y form-grid-*
      assert(css.includes('.toast-warning'), `${rel} debe definir .toast-warning`);
      assert(css.includes('.toast-danger'), `${rel} debe definir .toast-danger`);
      assert(css.includes('.modal-xl'), `${rel} debe definir .modal-xl`);
      assert(css.includes('.form-grid-2'), `${rel} debe definir .form-grid-2`);
      assert(css.includes('.form-grid-3'), `${rel} debe definir .form-grid-3`);

      // ERR-UI-16: #omnisearch-modal >= 2100 por encima de #generic-modal
      const omniBlock = (css.match(/#omnisearch-modal\s*\{[\s\S]*?\}/) || [''])[0];
      const omniZ = Number((omniBlock.match(/z-index:\s*(\d+)/) || [])[1]);
      assert(omniZ >= 2100, `${rel} #omnisearch-modal z-index (${omniZ}) debe ser >= 2100`);

      // ERR-UI-10: @media print oculta .cal-day-detail-drawer, envuelve canciones y pule .celeb-*
      const printSection = css.slice(css.indexOf('@page'));
      assert(printSection.includes('.cal-day-detail-drawer'), `${rel} @media print debe ocultar .cal-day-detail-drawer`);
      assert(/\.print-song-lyric\s*\{[\s\S]*?white-space:\s*normal[\s\S]*?overflow-wrap:\s*anywhere/.test(printSection), `${rel} debe envolver líneas largas en .print-song-lyric`);
      assert(/\.print-song-token\s*\{[\s\S]*?min-width:\s*0/.test(printSection), `${rel} .print-song-token debe usar min-width: 0`);
      for (const cls of ['.celebrant-book-doc', '.celeb-theme', '.celeb-text', '.celeb-petitions', '.celeb-offerings', '.celeb-song-lyrics']) {
        assert(printSection.includes(cls), `${rel} @media print debe incluir estilos para ${cls}`);
      }

      // Categorías normalizadas sin tilde y Adoración
      for (const catCls of ['.cat-reunion', '.cat-campana', '.cat-formacion', '.cat-adoracion', '.moment-badge.badge-adoracion']) {
        assert(css.includes(catCls), `${rel} debe incluir ${catCls}`);
      }
    }
  });

  // 2. PWA móvil CSS (web/app/styles.css)
  await test('2. web/app/styles.css corrige safe-area doble, selectores muertos, dot specificity, toast y Proyector', () => {
    const pwaCss = read('web/app/styles.css');

    // ERR-UI-07: body sin padding-top/padding-bottom con var(--sat)/var(--sab), chat usa #view-ai-chat
    const bodyBlock = (pwaCss.match(/\bbody\s*\{[\s\S]*?\}/) || [''])[0];
    assert(!bodyBlock.includes('--sat') && !bodyBlock.includes('--sab'), 'body en web/app/styles.css no debe duplicar padding de safe-area');
    assert(pwaCss.includes('#view-ai-chat.active'), 'Debe usar #view-ai-chat.active para altura flex del chat');

    // ERR-UI-08: sin selectores muertos y sin override de .dot-* por .cloud-sync-dot
    assert(!/#view-ai\b(?:-chat)?\s*\{/.test(pwaCss.replace(/#view-ai-chat/g, '')), 'No debe quedar selector muerto #view-ai');
    assert(!pwaCss.includes('.community-grid'), 'No debe quedar selector muerto .community-grid');
    assert(!pwaCss.includes('.scripts-grid'), 'No debe quedar selector muerto .scripts-grid');
    assert(pwaCss.includes('.cards-grid'), 'Debe usar .cards-grid para cuadrículas móviles');
    const dotBlock = (pwaCss.match(/\n\.cloud-sync-dot\s*\{[\s\S]*?\}/) || [''])[0];
    assert(dotBlock && !/background\s*:/.test(dotBlock), '.cloud-sync-dot no debe definir background con especificidad >= .dot-*');

    // ERR-UI-14: .toast-container por encima de .ios-mobile-bottom-nav y safe-area en #pastoral-projector-overlay
    assert(/\.toast-container\s*\{[\s\S]*?z-index:\s*2500/.test(pwaCss), '.toast-container móvil debe tener z-index: 2500');
    assert(/\.toast-container\s*\{[\s\S]*?safe-area-inset-bottom/.test(pwaCss), '.toast-container móvil debe respetar safe-area-inset-bottom');
    assert(/#pastoral-projector-overlay\s*\{[\s\S]*?safe-area-inset-top[\s\S]*?safe-area-inset-bottom/.test(pwaCss), '#pastoral-projector-overlay debe incluir safe-area-inset');
  });

  // 3. Proyector (ERR-UI-12): sin fugas de listeners al reabrir, ignora inputs y modales encima
  await test('3. PastoralProjector remueve listener keydown al cerrar/reabrir e ignora inputs y modales encima', () => {
    const docListeners = { keydown: [] };
    let activeElement = null;
    const bodyChildren = [];

    function createMockEl(tag = 'DIV') {
      const el = {
        tagName: tag.toUpperCase(),
        id: '',
        className: '',
        style: {},
        attrs: {},
        children: [],
        dataset: {},
        parentNode: null,
        hidden: false,
        classList: {
          set: new Set(),
          toggle(c, force) { if (force) this.set.add(c); else this.set.delete(c); },
          add(c) { this.set.add(c); },
          remove(c) { this.set.delete(c); }
        },
        setAttribute(k, v) { this.attrs[k] = String(v); },
        getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
        addEventListener() {},
        querySelector(sel) {
          if (sel === '#proj-stage') return el._stage || (el._stage = createMockEl('DIV'));
          if (sel === '#proj-lyrics-canvas') return el._canvas || (el._canvas = createMockEl('DIV'));
          return createMockEl('BUTTON');
        },
        querySelectorAll() { return []; },
        closest() { return null; },
        remove() {
          const idx = bodyChildren.indexOf(el);
          if (idx !== -1) bodyChildren.splice(idx, 1);
          el.parentNode = null;
        }
      };
      return el;
    }

    const extraModals = [];
    const mockDocument = {
      body: {
        appendChild(el) { el.parentNode = mockDocument.body; bodyChildren.push(el); },
        contains(el) { return bodyChildren.includes(el); }
      },
      get activeElement() { return activeElement; },
      createElement: (tag) => createMockEl(tag),
      getElementById: (id) => bodyChildren.find((c) => c.id === id) || null,
      querySelectorAll: (sel) => {
        if (sel.includes('modal-backdrop')) return [...bodyChildren.filter((c) => c.className.includes('projector-overlay')), ...extraModals];
        return [];
      },
      addEventListener(evt, fn) {
        if (!docListeners[evt]) docListeners[evt] = [];
        docListeners[evt].push(fn);
      },
      removeEventListener(evt, fn) {
        if (!docListeners[evt]) return;
        docListeners[evt] = docListeners[evt].filter((f) => f !== fn);
      }
    };

    const sandbox = {
      console, Math, Date, Array, Object, String, Number, Boolean, Map, Set, RegExp,
      setTimeout, clearTimeout,
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => {},
      document: mockDocument,
      getComputedStyle: (el) => ({ display: el.style.display || 'flex', visibility: 'visible', zIndex: String(el.style.zIndex || 3000) })
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(read('renderer/pastoral-projector.js'), sandbox);

    const Proj = sandbox.PastoralProjector;
    const song = { id: 's1', title: 'Canto Test', lyricsWithChords: '[C]Aleluya' };

    // Abrir 3 veces seguidas sin cerrar manualmente: nunca deben acumularse listeners
    Proj.openProjector(song);
    assert.strictEqual(docListeners.keydown.length, 1);
    Proj.openProjector(song);
    assert.strictEqual(docListeners.keydown.length, 1, 'Reabrir el Proyector debe limpiar el listener anterior');
    const handle = Proj.openProjector(song);
    assert.strictEqual(docListeners.keydown.length, 1, 'Reabrir una tercera vez debe mantener exactamente 1 listener');

    const fireKey = (key, target) => {
      let prevented = false;
      const evt = {
        key,
        code: key === ' ' ? 'Space' : key,
        target: target || null,
        defaultPrevented: false,
        preventDefault() { prevented = true; }
      };
      for (const fn of [...docListeners.keydown]) fn(evt);
      return prevented;
    };

    // Escape y Space ignorados dentro de INPUT, TEXTAREA, SELECT y [contenteditable]
    for (const tag of ['INPUT', 'TEXTAREA', 'SELECT']) {
      const inp = createMockEl(tag);
      activeElement = inp;
      assert.strictEqual(fireKey('Escape', inp), false, `Escape debe ignorarse en ${tag}`);
      assert.strictEqual(fireKey(' ', inp), false, `Space debe ignorarse en ${tag}`);
      assert.strictEqual(docListeners.keydown.length, 1, `Proyector debe seguir abierto tras Escape en ${tag}`);
    }
    const ceDiv = createMockEl('DIV');
    ceDiv.isContentEditable = true;
    activeElement = ceDiv;
    assert.strictEqual(fireKey('Escape', ceDiv), false, 'Escape debe ignorarse en [contenteditable]');
    assert.strictEqual(fireKey(' ', ceDiv), false, 'Space debe ignorarse en [contenteditable]');

    // Escape y Space ignorados si hay otro modal encima (zIndex > 3000)
    activeElement = null;
    const topModal = createMockEl('DIV');
    topModal.className = 'modal-backdrop';
    topModal.style = { display: 'flex', zIndex: '4000' };
    extraModals.push(topModal);
    assert.strictEqual(fireKey('Escape'), false, 'Escape debe ignorarse si hay otro modal encima');
    assert.strictEqual(fireKey(' '), false, 'Space debe ignorarse si hay otro modal encima');
    assert.strictEqual(docListeners.keydown.length, 1);

    // Al quitar el modal superior, Escape cierra limpiamente y remueve el listener
    extraModals.length = 0;
    assert.strictEqual(fireKey('Escape'), true, 'Escape debe cerrar el Proyector cuando está al frente');
    assert.strictEqual(docListeners.keydown.length, 0, 'Al cerrar el Proyector debe removerse el listener keydown');
    handle.close(); // Idempotente
  });

  // 4. Service Worker (web/app/sw.js): precache Firebase SDK, cache-first/SWR y update sin reload abrupto
  await test('4. web/app/sw.js precachea Firebase SDK offline y evita skipWaiting/reload automático abrupto', async () => {
    const swSrc = read('web/app/sw.js');
    assert(!swSrc.includes('location.reload'), 'sw.js no debe llamar location.reload');

    const listeners = {};
    const store = new Map();
    let skipWaitingCalls = 0;
    let claimCalls = 0;
    const postedToClients = [];

    const makeCacheObj = (name) => {
      if (!store.has(name)) store.set(name, new Map());
      const map = store.get(name);
      return {
        async addAll(urls) {
          for (const u of urls) {
            map.set(u, { status: 200, url: u, clone() { return { ...this }; } });
          }
        },
        async match(req, opts = {}) {
          const key = typeof req === 'string' ? req : req.url;
          if (map.has(key)) return map.get(key);
          if (opts.ignoreSearch) {
            const base = key.split('?')[0];
            for (const [k, v] of map.entries()) {
              if (k.split('?')[0] === base) return v;
            }
          }
          return undefined;
        },
        async put(req, res) {
          const key = typeof req === 'string' ? req : req.url;
          map.set(key, res);
        },
        async keys() {
          return Array.from(map.keys()).map((u) => ({ url: u }));
        },
        async delete(req) {
          const key = typeof req === 'string' ? req : req.url;
          return map.delete(key);
        }
      };
    };

    const sandbox = {
      console, Set, Map, Promise, URL,
      Response: class MockResponse {
        constructor(body, init = {}) { this.body = body; this.status = init.status || 200; }
        clone() { return new MockResponse(this.body, { status: this.status }); }
      },
      fetch: async (req) => {
        const u = typeof req === 'string' ? req : req.url;
        if (u.includes('gstatic.com/firebasejs/10.12.0/')) {
          return { status: 200, type: 'cors', url: u, clone() { return { ...this }; } };
        }
        return { status: 200, type: 'basic', url: u, clone() { return { ...this }; } };
      },
      caches: {
        open: async (name) => makeCacheObj(name),
        keys: async () => Array.from(store.keys()),
        delete: async (name) => store.delete(name)
      },
      self: null
    };
    sandbox.self = {
      location: { origin: 'https://pastoral.example.com' },
      addEventListener: (evt, fn) => { listeners[evt] = fn; },
      skipWaiting: () => { skipWaitingCalls++; },
      clients: {
        claim: () => { claimCalls++; },
        matchAll: async () => [{ postMessage: (msg) => postedToClients.push(msg) }]
      }
    };
    vm.createContext(sandbox);
    vm.runInContext(swSrc, sandbox);

    // Simular install
    let installPromise;
    listeners.install({ waitUntil: (p) => { installPromise = p; } });
    await installPromise;
    assert.strictEqual(skipWaitingCalls, 0, 'install no debe forzar self.skipWaiting() automáticamente');

    const fbCache = store.get('pastoral-firebase-sdk-v10.12.0');
    assert(fbCache, 'Debe crear cache para SDK Firebase');
    for (const sdk of [
      'https://www.gstatic.com/firebasejs/10.12.0/firebase-app-compat.js',
      'https://www.gstatic.com/firebasejs/10.12.0/firebase-auth-compat.js',
      'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore-compat.js'
    ]) {
      assert(fbCache.has(sdk), `Debe precachear ${sdk}`);
    }

    // Simular activate con caché vieja
    store.set('pastoral-pwa-v2.5.0', new Map());
    let activatePromise;
    listeners.activate({ waitUntil: (p) => { activatePromise = p; } });
    await activatePromise;
    assert(!store.has('pastoral-pwa-v2.5.0'), 'activate debe purgar caches obsoletas');
    assert(store.has('pastoral-firebase-sdk-v10.12.0'), 'activate debe preservar cache de Firebase SDK');
    assert.strictEqual(claimCalls, 0, 'activate no debe llamar clients.claim() automáticamente');

    // Simular mensaje automático de skipWaiting (sin userConfirmed): debe avisar sin skipWaiting
    let msgPromise;
    listeners.message({ data: { action: 'skipWaiting' }, waitUntil: (p) => { msgPromise = p; } });
    if (msgPromise) await msgPromise;
    assert.strictEqual(skipWaitingCalls, 0, 'skipWaiting automático no debe forzar recarga abrupta');
    assert(postedToClients.some((m) => m.type === 'SW_UPDATE_READY' && m.applyOnNextStart === true), 'Debe notificar SW_UPDATE_READY para próximo arranque');

    // Simular actualización explícita confirmada
    listeners.message({ data: { action: 'applyUpdate' } });
    assert.strictEqual(skipWaitingCalls, 1, 'applyUpdate explícito sí debe ejecutar skipWaiting');

    // Simular fetch offline del SDK Firebase: responde desde caché aunque fetch falle
    sandbox.fetch = async () => { throw new Error('Offline'); };
    let fetchedRespPromise = null;
    listeners.fetch({
      request: { method: 'GET', url: 'https://www.gstatic.com/firebasejs/10.12.0/firebase-app-compat.js', mode: 'no-cors' },
      respondWith: (p) => { fetchedRespPromise = p; }
    });
    assert(fetchedRespPromise, 'fetch debe interceptar SDK de Firebase');
    const fbResp = await fetchedRespPromise;
    assert.strictEqual(fbResp.status, 200, 'SDK de Firebase debe servir desde caché estando offline');

    // Simular fetch a API Gemini: NO debe interceptarse
    let apiIntercepted = false;
    listeners.fetch({
      request: { method: 'GET', url: 'https://generativelanguage.googleapis.com/v1beta/models', mode: 'cors' },
      respondWith: () => { apiIntercepted = true; }
    });
    assert.strictEqual(apiIntercepted, false, 'Peticiones a googleapis.com no deben interceptarse');
  });

  if (failed > 0) {
    console.error(`${failed} prueba(s) de prod-uipolish fallaron`);
    process.exit(1);
  }
  console.log('prod-uipolish: OK');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
