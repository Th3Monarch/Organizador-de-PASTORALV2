/**
 * pastoral-idb-store.js
 * Wrapper basado en Promesas sobre IndexedDB ('pastoral-pwa', stores 'kv' y 'backups')
 * con fallback automático a localStorage si IndexedDB no existe o falla (p. ej. Safari privado).
 */
(function (global) {
  'use strict';

  const DB_NAME = 'pastoral-pwa';
  const DB_VERSION = 1;
  const STORES = ['kv', 'backups'];

  function isQuotaExceededError(err) {
    if (!err) return false;
    if (err.name === 'QuotaExceededError' || err.name === 'NS_ERROR_DOM_QUOTA_REACHED') return true;
    if (err.code === 22 || err.code === 1014) return true;
    if (typeof err.message === 'string' && /quotaexceeded|quota exceeded|almacenamiento lleno/i.test(err.message)) {
      return true;
    }
    return false;
  }

  function createStore(options = {}) {
    const dbName = options.dbName || DB_NAME;
    const version = options.version || DB_VERSION;
    const stores = Array.isArray(options.stores) && options.stores.length ? options.stores.slice() : STORES.slice();
    const storeSet = new Set(stores);

    let fallbackMode = false;
    let dbPromise = null;
    const memoryFallback = new Map();

    function getIdbFactory() {
      if (options.indexedDB !== undefined) return options.indexedDB;
      return typeof global !== 'undefined' ? global.indexedDB : undefined;
    }

    function getLocalStorage() {
      if (options.localStorage !== undefined) return options.localStorage;
      try {
        return typeof global !== 'undefined' ? global.localStorage : undefined;
      } catch (_) {
        return undefined;
      }
    }

    function assertStoreName(storeName) {
      if (!storeSet.has(storeName)) {
        throw new Error(`Store desconocido: ${storeName}`);
      }
    }

    function lsValueKey(storeName, key) {
      return `pastoral_idb:${storeName}:${String(key)}`;
    }

    function lsIndexKey(storeName) {
      return `pastoral_idb_keys:${storeName}`;
    }

    function readLsIndex(ls, storeName) {
      try {
        const raw = ls.getItem(lsIndexKey(storeName));
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.map(String) : [];
      } catch (_) {
        return [];
      }
    }

    function writeLsIndex(ls, storeName, keysArr) {
      ls.setItem(lsIndexKey(storeName), JSON.stringify(keysArr));
    }

    function lsGet(storeName, key) {
      const ls = getLocalStorage();
      const k = lsValueKey(storeName, key);
      if (ls && typeof ls.getItem === 'function') {
        try {
          const raw = ls.getItem(k);
          if (raw === null || raw === undefined) return null;
          return JSON.parse(raw);
        } catch (err) {
          if (err instanceof SyntaxError) return null;
        }
      }
      return memoryFallback.has(k) ? memoryFallback.get(k) : null;
    }

    function lsSet(storeName, key, value) {
      const ls = getLocalStorage();
      const k = lsValueKey(storeName, key);
      const strKey = String(key);
      if (ls && typeof ls.setItem === 'function') {
        const serialized = JSON.stringify(value === undefined ? null : value);
        try {
          ls.setItem(k, serialized);
        } catch (err) {
          if (isQuotaExceededError(err)) throw err;
          // Si localStorage está bloqueado por seguridad, usar memoria
          memoryFallback.set(k, value === undefined ? null : value);
          return;
        }
        try {
          const idx = readLsIndex(ls, storeName);
          if (!idx.includes(strKey)) {
            idx.push(strKey);
            writeLsIndex(ls, storeName, idx);
          }
        } catch (idxErr) {
          if (isQuotaExceededError(idxErr)) {
            try { ls.removeItem(k); } catch (_) {}
            throw idxErr;
          }
        }
        return;
      }
      memoryFallback.set(k, value === undefined ? null : value);
    }

    function lsDelete(storeName, key) {
      const ls = getLocalStorage();
      const k = lsValueKey(storeName, key);
      const strKey = String(key);
      if (ls && typeof ls.removeItem === 'function') {
        try {
          ls.removeItem(k);
          const idx = readLsIndex(ls, storeName).filter(item => item !== strKey);
          writeLsIndex(ls, storeName, idx);
          return;
        } catch (_) {}
      }
      memoryFallback.delete(k);
    }

    function lsKeys(storeName) {
      const ls = getLocalStorage();
      const prefix = `pastoral_idb:${storeName}:`;
      if (ls && typeof ls.getItem === 'function') {
        try {
          const found = new Set();
          for (const k of readLsIndex(ls, storeName)) {
            if (ls.getItem(lsValueKey(storeName, k)) !== null) {
              found.add(k);
            }
          }
          if (typeof ls.length === 'number' && typeof ls.key === 'function') {
            for (let i = 0; i < ls.length; i++) {
              const fullKey = ls.key(i);
              if (typeof fullKey === 'string' && fullKey.startsWith(prefix)) {
                found.add(fullKey.slice(prefix.length));
              }
            }
          }
          return Array.from(found);
        } catch (_) {}
      }
      const memKeys = [];
      for (const fullKey of memoryFallback.keys()) {
        if (fullKey.startsWith(prefix)) {
          memKeys.push(fullKey.slice(prefix.length));
        }
      }
      return memKeys;
    }

    function openDb() {
      if (fallbackMode) return Promise.resolve(null);
      if (dbPromise) return dbPromise;

      const idb = getIdbFactory();
      if (!idb || typeof idb.open !== 'function') {
        fallbackMode = true;
        return Promise.resolve(null);
      }

      dbPromise = new Promise((resolve) => {
        let settled = false;
        const finishFallback = () => {
          if (settled) return;
          settled = true;
          fallbackMode = true;
          dbPromise = null;
          resolve(null);
        };

        try {
          const req = idb.open(dbName, version);
          if (!req) {
            finishFallback();
            return;
          }

          req.onupgradeneeded = (event) => {
            try {
              const db = (event && event.target && event.target.result) || req.result;
              if (!db) return;
              for (const name of stores) {
                if (!db.objectStoreNames || !db.objectStoreNames.contains(name)) {
                  db.createObjectStore(name);
                }
              }
            } catch (_) {
              finishFallback();
            }
          };

          req.onsuccess = (event) => {
            if (settled) return;
            const db = (event && event.target && event.target.result) || req.result;
            if (!db) {
              finishFallback();
              return;
            }
            try {
              db.onversionchange = () => {
                try { db.close(); } catch (_) {}
                dbPromise = null;
              };
            } catch (_) {}
            settled = true;
            resolve(db);
          };

          req.onerror = () => finishFallback();
          req.onblocked = () => finishFallback();
        } catch (_) {
          finishFallback();
        }
      });

      return dbPromise;
    }

    function runIdbRequest(db, storeName, mode, executor) {
      return new Promise((resolve, reject) => {
        let tx;
        let req;
        try {
          tx = db.transaction(storeName, mode);
          const objectStore = tx.objectStore(storeName);
          req = executor(objectStore, tx);
        } catch (err) {
          reject(err);
          return;
        }

        const hasTxComplete = mode === 'readwrite' && tx && ('oncomplete' in tx);
        let reqDone = false;
        let txDone = !hasTxComplete;
        let reqValue = undefined;
        let finished = false;

        function maybeResolve() {
          if (!finished && reqDone && txDone) {
            finished = true;
            resolve(reqValue);
          }
        }

        function fail(err) {
          if (finished) return;
          finished = true;
          reject(err || new Error('Error en operación de IndexedDB'));
        }

        if (req) {
          req.onsuccess = (event) => {
            reqValue = (event && event.target && 'result' in event.target)
              ? event.target.result
              : req.result;
            reqDone = true;
            maybeResolve();
          };
          req.onerror = () => fail(req.error || (tx && tx.error));
        } else {
          reqDone = true;
        }

        if (tx) {
          if (hasTxComplete) {
            tx.oncomplete = () => {
              txDone = true;
              maybeResolve();
            };
          }
          tx.onerror = () => fail(tx.error || (req && req.error));
          tx.onabort = () => fail(tx.error || new Error('Transacción de IndexedDB abortada'));
        }
      });
    }

    return {
      DB_NAME: dbName,
      STORES: stores.slice(),

      isUsingFallback() {
        return fallbackMode;
      },

      async get(storeName, key) {
        assertStoreName(storeName);
        const db = await openDb();
        if (!db) return lsGet(storeName, key);
        try {
          const val = await runIdbRequest(db, storeName, 'readonly', (os) => os.get(String(key)));
          return val === undefined ? null : val;
        } catch (err) {
          fallbackMode = true;
          dbPromise = null;
          return lsGet(storeName, key);
        }
      },

      async set(storeName, key, value) {
        assertStoreName(storeName);
        const db = await openDb();
        if (!db) {
          lsSet(storeName, key, value);
          return true;
        }
        try {
          await runIdbRequest(db, storeName, 'readwrite', (os) => os.put(value === undefined ? null : value, String(key)));
          return true;
        } catch (err) {
          if (isQuotaExceededError(err)) {
            throw err;
          }
          fallbackMode = true;
          dbPromise = null;
          lsSet(storeName, key, value);
          return true;
        }
      },

      async delete(storeName, key) {
        assertStoreName(storeName);
        const db = await openDb();
        if (!db) {
          lsDelete(storeName, key);
          return true;
        }
        try {
          await runIdbRequest(db, storeName, 'readwrite', (os) => os.delete(String(key)));
          return true;
        } catch (err) {
          fallbackMode = true;
          dbPromise = null;
          lsDelete(storeName, key);
          return true;
        }
      },

      async keys(storeName) {
        assertStoreName(storeName);
        const db = await openDb();
        if (!db) return lsKeys(storeName);
        try {
          const result = await new Promise((resolve, reject) => {
            let tx;
            try {
              tx = db.transaction(storeName, 'readonly');
              const os = tx.objectStore(storeName);
              if (typeof os.getAllKeys === 'function') {
                const req = os.getAllKeys();
                req.onsuccess = (e) => {
                  const list = (e && e.target && e.target.result) || req.result || [];
                  resolve(Array.isArray(list) ? list.map(String) : []);
                };
                req.onerror = () => reject(req.error || tx.error);
              } else {
                const collected = [];
                const cursorReq = os.openCursor();
                cursorReq.onsuccess = (e) => {
                  const cursor = (e && e.target && e.target.result) || cursorReq.result;
                  if (cursor) {
                    collected.push(String(cursor.key));
                    cursor.continue();
                  } else {
                    resolve(collected);
                  }
                };
                cursorReq.onerror = () => reject(cursorReq.error || tx.error);
              }
              if (tx) {
                tx.onerror = () => reject(tx.error);
                tx.onabort = () => reject(tx.error || new Error('Transacción abortada'));
              }
            } catch (err) {
              reject(err);
            }
          });
          return result;
        } catch (err) {
          fallbackMode = true;
          dbPromise = null;
          return lsKeys(storeName);
        }
      },

      async close() {
        const current = dbPromise;
        dbPromise = null;
        if (current) {
          try {
            const db = await current;
            if (db && typeof db.close === 'function') db.close();
          } catch (_) {}
        }
      }
    };
  }

  const defaultStore = createStore();

  const PastoralIdbStore = {
    DB_NAME,
    DB_VERSION,
    STORES: STORES.slice(),
    isQuotaExceededError,
    createStore,
    isUsingFallback: () => defaultStore.isUsingFallback(),
    get: (storeName, key) => defaultStore.get(storeName, key),
    set: (storeName, key, value) => defaultStore.set(storeName, key, value),
    delete: (storeName, key) => defaultStore.delete(storeName, key),
    keys: (storeName) => defaultStore.keys(storeName),
    close: () => defaultStore.close()
  };

  if (global) {
    global.PastoralIdbStore = PastoralIdbStore;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PastoralIdbStore;
  }
})(typeof window !== 'undefined' ? window : globalThis);
