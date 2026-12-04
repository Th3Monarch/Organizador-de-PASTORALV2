/**
 * pastoral-logger.js
 * Logger circular de diagnóstico (500 entradas), redacción de secretos y captura global de errores.
 * Organizador de Pastoral 2.6.0
 */

(function (global) {
  'use strict';

  const STORAGE_KEY = 'pastoral_logs_v1';
  const MAX_ENTRIES = 500;
  const LEVELS = ['debug', 'info', 'warn', 'error'];
  const SENSITIVE_KEY_RE = /^(?:api[-_]?key|apikey|token|access[-_]?token|refresh[-_]?token|id[-_]?token|authorization|secret|password|email)$/i;

  function redactText(input) {
    if (input === null || input === undefined) return '';
    let str = String(input);

    // Claves API conocidas (sin lookbehind para compatibilidad Safari iOS)
    str = str.replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_API_KEY]');
    str = str.replace(/\bAQ\.[0-9A-Za-z_.-]{16,}/g, '[REDACTED_API_KEY]');
    str = str.replace(/\bsk-or-[0-9A-Za-z_-]{10,}/g, '[REDACTED_API_KEY]');
    str = str.replace(/\bsk-[0-9A-Za-z_-]{16,}/g, '[REDACTED_API_KEY]');

    // Tokens Bearer
    str = str.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED_TOKEN]');

    // Pares clave=valor o JSON con apiKey / token / secret / password / authorization
    str = str.replace(
      /((?:["']?(?:api[-_]?key|access[-_]?token|refresh[-_]?token|id[-_]?token|token|authorization|secret|password)["']?\s*[:=]\s*["']?))([^"'\s&,}\]]{4,})(["']?)/gi,
      '$1[REDACTED]$3'
    );

    // Correos electrónicos
    str = str.replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[REDACTED_EMAIL]');

    return str;
  }

  function redactValue(value, seen) {
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') return redactText(value);
    if (typeof value === 'number' || typeof value === 'boolean') return value;
    if (value instanceof Error) {
      return {
        name: value.name || 'Error',
        message: redactText(value.message || ''),
        stack: value.stack ? redactText(String(value.stack).slice(0, 800)) : ''
      };
    }
    if (typeof value !== 'object') return String(value);

    const visited = seen || new WeakSet();
    if (visited.has(value)) return '[Circular]';
    visited.add(value);

    if (Array.isArray(value)) {
      return value.slice(0, 25).map((item) => redactValue(item, visited));
    }

    const out = {};
    for (const key of Object.keys(value)) {
      if (SENSITIVE_KEY_RE.test(key)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = redactValue(value[key], visited);
      }
    }
    return out;
  }

  function safeLocalGet(key) {
    try {
      if (global.localStorage && typeof global.localStorage.getItem === 'function') {
        return global.localStorage.getItem(key);
      }
    } catch (_) {}
    return null;
  }

  function safeLocalSet(key, val) {
    try {
      if (global.localStorage && typeof global.localStorage.setItem === 'function') {
        global.localStorage.setItem(key, val);
        return true;
      }
    } catch (_) {}
    return false;
  }

  async function idbGetLogs(storeApi) {
    if (!storeApi || typeof storeApi.get !== 'function') return null;
    try {
      if (storeApi.get.length >= 2) {
        return await storeApi.get('kv', STORAGE_KEY);
      }
      return await storeApi.get(STORAGE_KEY);
    } catch (_) {
      return null;
    }
  }

  async function idbSetLogs(storeApi, entries) {
    if (!storeApi || typeof storeApi.set !== 'function') return false;
    try {
      if (storeApi.set.length >= 3) {
        await storeApi.set('kv', STORAGE_KEY, entries);
      } else {
        await storeApi.set(STORAGE_KEY, entries);
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  class PastoralLogger {
    constructor(options = {}) {
      this.maxEntries = Number(options.maxEntries) > 0 ? Number(options.maxEntries) : MAX_ENTRIES;
      this.storageKey = options.storageKey || STORAGE_KEY;
      this.entries = [];
      this._handlersAttached = false;
      this._loadFromLocalStorage();
    }

    _loadFromLocalStorage() {
      try {
        const raw = safeLocalGet(this.storageKey);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          this.entries = parsed.slice(-this.maxEntries);
        }
      } catch (_) {
        this.entries = [];
      }
    }

    _persist() {
      const snapshot = this.entries.slice(-this.maxEntries);
      let ok = safeLocalSet(this.storageKey, JSON.stringify(snapshot));
      if (!ok && snapshot.length > 20) {
        // Si localStorage alcanzó su cuota, conservar las entradas más recientes
        this.entries = snapshot.slice(-Math.max(20, Math.floor(snapshot.length / 2)));
        safeLocalSet(this.storageKey, JSON.stringify(this.entries));
      }
      if (global.PastoralIdbStore) {
        idbSetLogs(global.PastoralIdbStore, this.entries.slice(-this.maxEntries));
      }
    }

    async hydrateFromIdb() {
      if (!global.PastoralIdbStore) return this.getEntries();
      const stored = await idbGetLogs(global.PastoralIdbStore);
      if (Array.isArray(stored) && stored.length > 0) {
        const seen = new Set(this.entries.map((e) => `${e.ts}|${e.level}|${e.message}`));
        const merged = [...stored.filter((e) => e && !seen.has(`${e.ts}|${e.level}|${e.message}`)), ...this.entries];
        merged.sort((a, b) => String(a.ts || '').localeCompare(String(b.ts || '')));
        this.entries = merged.slice(-this.maxEntries);
        safeLocalSet(this.storageKey, JSON.stringify(this.entries));
      }
      return this.getEntries();
    }

    log(level, message, context) {
      const normalizedLevel = LEVELS.includes(level) ? level : 'info';
      const entry = {
        ts: new Date().toISOString(),
        level: normalizedLevel,
        message: redactText(message instanceof Error ? message.message : message)
      };
      if (context !== undefined && context !== null) {
        entry.context = redactValue(context);
      } else if (message instanceof Error && message.stack) {
        entry.context = { stack: redactText(String(message.stack).slice(0, 800)) };
      }

      this.entries.push(entry);
      if (this.entries.length > this.maxEntries) {
        this.entries = this.entries.slice(-this.maxEntries);
      }
      this._persist();
      return entry;
    }

    debug(message, context) {
      return this.log('debug', message, context);
    }

    info(message, context) {
      return this.log('info', message, context);
    }

    warn(message, context) {
      return this.log('warn', message, context);
    }

    error(message, context) {
      return this.log('error', message, context);
    }

    getEntries() {
      return this.entries.slice();
    }

    getLogs() {
      return this.getEntries();
    }

    clear() {
      this.entries = [];
      this._persist();
    }

    attachGlobalHandlers(target) {
      const win = target || global;
      if (!win || this._handlersAttached) return;
      this._handlersAttached = true;

      const prevOnError = win.onerror;
      win.onerror = (message, source, lineno, colno, error) => {
        try {
          this.error(String(message || 'Error de ejecución no controlado'), {
            source: source || '',
            lineno: Number(lineno) || 0,
            colno: Number(colno) || 0,
            stack: error && error.stack ? String(error.stack).slice(0, 800) : ''
          });
        } catch (_) {}
        if (typeof prevOnError === 'function') {
          try {
            return prevOnError.call(win, message, source, lineno, colno, error);
          } catch (_) {}
        }
        return false;
      };

      if (typeof win.addEventListener === 'function') {
        win.addEventListener('unhandledrejection', (event) => {
          const reason = event && event.reason;
          const msg = reason instanceof Error ? reason.message : String(reason || 'Promesa rechazada sin manejar');
          this.error('UnhandledRejection: ' + msg, {
            stack: reason && reason.stack ? String(reason.stack).slice(0, 800) : ''
          });
        });
      }
    }
  }

  function countCollections(state) {
    const s = state && typeof state === 'object' ? state : {};
    const len = (k) => (Array.isArray(s[k]) ? s[k].length : 0);
    return {
      notes: len('notes'),
      events: len('events'),
      tasks: len('tasks'),
      groups: len('groups'),
      persons: len('persons'),
      songs: len('songs'),
      liturgicalScripts: len('liturgicalScripts'),
      chat: len('chat'),
      deletedIds: s.deletedIds && typeof s.deletedIds === 'object' ? Object.keys(s.deletedIds).length : 0
    };
  }

  async function buildDiagnosticsPayload({
    appVersion = '2.6.0',
    state = {},
    logger = null,
    nav = global.navigator,
    cachesApi = global.caches,
    firebaseService = global.pastoralFirebase
  } = {}) {
    let swCacheKeys = [];
    let swCacheVersion = 'no-disponible';
    try {
      if (cachesApi && typeof cachesApi.keys === 'function') {
        swCacheKeys = await cachesApi.keys();
        const pastoralKey = swCacheKeys.find((k) => String(k).includes('pastoral'));
        swCacheVersion = pastoralKey || swCacheKeys[0] || 'sin-cache';
      }
    } catch (_) {
      swCacheVersion = 'error-al-leer';
    }

    let storageEstimate = null;
    try {
      if (nav && nav.storage && typeof nav.storage.estimate === 'function') {
        storageEstimate = await nav.storage.estimate();
      }
    } catch (_) {
      storageEstimate = null;
    }

    const syncDetails = firebaseService && typeof firebaseService.getSyncDetails === 'function'
      ? firebaseService.getSyncDetails()
      : null;

    const ws = firebaseService && typeof firebaseService.getActiveWorkspace === 'function'
      ? firebaseService.getActiveWorkspace()
      : null;

    return {
      appVersion,
      exportedAt: new Date().toISOString(),
      userAgent: redactText(nav && nav.userAgent ? nav.userAgent : ''),
      online: Boolean(nav && typeof nav.onLine === 'boolean' ? nav.onLine : true),
      swCacheVersion,
      swCacheKeys,
      storageEstimate,
      collectionCounts: countCollections(state),
      sync: {
        status: syncDetails ? syncDetails.status : (firebaseService?.syncStatus || 'disconnected'),
        hasPendingWrites: syncDetails ? syncDetails.hasPendingWrites : false,
        pendingWritesCount: syncDetails ? syncDetails.pendingWritesCount : 0,
        lastSyncAt: syncDetails && syncDetails.lastSyncAt ? new Date(syncDetails.lastSyncAt).toISOString() : null,
        workspaceRole: ws && ws.role ? ws.role : null
      },
      logs: logger && typeof logger.getEntries === 'function' ? logger.getEntries() : []
    };
  }

  const defaultLogger = new PastoralLogger();
  if (typeof global !== 'undefined' && typeof global.window !== 'undefined') {
    defaultLogger.attachGlobalHandlers(global);
    if (global.PastoralIdbStore) {
      defaultLogger.hydrateFromIdb().catch(() => {});
    }
  }

  const exportsObj = {
    PastoralLogger,
    STORAGE_KEY,
    MAX_ENTRIES,
    LEVELS,
    redactText,
    redactValue,
    countCollections,
    buildDiagnosticsPayload
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportsObj;
  }
  if (typeof global !== 'undefined') {
    global.PastoralLogger = PastoralLogger;
    global.PastoralLoggerUtils = exportsObj;
    global.pastoralLogger = defaultLogger;
  }
})(typeof window !== 'undefined' ? window : globalThis);
