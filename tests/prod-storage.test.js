/**
 * tests/prod-storage.test.js
 * Pruebas unitarias autónomas para persistencia PWA (IndexedDB, fallback, migración, cuota y persistData)
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

function createInMemoryIndexedDbShim(options = {}) {
  const databases = new Map();

  function cloneVal(v) {
    return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  }

  function makeQuotaError() {
    const err = new Error('QuotaExceededError');
    err.name = 'QuotaExceededError';
    err.code = 22;
    return err;
  }

  return {
    _databases: databases,
    open(name, _version) {
      if (options.throwOnOpen) {
        throw new Error('SecurityError: IndexedDB disabled in private mode');
      }
      const req = {
        result: null,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        onblocked: null
      };

      setTimeout(() => {
        if (options.failOpen) {
          req.error = new Error('InvalidStateError: IDB open failed');
          if (typeof req.onerror === 'function') req.onerror({ target: req });
          return;
        }

        let dbState = databases.get(name);
        const isUpgrade = !dbState;
        if (!dbState) {
          dbState = { stores: new Map() };
          databases.set(name, dbState);
        }

        const db = {
          name,
          objectStoreNames: {
            contains: (storeName) => dbState.stores.has(storeName)
          },
          createObjectStore: (storeName) => {
            if (!dbState.stores.has(storeName)) {
              dbState.stores.set(storeName, new Map());
            }
          },
          close: () => {},
          transaction: (storeName, _mode) => {
            const storeMap = dbState.stores.get(storeName);
            if (!storeMap) throw new Error(`NotFoundError: missing store ${storeName}`);
            const tx = {
              error: null,
              oncomplete: null,
              onerror: null,
              onabort: null,
              objectStore: () => ({
                get: (key) => {
                  const r = { result: undefined, error: null, onsuccess: null, onerror: null };
                  setTimeout(() => {
                    if (options.failGetForKey && options.failGetForKey === key) {
                      r.result = undefined;
                    } else {
                      r.result = storeMap.has(key) ? cloneVal(storeMap.get(key)) : undefined;
                    }
                    if (typeof r.onsuccess === 'function') r.onsuccess({ target: r });
                    if (typeof tx.oncomplete === 'function') tx.oncomplete({ target: tx });
                  }, 0);
                  return r;
                },
                put: (value, key) => {
                  const r = { result: key, error: null, onsuccess: null, onerror: null };
                  setTimeout(() => {
                    const shouldFailQuota = typeof options.quotaOnPut === 'function'
                      ? options.quotaOnPut(storeName, key, value)
                      : false;
                    if (shouldFailQuota) {
                      const qErr = makeQuotaError();
                      r.error = qErr;
                      tx.error = qErr;
                      if (typeof r.onerror === 'function') r.onerror({ target: r });
                      if (typeof tx.onerror === 'function') tx.onerror({ target: tx });
                      return;
                    }
                    storeMap.set(String(key), cloneVal(value));
                    if (typeof r.onsuccess === 'function') r.onsuccess({ target: r });
                    if (typeof tx.oncomplete === 'function') tx.oncomplete({ target: tx });
                  }, 0);
                  return r;
                },
                delete: (key) => {
                  const r = { result: undefined, error: null, onsuccess: null, onerror: null };
                  setTimeout(() => {
                    storeMap.delete(String(key));
                    if (typeof r.onsuccess === 'function') r.onsuccess({ target: r });
                    if (typeof tx.oncomplete === 'function') tx.oncomplete({ target: tx });
                  }, 0);
                  return r;
                },
                getAllKeys: () => {
                  const r = { result: [], error: null, onsuccess: null, onerror: null };
                  setTimeout(() => {
                    r.result = Array.from(storeMap.keys());
                    if (typeof r.onsuccess === 'function') r.onsuccess({ target: r });
                    if (typeof tx.oncomplete === 'function') tx.oncomplete({ target: tx });
                  }, 0);
                  return r;
                }
              })
            };
            return tx;
          }
        };

        req.result = db;
        if (isUpgrade && typeof req.onupgradeneeded === 'function') {
          req.onupgradeneeded({ target: req });
        }
        if (typeof req.onsuccess === 'function') {
          req.onsuccess({ target: req });
        }
      }, 0);

      return req;
    }
  };
}

function createMemoryLocalStorage(seed = {}, opts = {}) {
  const map = new Map(Object.entries(seed));
  return {
    _map: map,
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      if (typeof opts.quotaOnSet === 'function' && opts.quotaOnSet(k, String(v))) {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        err.code = 22;
        throw err;
      }
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    }
  };
}

function loadAdapterWithIdb({ indexedDB, localStorage, storagePersist } = {}) {
  let persistCalls = 0;
  const sandbox = {
    console,
    Math, Date, Array, Object, String, Number, Boolean, JSON, Map, Set, Promise, RegExp, Error, URL, Blob,
    setTimeout, clearTimeout,
    indexedDB,
    localStorage,
    navigator: {
      onLine: true,
      userAgent: 'NodeStorageTest',
      storage: storagePersist || {
        persist: async () => {
          persistCalls++;
          return true;
        }
      }
    },
    PastoralSongData: require(path.join(ROOT, 'song-data.js')),
    PastoralTemplates: require(path.join(ROOT, 'liturgical-templates.js'))
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.document = {
    createElement: () => ({ click() {}, remove() {} }),
    body: { appendChild() {}, removeChild() {} },
    addEventListener() {}
  };

  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'web/app/pastoral-idb-store.js'), 'utf8'), sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'web/app/pastoral-pwa-adapter.js'), 'utf8'), sandbox);

  return {
    sandbox,
    pwa: sandbox.pastoral,
    store: sandbox.PastoralIdbStore,
    getPersistCalls: () => persistCalls
  };
}

async function runTests() {
  // 1. PastoralIdbStore básico con shim en memoria (db 'pastoral-pwa', stores 'kv' y 'backups')
  {
    const idb = createInMemoryIndexedDbShim();
    const ls = createMemoryLocalStorage();
    const { store } = loadAdapterWithIdb({ indexedDB: idb, localStorage: ls });

    assert.strictEqual(store.DB_NAME, 'pastoral-pwa');
    assert.deepStrictEqual(Array.from(store.STORES), ['kv', 'backups']);

    await store.set('kv', 'alpha', { count: 42 });
    assert.deepStrictEqual(JSON.parse(JSON.stringify(await store.get('kv', 'alpha'))), { count: 42 });
    assert.deepStrictEqual(Array.from(await store.keys('kv')), ['alpha']);
    await store.delete('kv', 'alpha');
    assert.strictEqual(await store.get('kv', 'alpha'), null);
    assert.strictEqual(store.isUsingFallback(), false);
    assert(idb._databases.has('pastoral-pwa'), 'Debe abrir BD pastoral-pwa');
  }

  // 2. Fallback automático a localStorage si indexedDB falla al abrir (Safari privado)
  {
    const idbFail = createInMemoryIndexedDbShim({ failOpen: true });
    const ls = createMemoryLocalStorage();
    const { pwa, store } = loadAdapterWithIdb({ indexedDB: idbFail, localStorage: ls });

    const data = await pwa.getData();
    assert(Array.isArray(data.notes), 'Debe cargar datos iniciales en modo fallback');
    assert.strictEqual(store.isUsingFallback(), true, 'Debe activar fallback cuando indexedDB falla');

    data.notes.push({ id: 'fb-1', title: 'Nota Safari Privado', body: 'ok', tags: [] });
    const saveRes = await pwa.saveData(data, false);
    assert.strictEqual(saveRes.success, true);

    const reloaded = await pwa.getData();
    assert(reloaded.notes.some(n => n.id === 'fb-1'), 'Debe leer nota guardada desde fallback localStorage');
  }

  // 3. Fallback si indexedDB.open lanza excepción síncrona o no existe indexedDB
  {
    const idbThrow = createInMemoryIndexedDbShim({ throwOnOpen: true });
    const ls = createMemoryLocalStorage();
    const { store } = loadAdapterWithIdb({ indexedDB: idbThrow, localStorage: ls });
    await store.set('kv', 'k1', { ok: true });
    assert.strictEqual(store.isUsingFallback(), true);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(await store.get('kv', 'k1'))), { ok: true });
  }

  // 4. Migración única desde localStorage ('pastoral_app_data_v2' y 'pastoral_app_backups_v2') + navigator.storage.persist() una vez
  {
    const idb = createInMemoryIndexedDbShim();
    const legacyData = {
      notes: [{ id: 'leg-n1', title: 'Nota Legacy', content: 'Contenido legacy', tags: [] }],
      events: [],
      tasks: [],
      groups: [],
      persons: [],
      songs: [],
      liturgicalScripts: [],
      settings: { pastorName: 'P. Miguel', schoolName: 'San José' }
    };
    const legacyBackups = [
      {
        filename: 'pastoral-2026-10-01_10-00-00.json',
        createdAt: '2026-10-01T10:00:00.000Z',
        sizeBytes: 120,
        data: JSON.stringify(legacyData)
      }
    ];
    const ls = createMemoryLocalStorage({
      pastoral_app_data_v2: JSON.stringify(legacyData),
      pastoral_app_backups_v2: JSON.stringify(legacyBackups)
    });

    const { pwa, store, getPersistCalls } = loadAdapterWithIdb({ indexedDB: idb, localStorage: ls });
    const loaded = await pwa.getData();
    assert.strictEqual(loaded.notes[0].id, 'leg-n1');
    assert.strictEqual(loaded.notes[0].body, 'Contenido legacy');
    assert.strictEqual(ls.getItem('pastoral_app_backups_v2'), null, 'Debe liberar pastoral_app_backups_v2 tras verificar en IDB');
    assert(await store.get('kv', 'pastoral_idb_migrated_v1'), 'Debe guardar bandera de migración');
    assert.strictEqual(getPersistCalls(), 1, 'Debe llamar navigator.storage.persist() una vez');

    const bkList = await pwa.backups.list();
    assert.strictEqual(bkList.success, true);
    assert.strictEqual(bkList.backups.length, 1);
    assert.strictEqual(bkList.backups[0].filename, 'pastoral-2026-10-01_10-00-00.json');

    // Modificar localStorage legacy después de migrar: segunda llamada NO debe re-migrar ni sobrescribir IDB
    ls.setItem('pastoral_app_data_v2', JSON.stringify({ notes: [{ id: 'overwrite-attempt', title: 'X' }] }));
    loaded.notes.push({ id: 'new-idb-note', title: 'Nueva en IDB', body: 'ok', tags: [] });
    await pwa.saveData(loaded, false);

    const loadedAgain = await pwa.getData();
    assert(loadedAgain.notes.some(n => n.id === 'new-idb-note'));
    assert(!loadedAgain.notes.some(n => n.id === 'overwrite-attempt'));
    assert.strictEqual(getPersistCalls(), 1, 'navigator.storage.persist() debe seguir en 1 llamada');
  }

  // 5. Si falla la verificación de escritura de backups en IDB, NO se debe liberar pastoral_app_backups_v2
  {
    const idb = createInMemoryIndexedDbShim({ failGetForKey: 'pastoral-2026-10-01_10-00-00.json' });
    const ls = createMemoryLocalStorage({
      pastoral_app_backups_v2: JSON.stringify([
        { filename: 'pastoral-2026-10-01_10-00-00.json', createdAt: '2026-10-01T10:00:00.000Z', data: '{}' }
      ])
    });
    const { pwa, store } = loadAdapterWithIdb({ indexedDB: idb, localStorage: ls });
    await pwa.getData();
    assert.notStrictEqual(ls.getItem('pastoral_app_backups_v2'), null, 'No debe borrar backups legacy si falla verificación');
    assert.strictEqual(await store.get('kv', 'pastoral_idb_migrated_v1'), null, 'No debe marcar migrado si falló verificación');
  }

  // 6. QuotaExceededError en saveData (IDB y fallback localStorage) -> { success: false, error: 'Almacenamiento lleno...' }
  {
    const idb = createInMemoryIndexedDbShim({
      quotaOnPut: (storeName, key) => storeName === 'kv' && key === 'pastoral_app_data_v2'
    });
    const ls = createMemoryLocalStorage();
    const { pwa } = loadAdapterWithIdb({ indexedDB: idb, localStorage: ls });
    const data = await pwa.getData();
    const res = await pwa.saveData(data, false);
    assert.strictEqual(res.success, false);
    assert(res.error && res.error.startsWith('Almacenamiento lleno'), `Error esperado de cuota en IDB, obtenido: ${res.error}`);

    const lsQuota = createMemoryLocalStorage({}, {
      quotaOnSet: (k) => k.includes('pastoral_app_data_v2')
    });
    const { pwa: pwaLs } = loadAdapterWithIdb({ indexedDB: undefined, localStorage: lsQuota });
    const resLs = await pwaLs.saveData(data, false);
    assert.strictEqual(resLs.success, false);
    assert(resLs.error && resLs.error.startsWith('Almacenamiento lleno'), `Error esperado de cuota en fallback LS, obtenido: ${resLs.error}`);
  }

  // 7. Operaciones completas de backups en IDB (create, restore, delete) + cuota en backups
  {
    const idb = createInMemoryIndexedDbShim();
    const ls = createMemoryLocalStorage();
    const { pwa } = loadAdapterWithIdb({ indexedDB: idb, localStorage: ls });

    const data = await pwa.getData();
    data.notes = [{ id: 'snap-1', title: 'Antes de borrar', body: 'ok', tags: [] }];
    await pwa.saveData(data, false);

    const created = await pwa.backups.create();
    assert.strictEqual(created.success, true);

    data.notes = [];
    await pwa.saveData(data, false);

    const restored = await pwa.backups.restore(created.filename);
    assert.strictEqual(restored.success, true);
    assert.strictEqual(restored.data.notes[0].id, 'snap-1');

    const deleted = await pwa.backups.delete(created.filename);
    assert.strictEqual(deleted.success, true);
    const listAfter = await pwa.backups.list();
    assert.strictEqual(listAfter.backups.length, 0);
  }

  // 8. web/app/app-core.js declara isProcessingRemoteUpdate, lo maneja en persistData y onDataUpdate, y muestra toast en cuota
  {
    const appSrc = fs.readFileSync(path.join(ROOT, 'web/app/app-core.js'), 'utf8');
    assert(/\blet\s+isProcessingRemoteUpdate\s*=\s*false\s*;/.test(appSrc), 'web/app/app-core.js debe declarar let isProcessingRemoteUpdate = false;');
    assert(/isProcessingRemoteUpdate\s*=\s*true\s*;/.test(appSrc), 'web/app/app-core.js debe activar isProcessingRemoteUpdate en onDataUpdate');
    assert(/isProcessingRemoteUpdate\s*=\s*false\s*;/.test(appSrc), 'web/app/app-core.js debe restaurar isProcessingRemoteUpdate');

    // Extraer compactChatForStorage y persistData y ejecutarlos en VM para verificar cero ReferenceError y toast de cuota
    const match = appSrc.match(/let isProcessingRemoteUpdate = false;[\s\S]*?async function persistData\(\) \{[\s\S]*?\n  \}/);
    assert(match, 'Debe poder aislar persistData() en web/app/app-core.js');

    const toasts = [];
    let savedPayload = null;
    const vmCtx = {
      console,
      state: { chat: [], notes: [{ id: 'n1', title: 'Hola' }] },
      window: {
        pastoral: {
          saveData: async (data, push) => {
            savedPayload = { data, push };
            return { success: false, quotaExceeded: true, error: 'Almacenamiento lleno: libera espacio.' };
          }
        }
      },
      showToast: (msg, type) => toasts.push({ msg, type })
    };
    vm.createContext(vmCtx);
    vm.runInContext(match[0], vmCtx);
    await vmCtx.persistData();
    assert(savedPayload && savedPayload.push === true, 'persistData debe llamar saveData sin ReferenceError y con push=true');
    assert.strictEqual(toasts.length, 1);
    assert.strictEqual(toasts[0].type, 'error');
    assert(toasts[0].msg.includes('Almacenamiento lleno'), 'Debe mostrar toast claro cuando hay error de cuota');
  }

  // 9. index.html y sw.js referencian pastoral-idb-store.js?v=2.7.0
  {
    const indexHtml = fs.readFileSync(path.join(ROOT, 'web/app/index.html'), 'utf8');
    const idbPos = indexHtml.indexOf('<script src="pastoral-idb-store.js?v=2.7.0"></script>');
    const adapterPos = indexHtml.indexOf('<script src="pastoral-pwa-adapter.js?v=2.7.0"></script>');
    assert(idbPos !== -1, 'web/app/index.html debe incluir pastoral-idb-store.js?v=2.7.0');
    assert(idbPos < adapterPos, 'pastoral-idb-store.js debe cargarse antes de pastoral-pwa-adapter.js');

    const swSrc = fs.readFileSync(path.join(ROOT, 'web/app/sw.js'), 'utf8');
    assert(swSrc.includes("'./pastoral-idb-store.js?v=2.7.0'"), 'web/app/sw.js debe precachear ./pastoral-idb-store.js?v=2.7.0');
  }

  console.log('prod-storage.test.js: todas las aserciones pasaron.');
}

runTests().catch((err) => {
  console.error('FALLO en prod-storage.test.js:', err);
  process.exit(1);
});
