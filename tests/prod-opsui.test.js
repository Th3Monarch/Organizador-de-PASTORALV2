/**
 * tests/prod-opsui.test.js
 * Pruebas unitarias y de integración para Diagnóstico, Cola Offline y RBAC visual (opsui)
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const ROOT = path.resolve(__dirname, '..');

async function run() {
  // 1. Logger circular, redacción, persistencia localStorage + PastoralIdbStore y captura global
  {
    const LoggerMod = require(path.join(ROOT, 'web/app/pastoral-logger.js'));
    const memStorage = new Map();
    const idbWrites = [];

    global.localStorage = {
      getItem: (k) => (memStorage.has(k) ? memStorage.get(k) : null),
      setItem: (k, v) => memStorage.set(k, String(v)),
      removeItem: (k) => memStorage.delete(k)
    };
    global.PastoralIdbStore = {
      async get(_store, key) {
        return idbWrites.length ? idbWrites[idbWrites.length - 1][key] : null;
      },
      async set(_store, key, val) {
        idbWrites.push({ [key]: val });
      }
    };

    const logger = new LoggerMod.PastoralLogger();
    for (let i = 0; i < 560; i++) {
      logger.info(`Entrada #${i}`);
    }
    const entries = logger.getEntries();
    assert.strictEqual(entries.length, 500, 'El buffer circular debe conservar exactamente 500 entradas');
    assert.strictEqual(entries[0].message, 'Entrada #60', 'Debe descartar las entradas más antiguas');
    assert.strictEqual(entries[499].message, 'Entrada #559', 'Debe conservar la entrada más reciente');

    const redactedEntry = logger.error(
      'Fallo AIzaSyDummySecretKey1234567890123 y usuario coord@colegio.cl con Bearer tok_abc12345678',
      { apiKey: 'AQ.SecretGeminiKey1234567890', email: 'docente@colegio.cl', detail: 'sk-or-v1-secret123456' }
    );
    assert(!redactedEntry.message.includes('AIzaSyDummySecretKey1234567890123'), 'Debe redactar apiKey AIza en mensaje');
    assert(!redactedEntry.message.includes('coord@colegio.cl'), 'Debe redactar email en mensaje');
    assert(!redactedEntry.message.includes('tok_abc12345678'), 'Debe redactar Bearer token en mensaje');
    assert.strictEqual(redactedEntry.context.apiKey, '[REDACTED]', 'Debe redactar clave apiKey en contexto');
    assert.strictEqual(redactedEntry.context.email, '[REDACTED]', 'Debe redactar clave email en contexto');
    assert(!redactedEntry.context.detail.includes('sk-or-v1-secret123456'), 'Debe redactar clave sk-or en contexto');

    const storedRaw = memStorage.get('pastoral_logs_v1');
    assert(storedRaw, 'Debe persistir logs en localStorage pastoral_logs_v1');
    const storedArr = JSON.parse(storedRaw);
    assert.strictEqual(storedArr.length, 500);
    assert(idbWrites.length > 0, 'Debe persistir en PastoralIdbStore cuando existe');

    // Captura window.onerror y unhandledrejection
    const listeners = {};
    const mockWindow = {
      onerror: null,
      addEventListener: (evt, fn) => { listeners[evt] = fn; }
    };
    logger.attachGlobalHandlers(mockWindow);
    mockWindow.onerror('Crash AIzaSyLeak123456789012345678', 'app.js', 42, 7, new Error('Boom'));
    listeners.unhandledrejection({ reason: new Error('Promise fail user@colegio.cl') });
    const afterGlobal = logger.getEntries();
    assert(afterGlobal[afterGlobal.length - 2].level === 'error');
    assert(!afterGlobal[afterGlobal.length - 2].message.includes('AIzaSyLeak123456789012345678'));
    assert(afterGlobal[afterGlobal.length - 1].message.includes('UnhandledRejection'));
    assert(!afterGlobal[afterGlobal.length - 1].message.includes('user@colegio.cl'));

    // Payload de diagnóstico sin contenido
    const diag = await LoggerMod.buildDiagnosticsPayload({
      appVersion: '2.6.0',
      state: {
        notes: [{ id: 'n1', title: 'Secreto Privado', body: 'Texto confidencial' }],
        events: [{ id: 'e1', title: 'Misa' }],
        tasks: [],
        groups: [],
        persons: [{ id: 'p1', name: 'Ana' }],
        songs: [{ id: 's1', title: 'Canto' }],
        liturgicalScripts: [],
        chat: [{ role: 'user', content: 'Hola' }],
        deletedIds: { x1: Date.now() }
      },
      logger,
      nav: {
        userAgent: 'TestBrowser/1.0',
        onLine: true,
        storage: { estimate: async () => ({ quota: 1000000, usage: 25000 }) }
      },
      cachesApi: { keys: async () => ['pastoral-pwa-v2.6.0'] }
    });
    assert.strictEqual(diag.appVersion, '2.6.0');
    assert.strictEqual(diag.userAgent, 'TestBrowser/1.0');
    assert.strictEqual(diag.online, true);
    assert.strictEqual(diag.swCacheVersion, 'pastoral-pwa-v2.6.0');
    assert.strictEqual(diag.storageEstimate.usage, 25000);
    assert.strictEqual(diag.collectionCounts.notes, 1);
    assert.strictEqual(diag.collectionCounts.events, 1);
    assert.strictEqual(diag.collectionCounts.persons, 1);
    assert.strictEqual(diag.logs.length, 500);
    const diagJson = JSON.stringify(diag);
    assert(!diagJson.includes('Secreto Privado'), 'El diagnóstico no debe incluir contenido de notas');
    assert(!diagJson.includes('Texto confidencial'), 'El diagnóstico no debe incluir cuerpo de notas');

    delete global.localStorage;
    delete global.PastoralIdbStore;
  }

  // 2. Verificar compatibilidad Safari iOS (sin lookbehind) y registro en sw.js / index.html
  {
    const loggerSrc = fs.readFileSync(path.join(ROOT, 'web/app/pastoral-logger.js'), 'utf8');
    assert(!/\(\?<[!=]/.test(loggerSrc), 'pastoral-logger.js no debe usar lookbehind en regex (Safari iOS)');

    const swSrc = fs.readFileSync(path.join(ROOT, 'web/app/sw.js'), 'utf8');
    assert(swSrc.includes('./pastoral-logger.js?v=2.8.0'), 'sw.js debe precachear pastoral-logger.js?v=2.8.0');

    const htmlSrc = fs.readFileSync(path.join(ROOT, 'web/app/index.html'), 'utf8');
    assert(htmlSrc.includes('src="pastoral-logger.js?v=2.8.0"'), 'index.html debe cargar pastoral-logger.js?v=2.8.0');
    assert(htmlSrc.includes('id="btn-export-diagnostics"'), 'index.html debe incluir botón Exportar diagnóstico');
  }

  // 3. Log rotativo en main.js (5 archivos x 1 MB en userData/logs) y sin nuevas claves IPC en preload.js
  {
    const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'pastoral-opsui-main-'));
    const origLoad = Module._load;
    Module._load = function (req, parent, isMain) {
      if (req === 'electron') {
        return {
          app: { getPath: () => tmpUserData, whenReady: () => new Promise(() => {}), on: () => {}, quit: () => {} },
          BrowserWindow: function () {},
          ipcMain: { handle: () => {} },
          dialog: {}, shell: {}, Notification: { isSupported: () => false }, Menu: {}, MenuItem: {},
          safeStorage: { isEncryptionAvailable: () => false }
        };
      }
      return origLoad.apply(this, arguments);
    };
    let mainMod;
    try {
      delete require.cache[require.resolve(path.join(ROOT, 'main.js'))];
      mainMod = require(path.join(ROOT, 'main.js'));
      const testLogsDir = path.join(tmpUserData, 'logs');
      const rotLogger = mainMod.createRotatingFileLogger(testLogsDir, { maxFileBytes: 250, maxFiles: 5 });
      for (let i = 0; i < 30; i++) {
        rotLogger.error(`Error #${i} AIzaSySecretKey012345678901234567 a@b.cl`);
      }
      const files = fs.readdirSync(testLogsDir).filter(f => f.endsWith('.log')).sort();
      assert(files.length <= 5 && files.length >= 2, `Debe rotar hasta máximo 5 archivos (encontrados: ${files.join(', ')})`);
      assert(files.includes('main.log'), 'Debe existir main.log');
      assert(!files.includes('main.5.log'), 'No debe exceder 5 archivos (main.log + main.1..4.log)');
      const content = fs.readFileSync(path.join(testLogsDir, 'main.log'), 'utf8');
      assert(!content.includes('AIzaSySecretKey012345678901234567'), 'main.js logger debe redactar apiKey');
      assert(!content.includes('a@b.cl'), 'main.js logger debe redactar email');
      assert.strictEqual(mainMod.mainLogger.maxFileBytes, 1024 * 1024, 'Límite por archivo en producción debe ser 1 MB');
      assert.strictEqual(mainMod.mainLogger.maxFiles, 5, 'Máximo de archivos en producción debe ser 5');
    } finally {
      Module._load = origLoad;
      fs.rmSync(tmpUserData, { recursive: true, force: true });
    }
  }

  // 4. Cola offline en pastoral-firebase.js + paridad + insignias PWA
  {
    const fbRenderer = fs.readFileSync(path.join(ROOT, 'renderer/pastoral-firebase.js'), 'utf8');
    const fbWeb = fs.readFileSync(path.join(ROOT, 'web/app/pastoral-firebase.js'), 'utf8');
    assert.strictEqual(fbRenderer.replace(/\r\n/g, '\n'), fbWeb.replace(/\r\n/g, '\n'), 'pastoral-firebase.js debe ser byte-idéntico');

    const fbMod = require(path.join(ROOT, 'renderer/pastoral-firebase.js'));
    const svc = new fbMod.PastoralFirebaseService();
    let capturedMeta = null;
    svc.onStatusChange((_st, _u, _err, meta) => {
      capturedMeta = meta;
    });
    assert(capturedMeta && typeof capturedMeta.online === 'boolean', 'onStatusChange debe exponer syncDetails');
    assert.strictEqual(capturedMeta.hasPendingWrites, false);
    assert.strictEqual(capturedMeta.pendingWritesCount, 0);

    // Simular snapshot con escrituras pendientes offline y posterior sincronización
    let snapshotCb = null;
    svc.currentUser = { uid: 'u1', email: 'test@colegio.cl' };
    svc.db = {
      collection: () => ({
        doc: () => ({
          onSnapshot: () => () => {},
          collection: () => ({
            onSnapshot: (_opts, cb) => { snapshotCb = cb; return () => {}; }
          })
        })
      })
    };
    svc._startRealtimeSync();
    assert(typeof snapshotCb === 'function');

    svc.isOnline = false;
    snapshotCb({
      empty: false,
      metadata: { hasPendingWrites: true },
      docs: [
        { id: 'notes', metadata: { hasPendingWrites: true }, data: () => ({ items: [] }) },
        { id: 'events', metadata: { hasPendingWrites: true }, data: () => ({ items: [] }) }
      ],
      docChanges: () => []
    });
    let details = svc.getSyncDetails();
    assert.strictEqual(details.status, 'offline');
    assert.strictEqual(details.online, false);
    assert.strictEqual(details.hasPendingWrites, true);
    assert.strictEqual(details.pendingWritesCount, 2);

    svc.isOnline = true;
    snapshotCb({
      empty: false,
      metadata: { hasPendingWrites: false },
      docs: [
        { id: 'notes', metadata: { hasPendingWrites: false }, data: () => ({ items: [], writerClientId: svc.clientId }) }
      ],
      docChanges: () => [{ doc: { data: () => ({ writerClientId: svc.clientId }) } }]
    });
    details = svc.getSyncDetails();
    assert.strictEqual(details.status, 'synced');
    assert.strictEqual(details.hasPendingWrites, false);
    assert.strictEqual(details.pendingWritesCount, 0);
    assert(typeof details.lastSyncAt === 'number' && details.lastSyncAt > 0, 'Debe registrar lastSyncAt al sincronizar');

    const htmlSrc = fs.readFileSync(path.join(ROOT, 'web/app/index.html'), 'utf8');
    assert(htmlSrc.includes('id="sidebar-cloud-sync-badge"'), 'Sidebar debe tener insignia de sync');
    assert(htmlSrc.includes('id="mobile-cloud-sync-badge"'), 'Barra superior móvil debe tener insignia de sync');

    const appSrc = fs.readFileSync(path.join(ROOT, 'web/app/app-core.js'), 'utf8');
    assert(appSrc.includes('cambios pendientes') && appSrc.includes('Sin conexión') && appSrc.includes('Sincronizado'));
    assert(appSrc.includes('Última sincronización:'));
  }

  // 5. RBAC visual: atributos data-requires-edit, body.dataset.wsRole, canEdit y CSS
  {
    const htmlSrc = fs.readFileSync(path.join(ROOT, 'web/app/index.html'), 'utf8');
    for (const col of ['notes', 'events', 'tasks', 'groups', 'liturgicalScripts', 'songs', 'meta']) {
      assert(htmlSrc.includes(`data-requires-edit="${col}"`), `index.html debe marcar controles con data-requires-edit="${col}"`);
    }

    const cssSrc = fs.readFileSync(path.join(ROOT, 'web/app/styles-base.css'), 'utf8');
    assert(cssSrc.includes('/* === opsui === */'), 'styles-base.css debe tener sección /* === opsui === */');
    assert(cssSrc.includes('body[data-ws-role="coro"]'), 'styles-base.css debe deshabilitar controles para rol coro');
    assert(cssSrc.includes('body[data-ws-role="catequista"]'), 'styles-base.css debe deshabilitar controles para rol catequista');

    const appSrc = fs.readFileSync(path.join(ROOT, 'web/app/app-core.js'), 'utf8');
    assert(appSrc.includes('document.body.dataset.wsRole = ws.role'), 'app.js debe actualizar body.dataset.wsRole');
    assert(appSrc.includes('function canEdit(collection)'), 'app.js debe definir helper canEdit');
    assert(appSrc.includes('Tu rol (Coro) solo puede editar cantos y guiones'), 'app.js debe mostrar tooltip descriptivo para Coro');
  }

  console.log('prod-opsui.test.js: todas las aserciones pasaron.');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
