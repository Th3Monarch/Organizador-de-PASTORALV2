/**
 * tests/prod-corefixes.test.js
 * Pruebas unitarias y de integración para Ola 2 (core-fixes):
 * - Calendario y Drawer (ERR-LOG-26, ERR-UI-02, ERR-UI-03, ERR-UI-16)
 * - Guiones: wordLiturgy.homilyNotes (ERR-LOG-30)
 * - Chat IA cliente: race condition currentChatAbortController, userMsg, listeners duplicados, offline refresh (ERR-LOG-22, ERR-UI-16, ERR-UI-18)
 * - Seguridad XSS y CSV Formula Injection (ERR-LOG-27)
 * - Cancionero pestaña/filtro Adoración (IMP-FIX-22)
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const coreHelpers = require(path.join(ROOT, 'shared/app-core.js'));
const LiturgicalCalendar = require(path.join(ROOT, 'renderer/liturgical.js'));

function createMockDomHarness(initialData = {}, options = {}) {
  const elementsById = new Map();
  const docListeners = {};
  const winListeners = {};
  const toasts = [];
  const externalCalls = [];
  const cacheDeletes = [];
  const swUnregisters = [];
  let reloadCalls = 0;

  function makeClassList(initial = '') {
    const set = new Set(String(initial).split(/\s+/).filter(Boolean));
    return {
      add(...cls) { cls.forEach(c => set.add(c)); },
      remove(...cls) { cls.forEach(c => set.delete(c)); },
      toggle(c, force) {
        if (force === undefined) {
          if (set.has(c)) set.delete(c); else set.add(c);
          return set.has(c);
        }
        if (force) set.add(c); else set.delete(c);
        return Boolean(force);
      },
      contains(c) { return set.has(c); },
      toString() { return Array.from(set).join(' '); }
    };
  }

  function createEl(tag, id = '') {
    const listeners = {};
    const el = {
      tagName: String(tag || 'DIV').toUpperCase(),
      id,
      value: '',
      checked: false,
      disabled: false,
      textContent: '',
      style: {},
      dataset: {},
      attributes: {},
      children: [],
      parentElement: null,
      className: '',
      classList: makeClassList(),
      _innerHTML: '',
      _selectorMap: {},
      setAttribute(k, v) {
        this.attributes[k] = String(v);
        if (k === 'id') {
          this.id = String(v);
          elementsById.set(this.id, this);
        }
      },
      getAttribute(k) { return this.attributes[k] || null; },
      hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k); },
      appendChild(child) {
        child.parentElement = this;
        this.children.push(child);
        if (child.id) elementsById.set(child.id, child);
        return child;
      },
      remove() {
        if (this.parentElement) {
          this.parentElement.children = this.parentElement.children.filter(c => c !== this);
        }
      },
      focus() {},
      contains(target) {
        if (target === this) return true;
        return this.children.some(c => c.contains && c.contains(target));
      },
      closest(sel) {
        if (sel.startsWith('.')) {
          const cls = sel.slice(1);
          if (this.classList.contains(cls) || String(this.className).split(/\s+/).includes(cls)) return this;
        }
        return this.parentElement && this.parentElement.closest ? this.parentElement.closest(sel) : null;
      },
      addEventListener(type, fn) {
        (listeners[type] = listeners[type] || []).push(fn);
      },
      removeEventListener(type, fn) {
        if (listeners[type]) listeners[type] = listeners[type].filter(f => f !== fn);
      },
      dispatchEvent(ev) {
        const evt = {
          type: ev.type || ev,
          target: ev.target || this,
          currentTarget: this,
          preventDefault() {},
          stopPropagation() {},
          ...ev
        };
        if (typeof this['on' + evt.type] === 'function') {
          this['on' + evt.type](evt);
        }
        (listeners[evt.type] || []).slice().forEach(fn => fn(evt));
      },
      click() {
        this.dispatchEvent({ type: 'click', target: this });
      },
      querySelector(sel) {
        const list = this.querySelectorAll(sel);
        return list[0] || null;
      },
      querySelectorAll(sel) {
        if (this._selectorMap && this._selectorMap[sel]) return this._selectorMap[sel];
        const found = [];
        const walk = (node) => {
          for (const ch of (node.children || [])) {
            if (matchesSelector(ch, sel)) found.push(ch);
            walk(ch);
          }
        };
        walk(this);
        return found;
      }
    };
    Object.defineProperty(el, 'innerHTML', {
      get() { return this._innerHTML; },
      set(val) {
        this._innerHTML = String(val);
        this.children = [];
        // Parse data-date / data-event-id / data-id / id / class attributes for interaction tests
        if (this.id === 'modal-body') {
          const tagRe = /<(?:input|select|textarea|div|button)[^>]*\bid="([^"]+)"[^>]*>/gi;
          let m;
          while ((m = tagRe.exec(this._innerHTML)) !== null) {
            const fullTag = m[0];
            const elId = m[1];
            const child = createEl('input', elId);
            const valMatch = fullTag.match(/\bvalue="([^"]*)"/i);
            if (valMatch) child.value = valMatch[1];
            const selMatch = this._innerHTML.slice(m.index).match(/^<select[^>]*>([\s\S]*?)<\/select>/i);
            if (selMatch) {
              const optSel = selMatch[1].match(/<option[^>]*value="([^"]*)"[^>]*selected/i);
              if (optSel) child.value = optSel[1];
            }
          }
        } else if (this.id === 'drawer-events-list') {
          this._selectorMap = {};
          const delMatches = [...this._innerHTML.matchAll(/class="[^"]*delete-event-btn[^"]*"[^>]*data-event-id="([^"]+)"/g)];
          this._selectorMap['.delete-event-btn'] = delMatches.map(m => {
            const b = createEl('button');
            b.dataset.eventId = m[1];
            return b;
          });
          const editMatches = [...this._innerHTML.matchAll(/class="[^"]*edit-event-btn[^"]*"[^>]*data-event-id="([^"]+)"/g)];
          this._selectorMap['.edit-event-btn'] = editMatches.map(m => {
            const b = createEl('button');
            b.dataset.eventId = m[1];
            return b;
          });
        } else if (this.id === 'toast-container') {
          const m = this._innerHTML.match(/<span>([^<]*)<\/span><\/span>$/);
          if (m) toasts.push(m[1]);
        }
      }
    });
    if (id) elementsById.set(id, el);
    return el;
  }

  function matchesSelector(el, sel) {
    if (!el) return false;
    if (sel.startsWith('#')) return el.id === sel.slice(1);
    if (sel.startsWith('.')) {
      const cls = sel.slice(1);
      return el.classList.contains(cls) || String(el.className).split(/\s+/).includes(cls);
    }
    return el.tagName === sel.toUpperCase();
  }

  // Crear elementos clave esperados por app-core.js
  const requiredIds = [
    'toast-container', 'generic-modal', 'modal-title', 'modal-body',
    'modal-save-btn', 'modal-cancel-btn', 'modal-close-btn',
    'cal-day-drawer', 'cal-drawer-backdrop', 'drawer-date-title',
    'drawer-events-list', 'drawer-add-event-btn', 'drawer-close-btn',
    'cal-days-grid', 'cal-agenda-container', 'cal-month-container',
    'cal-month-year-label', 'events-search-input',
    'dash-prep-alerts', 'dash-events-list', 'dash-tasks-list', 'dash-recent-notes',
    'script-editor-modal', 'script-modal-title', 'script-edit-id',
    'script-edit-template-id', 'script-editor-save-btn', 'script-editor-save-template-btn',
    'script-input-title', 'script-input-type', 'script-input-date', 'script-input-course',
    'script-input-celebrant', 'script-input-theme', 'script-input-entrance-com',
    'script-input-entrance-song', 'script-input-penitential', 'script-input-word-com',
    'script-input-first-reading', 'script-input-psalm', 'script-input-gospel',
    'script-input-homily-notes', 'script-petitions-container', 'script-input-offertory-com',
    'script-input-offertory-song', 'script-offerings-container', 'script-input-communion-com',
    'script-input-communion-song', 'script-input-thanksgiving', 'script-input-recessional-song',
    'ai-setup-container', 'ai-chat-container', 'chat-active-model', 'chat-messages-area',
    'chat-textarea', 'chat-btn-send', 'chat-btn-stop', 'chat-btn-redo', 'chat-btn-clear',
    'chat-image-previews', 'setup-key-label', 'setup-key-hint', 'setup-model',
    'provider-card-gemini', 'provider-card-openrouter', 'link-get-gemini-key',
    'link-get-gemini-key-settings', 'link-openrouter', 'settings-key-label',
    'settings-key-hint', 'settings-cloud-model', 'settings-provider-gemini',
    'settings-provider-openrouter', 'mobile-refresh-btn',
    'songs-list-container', 'songs-search-input', 'song-viewer-container',
    'sidebar-songs-count', 'count-songs-all'
  ];
  requiredIds.forEach(id => createEl('div', id));

  const toastCont = elementsById.get('toast-container');
  const origAppendToast = toastCont.appendChild.bind(toastCont);
  toastCont.appendChild = (child) => {
    const res = origAppendToast(child);
    toasts.push({ className: child.className, html: child.innerHTML });
    return res;
  };

  elementsById.get('cal-day-drawer').style.display = 'none';
  elementsById.get('cal-drawer-backdrop').style.display = 'none';

  // Pestañas de canciones incluyendo Adoración
  const songTabs = [];
  for (const cat of ['all', 'Entrada', 'Comunión', 'Alabanza', 'Adoración']) {
    const tab = createEl('button');
    tab.classList.add('filter-tab');
    if (cat === 'all') tab.classList.add('active');
    tab.dataset.category = cat;
    songTabs.push(tab);
  }

  // Botón de plantilla de prueba para probar .btn-load-tmpl
  const tmplBtn = createEl('button');
  tmplBtn.classList.add('btn-load-tmpl');
  tmplBtn.dataset.templateId = 'tmpl-homily-test';

  const bodyEl = createEl('body');
  const headEl = createEl('head');
  const docObj = {
    body: bodyEl,
    head: headEl,
    documentElement: createEl('html'),
    activeElement: null,
    getElementById(id) {
      return elementsById.get(id) || null;
    },
    createElement(tag) {
      return createEl(tag);
    },
    querySelector(sel) {
      if (sel === '.model-provider-badge') return createEl('span');
      if (sel === 'input[name="settings-ai-provider"][value="gemini"]') {
        const r = createEl('input');
        r.value = 'gemini';
        return r;
      }
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '#song-filter-tabs .filter-tab') return songTabs;
      if (sel === '.btn-load-tmpl') return [tmplBtn];
      return [];
    },
    addEventListener(type, fn) {
      (docListeners[type] = docListeners[type] || []).push(fn);
    }
  };

  let persistedState = JSON.parse(JSON.stringify(initialData));
  const streamChunkListeners = [];
  const streamStatusListeners = [];

  const mockNavigator = {
    userAgent: 'NodeTest/1.0',
    onLine: options.onLine !== undefined ? options.onLine : true,
    serviceWorker: {
      async getRegistrations() {
        return [{ unregister: async () => { swUnregisters.push('unregistered'); } }];
      }
    }
  };

  const ctx = {
    console,
    setTimeout: (fn, ms, ...a) => {
      const t = setTimeout(fn, ms, ...a);
      if (t && typeof t.unref === 'function') t.unref();
      return t;
    },
    clearTimeout,
    setInterval: (fn, ms, ...a) => {
      const t = setInterval(fn, ms, ...a);
      if (t && typeof t.unref === 'function') t.unref();
      return t;
    },
    clearInterval,
    requestAnimationFrame: (cb) => { cb(); return 1; },
    MutationObserver: class { observe() {} disconnect() {} },
    AbortController,
    URL,
    Blob: class MockBlob {},
    navigator: mockNavigator,
    document: docObj,
    localStorage: {
      _map: new Map(),
      getItem(k) { return this._map.has(k) ? this._map.get(k) : null; },
      setItem(k, v) { this._map.set(k, String(v)); },
      removeItem(k) { this._map.delete(k); }
    },
    caches: {
      async keys() { return ['pastoral-pwa-v2.8.0']; },
      async delete(k) { cacheDeletes.push(k); return true; }
    },
    location: {
      reload() { reloadCalls++; }
    },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    LiturgicalCalendar,
    MarkdownRenderer: require(path.join(ROOT, 'renderer/markdown.js')),
    PastoralTemplates: {
      ...require(path.join(ROOT, 'liturgical-templates.js'))
    },
    PastoralSongData: require(path.join(ROOT, 'song-data.js')),
    window: null
  };

  ctx.window = ctx;
  ctx.__PASTORAL_PLATFORM__ = options.platform || 'pwa';
  ctx.addEventListener = (type, fn) => {
    (winListeners[type] = winListeners[type] || []).push(fn);
  };
  ctx.pastoral = {
    async getData() { return JSON.parse(JSON.stringify(persistedState)); },
    async saveData(nextState) {
      persistedState = JSON.parse(JSON.stringify(nextState));
      return { success: true };
    },
    openExternal(url) { externalCalls.push(url); },
    onDataUpdated() {},
    saints: { async getSaintOfTheDay() { return { success: false }; } },
    readings: { async getDailyReadings() { return { success: false }; } },
    liturgicalTemplates: {
      async list() {
        return {
          success: true,
          templates: [{
            id: 'tmpl-homily-test',
            title: 'Misa de Prueba Plantilla',
            type: 'Misa Escolar',
            theme: 'Fe y servicio',
            initialRites: {},
            wordLiturgy: { homilyNotes: 'Puntos clave de homilía desde plantilla' },
            petitions: [],
            offertory: {},
            communion: {},
            concludingRites: {}
          }]
        };
      }
    },
    backups: { async list() { return { success: true, backups: [] }; } },
    ai: {
      onDataUpdated() {},
      onStreamChunk(fn) {
        streamChunkListeners.push(fn);
        return () => {
          const i = streamChunkListeners.indexOf(fn);
          if (i >= 0) streamChunkListeners.splice(i, 1);
        };
      },
      onStreamStatus(fn) {
        streamStatusListeners.push(fn);
        return () => {
          const i = streamStatusListeners.indexOf(fn);
          if (i >= 0) streamStatusListeners.splice(i, 1);
        };
      },
      startChat: options.startChatImpl || (async () => ({ success: true, response: { role: 'assistant', content: 'OK' } })),
      cancelChat: options.cancelChatImpl || (async () => ({ success: true }))
    }
  };

  vm.createContext(ctx);
  const src = fs.readFileSync(path.join(ROOT, 'shared/app-core.js'), 'utf8');
  // Exponer helpers internos clave al final del bloque DOMContentLoaded solo en este harness de prueba
  const instrumentedSrc = src.replace(
    /\/\/ Arrancar la aplicación\r?\n\s*await initApp\(\);/,
    `  window.__TEST_API__ = {
    getState: () => state,
    switchView,
    openDayDetailDrawer,
    closeDayDetailDrawer,
    openScriptEditorModal,
    openLiturgicalTemplatesModal,
    renderSettingsView,
    updateSettingsProviderUI,
    renderSongbookView,
    sendMessage
  };
  // Arrancar la aplicación
  await initApp();`
  );
  vm.runInContext(instrumentedSrc, ctx);

  return {
    ctx,
    docObj,
    elementsById,
    songTabs,
    tmplBtn,
    toasts,
    externalCalls,
    cacheDeletes,
    swUnregisters,
    getReloadCalls: () => reloadCalls,
    getPersistedState: () => persistedState,
    emitChunk: (c) => streamChunkListeners.slice().forEach(fn => fn(c)),
    async boot() {
      for (const fn of (docListeners.DOMContentLoaded || [])) {
        await fn();
      }
    }
  };
}

async function runTests() {
  let passed = 0;
  async function check(name, fn) {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  }

  console.log('\n=== Pruebas Core-Fixes (Ola 2) ===\n');

  // 1. expandEventsInRange: multi-mes y ajuste seguro de días 29-31 (ERR-LOG-26)
  await check('1. expandEventsInRange soporta rangos multi-mes y días 29-31 en recurrencias mensuales', async () => {
    const events = [
      { id: 'e31', title: 'Cierre de Mes', date: '2026-01-31', repeat: 'monthly' },
      { id: 'e31leap', title: 'Bisiesto', date: '2024-01-31', repeat: 'monthly', repeatUntil: '2024-03-31' },
      { id: 'ew', title: 'Semanal', date: '2026-01-25', repeat: 'weekly', repeatUntil: '2026-02-15' },
      { id: 'e1', title: 'Puntual', date: '2026-03-10', repeat: 'none' }
    ];

    const map2026 = coreHelpers.expandEventsInRange([events[0], events[2], events[3]], '2026-01-01', '2026-04-30');
    assert(map2026['2026-01-31']?.some(e => e.id === 'e31'), 'Debe incluir 31 de enero');
    assert(map2026['2026-02-28']?.some(e => e.id === 'e31'), '31 enero debe ajustarse a 28 febrero en año no bisiesto');
    assert(!map2026['2026-03-03'], 'No debe desbordar al 3 de marzo');
    assert(map2026['2026-03-31']?.some(e => e.id === 'e31'), 'Debe recuperar el día 31 en marzo');
    assert(map2026['2026-04-30']?.some(e => e.id === 'e31'), 'Debe ajustarse a 30 de abril');

    assert(map2026['2026-01-25']?.some(e => e.id === 'ew'));
    assert(map2026['2026-02-01']?.some(e => e.id === 'ew'));
    assert(map2026['2026-02-08']?.some(e => e.id === 'ew'));
    assert(map2026['2026-02-15']?.some(e => e.id === 'ew'));
    assert(!map2026['2026-02-22'], 'No debe exceder repeatUntil');
    assert(map2026['2026-03-10']?.some(e => e.id === 'e1'));

    const mapLeap = coreHelpers.expandEventsInRange([events[1]], '2024-01-01', '2024-03-31');
    assert(mapLeap['2024-02-29']?.some(e => e.id === 'e31leap'), '31 enero 2024 debe ajustarse a 29 febrero 2024');
  });

  // 2. Normalización de slugs de categoría sin tildes (ERR-UI-03) y Adoración (IMP-FIX-22)
  await check('2. Normalización de slugs sin tildes (cat-reunion/campana/formacion) y Adoración', async () => {
    assert.strictEqual(coreHelpers.getEventCategorySlug('Reunión'), 'reunion');
    assert.strictEqual(coreHelpers.getEventCategorySlug('Campaña'), 'campana');
    assert.strictEqual(coreHelpers.getEventCategorySlug('Formación'), 'formacion');
    assert.strictEqual(coreHelpers.getEventCategorySlug('Misa'), 'misa');
    assert.strictEqual(coreHelpers.getEventCategorySlug(''), 'otro');

    assert.strictEqual(coreHelpers.getCategorySlug('Adoración'), 'adoracion');
    assert.strictEqual(coreHelpers.getCategorySlug('adoracion'), 'adoracion');
    assert.strictEqual(coreHelpers.getCategorySlug('Comunión'), 'comunion');
    assert.strictEqual(coreHelpers.getCategorySlug('Salmo/Aclamación'), 'salmo');
  });

  // 3. Seguridad CSV Formula Injection y XSS helpers (ERR-LOG-27)
  await check('3. escapeCsv neutraliza inyección de fórmulas y escapeHtml/sanitizeMediaUrl previenen XSS', async () => {
    assert.strictEqual(coreHelpers.escapeCsv('=SUM(A1:A2)'), "'=SUM(A1:A2)");
    assert.strictEqual(coreHelpers.escapeCsv('+cmd|calc'), "'+cmd|calc");
    assert.strictEqual(coreHelpers.escapeCsv('-2+3'), "'-2+3");
    assert.strictEqual(coreHelpers.escapeCsv('@SUM(1,1)'), "'@SUM(1,1)");
    assert.strictEqual(coreHelpers.escapeCsv('\t=1'), "'\t=1");
    assert.strictEqual(coreHelpers.escapeCsv('\r=1'), "'\r=1");
    assert.strictEqual(coreHelpers.escapeCsv('=HYPERLINK("http://x","a")'), '\'=HYPERLINK(""http://x"",""a"")');
    assert.strictEqual(coreHelpers.escapeCsv('Pastoral "2026"'), 'Pastoral ""2026""');

    assert.strictEqual(coreHelpers.escapeHtml('<img src=x onerror="alert(1)">'), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
    assert.strictEqual(coreHelpers.sanitizeMediaUrl('javascript:alert(1)'), '');
    assert.strictEqual(coreHelpers.sanitizeMediaUrl('data:text/html,<script>1</script>'), '');
    assert.strictEqual(coreHelpers.sanitizeMediaUrl('data:image/png;base64,AAAA'), 'data:image/png;base64,AAAA');
    assert.strictEqual(coreHelpers.sanitizeMediaUrl('https://example.com/a.png'), 'https://example.com/a.png');
  });

  // 4. Drawer: llamada sin events/litInfo, cierre al eliminar/cambiar vista y refresco tras editar (ERR-UI-02, ERR-UI-16)
  await check('4. openDayDetailDrawer resuelve events/litInfo si se omiten, cierra backdrop al navegar y refresca al editar', async () => {
    const h = createMockDomHarness({
      events: [
        { id: 'ev1', title: 'Reunión <script>xss</script>', date: '2026-05-15', category: 'Reunión', checklist: [] }
      ],
      settings: {
        customCelebrations: [{ id: 'c1', month: 5, day: 15, name: 'Patrono <img src=x>', rank: 'solemnidad', color: 'Blanco' }],
        cloud: {}
      }
    });
    await h.boot();
    const api = h.ctx.__TEST_API__;

    // Llamar sin events ni litInfo (como .dash-open-prep-btn)
    api.openDayDetailDrawer('2026-05-15');
    const drawer = h.elementsById.get('cal-day-drawer');
    const backdrop = h.elementsById.get('cal-drawer-backdrop');
    const listHtml = h.elementsById.get('drawer-events-list').innerHTML;

    assert.strictEqual(drawer.style.display, 'flex', 'Drawer debe abrirse sin TypeError');
    assert.strictEqual(backdrop.style.display, 'block', 'Backdrop debe mostrarse');
    assert(listHtml.includes('cat-reunion'), 'Debe renderizar categoría normalizada sin tilde cat-reunion');
    assert(!listHtml.includes('<script>xss</script>'), 'Debe escapar título de evento en drawer');
    assert(listHtml.includes('&lt;script&gt;xss&lt;/script&gt;'));

    // Cambiar de vista debe cerrar drawer y backdrop
    api.switchView('dashboard');
    assert.strictEqual(drawer.style.display, 'none', 'switchView debe cerrar drawer');
    assert.strictEqual(backdrop.style.display, 'none', 'switchView debe cerrar backdrop');

    // Reabrir, editar evento y verificar refresco automático del drawer
    api.openDayDetailDrawer('2026-05-15');
    const editBtn = h.elementsById.get('drawer-events-list').querySelector('.edit-event-btn');
    assert(editBtn, 'Debe haber botón editar en el drawer');
    editBtn.click();
    h.elementsById.get('modal-ev-title').value = 'Reunión Actualizada';
    h.elementsById.get('modal-save-btn').click();
    const refreshedHtml = h.elementsById.get('drawer-events-list').innerHTML;
    assert(refreshedHtml.includes('Reunión Actualizada'), 'El drawer abierto debe refrescarse tras editar');

    // Eliminar evento desde el drawer debe cerrar drawer y backdrop
    const delBtn = h.elementsById.get('drawer-events-list').querySelector('.delete-event-btn');
    delBtn.click();
    h.elementsById.get('modal-save-btn').click(); // Confirmar diálogo
    assert.strictEqual(drawer.style.display, 'none', 'Eliminar desde drawer debe cerrar drawer');
    assert.strictEqual(backdrop.style.display, 'none', 'Eliminar desde drawer debe cerrar backdrop');
  });

  // 5. Guiones: wordLiturgy.homilyNotes preservado en editar/guardar y al cargar plantilla (ERR-LOG-30)
  await check('5. openScriptEditorModal y script-editor-save-btn preservan y cargan wordLiturgy.homilyNotes', async () => {
    const h = createMockDomHarness({
      liturgicalScripts: [{
        id: 'sc1',
        title: 'Misa Original',
        type: 'Misa Escolar',
        date: '2026-06-01',
        wordLiturgy: {
          wordCommentary: 'Com.',
          firstReading: '1ra.',
          psalm: 'Salmo',
          gospel: 'Evangelio',
          homilyNotes: 'Notas importantes de homilía'
        },
        petitions: [],
        offertory: { offerings: [] },
        communion: {},
        concludingRites: {}
      }],
      settings: { cloud: {} }
    });
    await h.boot();
    const api = h.ctx.__TEST_API__;

    const script = api.getState().liturgicalScripts[0];
    api.openScriptEditorModal(script);
    assert.strictEqual(h.elementsById.get('script-input-homily-notes').value, 'Notas importantes de homilía');

    h.elementsById.get('script-input-title').value = 'Misa Editada';
    h.elementsById.get('script-editor-save-btn').click();

    const saved = api.getState().liturgicalScripts.find(s => s.id === 'sc1');
    assert.strictEqual(saved.title, 'Misa Editada');
    assert.strictEqual(saved.wordLiturgy.homilyNotes, 'Notas importantes de homilía', 'homilyNotes debe conservarse al guardar');

    // Cargar catálogo de plantillas y verificar carga de homilyNotes vía .btn-load-tmpl
    await api.openLiturgicalTemplatesModal();
    h.elementsById.get('script-input-homily-notes').value = '';
    h.tmplBtn.click();
    assert.strictEqual(
      h.elementsById.get('script-input-homily-notes').value,
      'Puntos clave de homilía desde plantilla',
      '.btn-load-tmpl debe poblar homilyNotes'
    );
  });

  // 6. Chat IA: race condition en currentChatAbortController, conservación de userMsg y listeners sin duplicar (ERR-LOG-22, ERR-UI-16)
  await check('6. Chat IA evita race condition al abortar/reemplazar, conserva userMsg y no duplica listeners en #link-get-gemini-key', async () => {
    let callCount = 0;
    let resolveFirst;
    let resolveSecond;
    const h = createMockDomHarness({
      chat: [],
      settings: { cloud: { provider: 'gemini', apiKey: 'AIzaSyTestKey1234567890', model: 'gemini-2.5-flash' } }
    }, {
      startChatImpl: async () => {
        callCount++;
        if (callCount === 1) {
          return new Promise(res => { resolveFirst = res; });
        }
        if (callCount === 2) {
          return new Promise(res => { resolveSecond = res; });
        }
        return { success: false, error: 'Error de red simulado' };
      }
    });
    await h.boot();
    const api = h.ctx.__TEST_API__;

    // A) Listeners duplicados en #link-get-gemini-key
    api.renderSettingsView();
    api.renderSettingsView();
    api.updateSettingsProviderUI('gemini');
    h.elementsById.get('link-get-gemini-key').click();
    assert.strictEqual(h.externalCalls.length, 1, 'No debe registrar listeners duplicados en #link-get-gemini-key');

    // B) Race condition: enviar petición 1 -> detener -> enviar petición 2 -> resolver petición 1 tarde
    h.elementsById.get('chat-textarea').value = 'Primer mensaje';
    const p1 = api.sendMessage();
    await h.elementsById.get('chat-btn-stop').click();

    const stateAfterStop = api.getState();
    assert.strictEqual(stateAfterStop.chat.length, 1, 'userMsg debe conservarse tras detener');
    assert.strictEqual(stateAfterStop.chat[0].role, 'user');
    assert.strictEqual(stateAfterStop.chat[0].content, 'Primer mensaje');
    assert(h.elementsById.get('chat-messages-area').innerHTML.includes('chat-retry-msg-btn'), 'Debe mostrar botón Reintentar tras abortar');

    h.elementsById.get('chat-textarea').value = 'Segundo mensaje';
    const p2 = api.sendMessage();
    assert.strictEqual(h.elementsById.get('chat-btn-stop').style.display, 'inline-flex', 'Botón detener debe estar visible en petición 2');

    // Resolver petición 1 tarde: NO debe limpiar estado de petición 2 ni inyectar respuesta vieja
    resolveFirst({ success: true, response: { role: 'assistant', content: 'Respuesta tardía 1' } });
    await p1;
    assert.strictEqual(h.elementsById.get('chat-btn-stop').style.display, 'inline-flex', 'Petición 1 tardía no debe ocultar botón detener de petición 2');
    assert(!api.getState().chat.some(m => m.content === 'Respuesta tardía 1'), 'Respuesta tardía no debe contaminar chat activo');

    resolveSecond({ success: true, response: { role: 'assistant', content: 'Respuesta 2' } });
    await p2;
    assert.strictEqual(api.getState().chat[api.getState().chat.length - 1].content, 'Respuesta 2');

    // C) Error de red: conserva userMsg y muestra botón Reintentar
    h.elementsById.get('chat-textarea').value = 'Mensaje que falla';
    await api.sendMessage();
    const chatArr = api.getState().chat;
    assert(chatArr.some(m => m.role === 'user' && m.content === 'Mensaje que falla'), 'userMsg debe conservarse cuando falla la petición');
    assert(h.elementsById.get('chat-messages-area').innerHTML.includes('chat-retry-msg-btn'), 'Debe incluir botón Reintentar tras error');
  });

  // 7. #mobile-refresh-btn offline check (ERR-UI-18)
  await check('7. #mobile-refresh-btn verifica navigator.onLine antes de borrar caché o desregistrar SW', async () => {
    const hOffline = createMockDomHarness({ settings: { cloud: {} } }, { onLine: false });
    await hOffline.boot();
    await hOffline.elementsById.get('mobile-refresh-btn').click();
    assert.strictEqual(hOffline.cacheDeletes.length, 0, 'Offline no debe borrar caches');
    assert.strictEqual(hOffline.swUnregisters.length, 0, 'Offline no debe desregistrar Service Workers');
    assert.strictEqual(hOffline.getReloadCalls(), 0, 'Offline no debe recargar página');
    assert(hOffline.toasts.some(t => String(t.html || t).includes('Sin conexión')), 'Debe mostrar aviso amigable offline');
  });

  // 8. Cancionero tab Adoración en ambos HTML, filtro funcional y checks de paridad/iOS/CSP (IMP-FIX-22)
  await check('8. Cancionero incluye filtro Adoración funcional, paridad exacta y sin lookbehinds', async () => {
    const h = createMockDomHarness({
      songs: [
        { id: 's1', title: 'Canto Entrada', category: 'Entrada', key: 'C', lyricsWithChords: 'Hola' },
        { id: 's2', title: 'Adorarte', category: 'Adoración', key: 'G', lyricsWithChords: 'Santo' },
        { id: 's3', title: 'Cara a Cara', category: 'Comunión', season: 'Adoración', key: 'C', lyricsWithChords: 'Señor' }
      ],
      settings: { cloud: {} }
    });
    await h.boot();
    const adoracionTab = h.songTabs.find(t => t.dataset.category === 'Adoración');
    assert(adoracionTab, 'Debe existir tab Adoración');
    adoracionTab.click();
    const songsHtml = h.elementsById.get('songs-list-container').innerHTML;
    assert(songsHtml.includes('Adorarte') && songsHtml.includes('Cara a Cara'), 'Filtro Adoración debe mostrar cantos de Adoración');
    assert(!songsHtml.includes('Canto Entrada'), 'Filtro Adoración no debe mostrar cantos de Entrada');
    assert(songsHtml.includes('badge-adoracion'), 'Debe asignar badge-adoracion');

    for (const htmlRel of ['renderer/index.html', 'web/app/index.html']) {
      const html = fs.readFileSync(path.join(ROOT, htmlRel), 'utf8');
      assert(html.includes('data-category="Adoración"'), `${htmlRel} debe incluir botón de filtro Adoración`);
      assert(html.includes('id="script-input-homily-notes"'), `${htmlRel} debe incluir textarea de homilía`);
      assert(!/\son[a-z]+\s*=/i.test(html), `${htmlRel} no debe tener handlers inline`);
    }

    const sharedSrc = fs.readFileSync(path.join(ROOT, 'shared/app-core.js'), 'utf8');
    const deskSrc = fs.readFileSync(path.join(ROOT, 'renderer/app-core.js'), 'utf8');
    const pwaSrc = fs.readFileSync(path.join(ROOT, 'web/app/app-core.js'), 'utf8');
    assert.strictEqual(sharedSrc.replace(/\r\n/g, '\n'), deskSrc.replace(/\r\n/g, '\n'), 'shared/app-core.js == renderer/app-core.js');
    assert.strictEqual(sharedSrc.replace(/\r\n/g, '\n'), pwaSrc.replace(/\r\n/g, '\n'), 'shared/app-core.js == web/app/app-core.js');
    assert(!/\(\?<[=!]/.test(sharedSrc), 'shared/app-core.js no debe usar lookbehind en regex (Safari iOS)');
  });

  console.log(`\nResultado prod-corefixes: ${passed} pasadas, 0 fallidas.\n`);
}

runTests().catch(err => {
  console.error(err);
  process.exit(1);
});
