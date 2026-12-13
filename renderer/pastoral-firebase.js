/**
 * pastoral-firebase.js
 * Módulo de Sincronización en la Nube con Google Auth y Firestore Offline-First
 * Organizador de Pastoral 2.6.0
 *
 * Capacidades:
 * 1. Autenticación con Google (Popup y Redirección para móviles/PWA).
 * 2. Persistencia Offline Nativa en IndexedDB con Firestore.
 * 3. Sincronización modular por colecciones (meta, notes, events, tasks, groups, persons, songs, liturgicalScripts)
 *    evitando el límite de 1 MiB de Firestore y con lectura de respaldo de `mainState` legado.
 * 4. Espacios de Trabajo Colaborativos para Colegios (roles: coordinador, catequista, coro) con códigos de invitación.
 * 5. Privacidad estricta: excluye siempre `settings.cloud.apiKey` de Firestore y purga `deletedIds` (>90 días).
 *
 * Autor: Manuel Guia
 */

(function (global) {
  'use strict';

  const FIREBASE_CONFIG_KEY = 'pastoral_firebase_config_v2';
  const WORKSPACE_STORAGE_KEY = 'pastoral_active_workspace_v1';
  const PENDING_SYNC_KEY = 'pastoral_has_pending_cloud_sync';
  const LAST_SYNC_KEY = 'pastoral_last_sync_at_v1';
  const DELETED_ID_TTL_MS = 90 * 24 * 60 * 60 * 1000;

  const MODULAR_COLLECTIONS = ['notes', 'events', 'tasks', 'groups', 'persons', 'songs', 'liturgicalScripts', 'attendance', 'finance'];
  const MODULAR_DOC_IDS = ['meta', ...MODULAR_COLLECTIONS];
  const ROLE_PERMISSIONS = {
    coordinador: new Set(MODULAR_DOC_IDS),
    catequista: new Set(['notes', 'events', 'tasks', 'groups', 'persons', 'attendance']),
    coro: new Set(['songs', 'liturgicalScripts'])
  };

  // Configuración oficial predeterminada de la app (integrada de fábrica para todos los usuarios)
  const DEFAULT_FIREBASE_CONFIG = {
    apiKey: "AIzaSyCWH_pOaccH6hMxxP2AD_LlSul-zc2YtHo",
    authDomain: "pastoral-app-213cf.firebaseapp.com",
    projectId: "pastoral-app-213cf",
    storageBucket: "pastoral-app-213cf.firebasestorage.app",
    messagingSenderId: "543175185258",
    appId: "1:543175185258:web:f8fee35fa81c58bc060b13",
    measurementId: "G-VQMHLRSXWF"
  };

  function pruneDeletedIds(deletedIds, now = Date.now()) {
    if (!deletedIds || typeof deletedIds !== 'object' || Array.isArray(deletedIds)) return {};
    const pruned = {};
    for (const [id, ts] of Object.entries(deletedIds)) {
      const num = Number(ts);
      if (Number.isFinite(num) && num > 0 && (now - num) <= DELETED_ID_TTL_MS) {
        pruned[id] = num;
      }
    }
    return pruned;
  }

  function toEpochMs(val) {
    if (val === null || val === undefined || val === '') return 0;
    if (typeof val === 'number') {
      return Number.isFinite(val) && val > 0 ? val : 0;
    }
    if (val instanceof Date) {
      const t = val.getTime();
      return Number.isFinite(t) && t > 0 ? t : 0;
    }
    if (typeof val === 'object') {
      if (typeof val.toMillis === 'function') {
        try {
          const t = Number(val.toMillis());
          return Number.isFinite(t) && t > 0 ? t : 0;
        } catch (_) {
          return 0;
        }
      }
      if (typeof val.toDate === 'function') {
        try {
          const d = val.toDate();
          const t = d ? d.getTime() : 0;
          return Number.isFinite(t) && t > 0 ? t : 0;
        } catch (_) {
          return 0;
        }
      }
      const secs = val.seconds !== undefined ? val.seconds : val._seconds;
      const nanos = val.nanoseconds !== undefined ? val.nanoseconds : (val._nanoseconds || 0);
      if (Number.isFinite(Number(secs))) {
        const t = Number(secs) * 1000 + Math.floor(Number(nanos) / 1e6);
        return Number.isFinite(t) && t > 0 ? t : 0;
      }
      return 0;
    }
    const parsed = Date.parse(String(val));
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }

  function toIsoTimestamp(val, fallbackIso = '') {
    const ms = toEpochMs(val);
    return ms > 0 ? new Date(ms).toISOString() : fallbackIso;
  }

  function scoreItemCompleteness(item) {
    if (!item || typeof item !== 'object') return 0;
    let score = 0;
    for (const [key, val] of Object.entries(item)) {
      if (key === 'id' || key === 'updatedAt' || key === 'createdAt') continue;
      if (val === null || val === undefined) continue;
      if (typeof val === 'string') {
        if (val.trim().length > 0) score += 1;
      } else if (Array.isArray(val)) {
        if (val.length > 0) score += 1;
      } else if (typeof val === 'boolean') {
        score += 1;
      } else if (typeof val === 'number') {
        if (Number.isFinite(val)) score += 1;
      } else if (typeof val === 'object') {
        if (scoreItemCompleteness(val) > 0) score += 1;
      }
    }
    return score;
  }

  function canonicalSerialize(val) {
    if (val === null || val === undefined) return 'null';
    if (typeof val !== 'object') return JSON.stringify(val);
    if (Array.isArray(val)) {
      return '[' + val.map(canonicalSerialize).join(',') + ']';
    }
    const keys = Object.keys(val)
      .filter(k => k !== 'updatedAt' && k !== 'createdAt')
      .sort();
    return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalSerialize(val[k])).join(',') + '}';
  }

  function sanitizeForFirestore(obj) {
    if (obj === null || obj === undefined) return null;
    if (typeof obj !== 'object') return obj;
    if (Array.isArray(obj)) return obj.map(sanitizeForFirestore);
    const clean = {};
    for (const key of Object.keys(obj)) {
      const val = obj[key];
      if (val !== undefined && typeof val !== 'function') {
        clean[key] = sanitizeForFirestore(val);
      }
    }
    return clean;
  }

  function stripCloudSecrets(settings) {
    if (!settings || typeof settings !== 'object') return {};
    const cloned = JSON.parse(JSON.stringify(settings));
    if (cloned.cloud && typeof cloned.cloud === 'object') {
      delete cloned.cloud.apiKey;
    }
    delete cloned.workspace;
    return cloned;
  }

  function generateInviteCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const part = (len) => Array.from({ length: len }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
    return `PAS-${part(6)}-${part(4)}`;
  }

  function safeStorageGet(key) {
    try {
      return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
    } catch (_) {
      return null;
    }
  }

  function safeStorageSet(key, val) {
    try {
      if (typeof localStorage !== 'undefined') {
        if (val === null || val === undefined) {
          localStorage.removeItem(key);
        } else {
          localStorage.setItem(key, val);
        }
      }
    } catch (_) {}
  }

  class PastoralFirebaseService {
    constructor() {
      this.app = null;
      this.auth = null;
      this.db = null;
      this.currentUser = null;
      this.unsubscribeAuth = null;
      this._authListenerInstance = null;
      this.unsubscribeSnapshot = null;
      this.unsubscribeWorkspaceDoc = null;
      this._syncGeneration = 0;
      this.syncStatus = 'disconnected'; // 'disconnected' | 'synced' | 'syncing' | 'offline' | 'error'
      this.lastError = null;
      this.statusListeners = new Set();
      this.dataUpdateListeners = new Set();
      this.workspaceListeners = new Set();
      this.saveTimeout = null;
      this._pendingPushResolvers = new Set();
      this._activePushCount = 0;
      this.isInitialized = false;
      this.isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
      this.clientId = 'client_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now();
      this._syncingTimeout = null;
      this._lastPushedHashesByScope = {};
      this._lastPushedHashes = {};
      this._pendingScopeResetFor = null;
      this.hasPendingWrites = false;
      this.pendingWritesCount = 0;
      this._pendingWriteDocIds = new Set();
      this.activeWorkspace = this._loadStoredWorkspace();
      this.lastSyncAt = this._loadLastSyncAt();

      this._initNetworkListeners();
    }

    getScopeKey() {
      return (this.activeWorkspace && this.activeWorkspace.id)
        ? `ws_${this.activeWorkspace.id}`
        : 'personal';
    }

    _getLastSyncStorageKey(scopeKey = this.getScopeKey()) {
      return scopeKey === 'personal' ? LAST_SYNC_KEY : `${LAST_SYNC_KEY}_${scopeKey}`;
    }

    _loadLastSyncAt(scopeKey = this.getScopeKey()) {
      try {
        const raw = safeStorageGet(this._getLastSyncStorageKey(scopeKey));
        if (!raw) return null;
        const num = Number(raw);
        return Number.isFinite(num) && num > 0 ? num : null;
      } catch (_) {
        return null;
      }
    }

    _recordLastSyncAt(ts = Date.now(), scopeKey = this.getScopeKey()) {
      const num = Number(ts);
      if (!Number.isFinite(num) || num <= 0) return;
      if (scopeKey === this.getScopeKey()) {
        this.lastSyncAt = num;
      }
      safeStorageSet(this._getLastSyncStorageKey(scopeKey), String(num));
    }

    getSyncDetails() {
      return {
        status: this.syncStatus,
        online: Boolean(this.isOnline),
        hasPendingWrites: Boolean(this.hasPendingWrites),
        pendingWritesCount: Number(this.pendingWritesCount || 0),
        lastSyncAt: this.lastSyncAt || null
      };
    }

    _loadStoredWorkspace() {
      try {
        const raw = safeStorageGet(WORKSPACE_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (parsed && parsed.id) {
          return {
            id: String(parsed.id),
            name: String(parsed.name || 'Colegio Compartido'),
            role: ['coordinador', 'catequista', 'coro'].includes(parsed.role) ? parsed.role : 'catequista'
          };
        }
      } catch (_) {}
      return null;
    }

    getActiveWorkspace() {
      return this.activeWorkspace ? { ...this.activeWorkspace } : null;
    }

    getAllowedDocIds() {
      if (!this.activeWorkspace || !this.activeWorkspace.id) {
        return new Set(MODULAR_DOC_IDS);
      }
      return ROLE_PERMISSIONS[this.activeWorkspace.role] || ROLE_PERMISSIONS.catequista;
    }

    canEditCollection(docId) {
      return this.getAllowedDocIds().has(docId);
    }

    _cancelPendingPushTimers() {
      if (this.saveTimeout) {
        clearTimeout(this.saveTimeout);
        this.saveTimeout = null;
      }
      if (this._pendingPushResolvers.size > 0) {
        for (const resolve of this._pendingPushResolvers) {
          try { resolve(false); } catch (_) {}
        }
        this._pendingPushResolvers.clear();
      }
    }

    setActiveWorkspace(workspaceOrNull) {
      const prevScope = this.getScopeKey();
      if (workspaceOrNull && workspaceOrNull.id) {
        this.activeWorkspace = {
          id: String(workspaceOrNull.id).trim(),
          name: String(workspaceOrNull.name || 'Colegio Compartido').trim(),
          role: ['coordinador', 'catequista', 'coro'].includes(workspaceOrNull.role) ? workspaceOrNull.role : 'catequista'
        };
        safeStorageSet(WORKSPACE_STORAGE_KEY, JSON.stringify(this.activeWorkspace));
      } else {
        this.activeWorkspace = null;
        safeStorageSet(WORKSPACE_STORAGE_KEY, null);
      }

      const nextScope = this.getScopeKey();
      this._cancelPendingPushTimers();
      if (this._syncingTimeout) {
        clearTimeout(this._syncingTimeout);
        this._syncingTimeout = null;
      }
      this._pendingWriteDocIds.clear();
      this.hasPendingWrites = false;
      this.pendingWritesCount = 0;
      if (prevScope !== nextScope) {
        this._pendingScopeResetFor = nextScope;
      }
      this._lastPushedHashesByScope[nextScope] = {};
      this._lastPushedHashes = this._lastPushedHashesByScope[nextScope];
      this.lastSyncAt = this._loadLastSyncAt(nextScope);
      this._notifyWorkspaceChange();
      if (this.currentUser && this.db) {
        this._startRealtimeSync();
      }
      return this.getActiveWorkspace();
    }

    _initNetworkListeners() {
      if (typeof window === 'undefined') return;

      window.addEventListener('online', () => {
        this.isOnline = true;
        console.log('[Firebase Sync] Conexión a Internet restablecida.');
        if (this.currentUser) {
          this._updateStatus(this.hasPendingWrites ? 'syncing' : 'synced');
          if (this.db && typeof this.db.enableNetwork === 'function') {
            this.db.enableNetwork().catch(() => {});
          }
        } else {
          this._updateStatus('disconnected');
        }
      });

      window.addEventListener('offline', () => {
        this.isOnline = false;
        console.log('[Firebase Sync] Dispositivo sin conexión a Internet (Modo Offline).');
        if (this.currentUser) {
          this._updateStatus('offline');
        } else {
          this._updateStatus('disconnected');
        }
      });
    }

    /**
     * Obtiene la configuración de Firebase almacenada (o la predeterminada del sistema)
     */
    getConfig() {
      try {
        const raw = safeStorageGet(FIREBASE_CONFIG_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object' && parsed.apiKey && (parsed.projectId || parsed.authDomain)) {
            return parsed;
          }
        }
      } catch (_) {}
      return DEFAULT_FIREBASE_CONFIG;
    }

    /**
     * Guarda la configuración de Firebase y reinicia el servicio
     */
    async saveConfig(config) {
      if (!config || !config.apiKey || (!config.projectId && !config.authDomain)) {
        throw new Error('La configuración debe incluir al menos apiKey y projectId.');
      }
      safeStorageSet(FIREBASE_CONFIG_KEY, JSON.stringify(config));
      return this.initialize();
    }

    /**
     * Elimina la configuración personalizada de Firebase y restaura la oficial por defecto
     */
    async removeConfig() {
      await this.signOut();
      if (typeof this.unsubscribeAuth === 'function') {
        try { this.unsubscribeAuth(); } catch (_) {}
        this.unsubscribeAuth = null;
      }
      this._authListenerInstance = null;
      safeStorageSet(FIREBASE_CONFIG_KEY, null);
      this.app = null;
      this.auth = null;
      this.db = null;
      this.isInitialized = false;
      this._updateStatus('disconnected');
      return this.initialize();
    }

    /**
     * Inicializa Firebase y activa la persistencia offline de Firestore
     */
    async initialize() {
      if (typeof firebase === 'undefined') {
        for (let i = 0; i < 15; i++) {
          await new Promise(r => setTimeout(r, 150));
          if (typeof firebase !== 'undefined') break;
        }
      }

      if (typeof firebase === 'undefined') {
        console.warn('[Firebase Sync] El SDK de Firebase no está cargado en el documento.');
        this._updateStatus('disconnected');
        return false;
      }

      const config = this.getConfig();
      if (!config || !config.apiKey) {
        this._updateStatus('disconnected');
        return false;
      }

      try {
        if (!firebase.apps.length) {
          this.app = firebase.initializeApp(config);
        } else {
          this.app = firebase.app();
        }

        this.auth = firebase.auth();
        this.db = firebase.firestore();

        try {
          await this.db.enablePersistence({ synchronizeTabs: true });
          console.log('[Firebase Sync] Persistencia Offline en IndexedDB activada con éxito.');
        } catch (err) {
          if (err.code === 'failed-precondition') {
            console.warn('[Firebase Sync] Persistencia activa en otra pestaña.');
          } else if (err.code === 'unimplemented') {
            console.warn('[Firebase Sync] Este navegador no soporta persistencia IndexedDB.');
          }
        }

        if (this._authListenerInstance !== this.auth) {
          if (typeof this.unsubscribeAuth === 'function') {
            try { this.unsubscribeAuth(); } catch (_) {}
            this.unsubscribeAuth = null;
          }
          const boundAuth = this.auth;
          this._authListenerInstance = boundAuth;
          const maybeUnsub = boundAuth.onAuthStateChanged(async (user) => {
            if (this.auth !== boundAuth) return;
            if (user) {
              this.currentUser = {
                uid: user.uid,
                displayName: user.displayName || 'Agente Pastoral',
                email: user.email || '',
                photoURL: user.photoURL || ''
              };
              console.log('[Firebase Sync] Usuario autenticado:', this.currentUser.email);
              this._updateStatus(this.isOnline ? 'synced' : 'offline');
              this._startRealtimeSync();
            } else {
              this.currentUser = null;
              this._stopListeners();
              this._updateStatus('disconnected');
            }
          });
          if (typeof maybeUnsub === 'function') {
            this.unsubscribeAuth = maybeUnsub;
          }
        }

        try {
          const redirectResult = await this.auth.getRedirectResult();
          if (redirectResult && redirectResult.user) {
            console.log('[Firebase Sync] Redirección de autenticación completada con éxito.');
          }
        } catch (redirErr) {
          console.warn('[Firebase Sync] Error en getRedirectResult:', redirErr);
        }

        this.isInitialized = true;
        return true;
      } catch (err) {
        console.error('[Firebase Sync] Error inicializando Firebase:', err);
        this._updateStatus('disconnected');
        return false;
      }
    }

    _stopListeners() {
      this._syncGeneration += 1;
      if (this.unsubscribeSnapshot) {
        this.unsubscribeSnapshot();
        this.unsubscribeSnapshot = null;
      }
      if (this.unsubscribeWorkspaceDoc) {
        this.unsubscribeWorkspaceDoc();
        this.unsubscribeWorkspaceDoc = null;
      }
    }

    /**
     * Iniciar sesión con Google
     */
    async signInWithGoogle() {
      if (!this.auth) {
        const initialized = await this.initialize();
        if (!initialized) {
          throw new Error('Primero debes configurar tus credenciales de Firebase en Ajustes.');
        }
      }

      const provider = new firebase.auth.GoogleAuthProvider();
      provider.addScope('email');
      provider.addScope('profile');
      provider.setCustomParameters({ prompt: 'select_account' });

      try {
        const result = await this.auth.signInWithPopup(provider);
        return result.user;
      } catch (err) {
        const code = err && err.code ? String(err.code) : '';
        if (
          code === 'auth/popup-closed-by-user' ||
          code === 'auth/cancelled-popup-request' ||
          code === 'auth/unauthorized-domain' ||
          code === 'auth/network-request-failed'
        ) {
          throw err;
        }
        console.warn('[Firebase Sync] Popup bloqueado o fallido, intentando con Redirección:', code);
        const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
        if (
          code === 'auth/popup-blocked' ||
          code === 'auth/operation-not-supported-in-this-environment' ||
          /iPad|iPhone|iPod|Android/.test(ua)
        ) {
          await this.auth.signInWithRedirect(provider);
          return null;
        }
        throw err;
      }
    }

    /**
     * Cerrar sesión
     */
    async signOut() {
      this._cancelPendingPushTimers();
      this._stopListeners();
      if (this._syncingTimeout) {
        clearTimeout(this._syncingTimeout);
        this._syncingTimeout = null;
      }
      if (this.auth) {
        await this.auth.signOut();
      }
      this.currentUser = null;
      this._pendingWriteDocIds.clear();
      this._lastPushedHashesByScope = {};
      this._lastPushedHashes = {};
      this._pendingScopeResetFor = null;
      this.hasPendingWrites = false;
      this.pendingWritesCount = 0;
      this._updateStatus('disconnected');
    }

    _getBaseCollectionRef() {
      if (!this.db || !this.currentUser) return null;
      if (this.activeWorkspace && this.activeWorkspace.id) {
        return this.db.collection('workspaces').doc(this.activeWorkspace.id).collection('pastoralData');
      }
      return this.db.collection('users').doc(this.currentUser.uid).collection('pastoralData');
    }

    _assembleStateFromSnapshotDocs(docsById, scopeKey = this.getScopeKey()) {
      const legacy = docsById.mainState && docsById.mainState.state ? docsById.mainState.state : {};
      const metaDoc = docsById.meta || {};
      const metaState = metaDoc.state && typeof metaDoc.state === 'object' ? metaDoc.state : metaDoc;

      const assembled = {
        deletedIds: pruneDeletedIds(metaState.deletedIds || legacy.deletedIds || {}),
        settings: stripCloudSecrets(metaState.settings || legacy.settings || {}),
        customSongs: Array.isArray(metaState.customSongs) ? metaState.customSongs : (legacy.customSongs || []),
        customTemplates: Array.isArray(metaState.customTemplates) ? metaState.customTemplates : (legacy.customTemplates || []),
        _syncScope: scopeKey
      };
      const metaUpdatedAt = toIsoTimestamp(metaDoc.updatedAt || metaState.updatedAt || docsById.mainState?.updatedAt, '');
      if (metaUpdatedAt) {
        assembled.updatedAt = metaUpdatedAt;
      }

      MODULAR_COLLECTIONS.forEach((colKey) => {
        const docData = docsById[colKey];
        if (docData) {
          if (Array.isArray(docData.items)) {
            assembled[colKey] = docData.items;
          } else if (docData.state && Array.isArray(docData.state[colKey])) {
            assembled[colKey] = docData.state[colKey];
          } else {
            assembled[colKey] = [];
          }
        } else if (colKey === 'persons' && Array.isArray(legacy.persons || legacy.people)) {
          assembled.persons = legacy.persons || legacy.people;
        } else if (Array.isArray(legacy[colKey])) {
          assembled[colKey] = legacy[colKey];
        } else {
          assembled[colKey] = [];
        }
      });

      const hasModular = MODULAR_DOC_IDS.some(id => Boolean(docsById[id]));
      const hasLegacyOnly = Boolean(docsById.mainState) && !hasModular;
      return { assembled, hasModular, hasLegacyOnly };
    }

    /**
     * Inicia el listener en tiempo real sobre toda la colección modular pastoralData
     */
    _startRealtimeSync() {
      if (!this.db || !this.currentUser) return;
      this._stopListeners();
      const syncGen = this._syncGeneration;
      const syncScope = this.getScopeKey();

      // Si está en un espacio de trabajo del colegio, vigilar también membresía y rol en tiempo real
      if (this.activeWorkspace && this.activeWorkspace.id) {
        const wsRef = this.db.collection('workspaces').doc(this.activeWorkspace.id);
        if (wsRef && typeof wsRef.onSnapshot === 'function') {
          this.unsubscribeWorkspaceDoc = wsRef.onSnapshot((wsSnap) => {
            if (this._syncGeneration !== syncGen || this.getScopeKey() !== syncScope) return;
            if (!wsSnap.exists) {
              this.setActiveWorkspace(null);
              if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
                window.showToast('El espacio compartido del colegio fue eliminado; regresaste a tu nube personal.', 'warning');
              }
              return;
            }
            const wsData = wsSnap.data() || {};
            const roleInDoc = wsData.members && wsData.members[this.currentUser.uid];
            if (!roleInDoc) {
              this.setActiveWorkspace(null);
              if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
                window.showToast('Tu acceso al espacio compartido cambió; regresaste a tu nube personal.', 'warning');
              }
              return;
            }
            if (roleInDoc !== this.activeWorkspace.role || (wsData.name && wsData.name !== this.activeWorkspace.name)) {
              this.activeWorkspace = {
                id: this.activeWorkspace.id,
                name: wsData.name || this.activeWorkspace.name,
                role: roleInDoc
              };
              safeStorageSet(WORKSPACE_STORAGE_KEY, JSON.stringify(this.activeWorkspace));
              this._notifyWorkspaceChange(wsData);
            }
          }, () => {});
        }
      }

      const collectionRef = this._getBaseCollectionRef();
      if (!collectionRef) return;

      this.unsubscribeSnapshot = collectionRef.onSnapshot({ includeMetadataChanges: true }, (querySnapshot) => {
        if (this._syncGeneration !== syncGen || this.getScopeKey() !== syncScope) return;
        const fromCache = Boolean(querySnapshot.metadata && querySnapshot.metadata.fromCache);
        const snapshotPending = Boolean(querySnapshot.metadata && querySnapshot.metadata.hasPendingWrites);
        let docPendingCount = 0;
        if (Array.isArray(querySnapshot.docs)) {
          querySnapshot.docs.forEach((d) => {
            if (d && d.metadata && d.metadata.hasPendingWrites) {
              docPendingCount++;
            }
          });
        }
        const pendingCount = docPendingCount > 0
          ? docPendingCount
          : (snapshotPending ? Math.max(1, this._pendingWriteDocIds.size) : this._pendingWriteDocIds.size);
        const hasPendingWrites = snapshotPending || pendingCount > 0;

        this.hasPendingWrites = hasPendingWrites;
        this.pendingWritesCount = pendingCount;

        this.lastError = null;
        if (!this.isOnline) {
          if (this._syncingTimeout) clearTimeout(this._syncingTimeout);
          this._updateStatus('offline');
        } else if (hasPendingWrites) {
          this._updateStatus('syncing');
          if (this._syncingTimeout) clearTimeout(this._syncingTimeout);
          this._syncingTimeout = setTimeout(() => {
            if (this._syncGeneration === syncGen && this.syncStatus === 'syncing' && this.isOnline && !this.hasPendingWrites) {
              this._updateStatus('synced');
            }
          }, 4000);
        } else {
          if (this._syncingTimeout) clearTimeout(this._syncingTimeout);
          this._pendingWriteDocIds.clear();
          this.hasPendingWrites = false;
          this.pendingWritesCount = 0;
          if (!(querySnapshot.empty && fromCache)) {
            this._recordLastSyncAt(Date.now(), syncScope);
          }
          this._updateStatus('synced');
        }

        if (!querySnapshot.empty) {
          const docsById = {};
          querySnapshot.docs.forEach(d => {
            if (MODULAR_DOC_IDS.includes(d.id) || d.id === 'mainState') {
              docsById[d.id] = d.data();
            }
          });

          const changes = typeof querySnapshot.docChanges === 'function' ? querySnapshot.docChanges() : [];
          const onlySelfEcho = changes.length > 0 && changes.every(ch => {
            const d = ch && ch.doc && typeof ch.doc.data === 'function' ? ch.doc.data() : null;
            return d && d.writerClientId === this.clientId;
          });
          const allDocsFromSelf = changes.length === 0 &&
            Object.keys(docsById).length > 0 &&
            Object.values(docsById).every(d => d && d.writerClientId === this.clientId);
          if (onlySelfEcho || allDocsFromSelf) {
            return;
          }

          if (!hasPendingWrites && this._activePushCount === 0 && Object.keys(docsById).length > 0) {
            const { assembled, hasLegacyOnly } = this._assembleStateFromSnapshotDocs(docsById, syncScope);
            this._notifyDataUpdate(assembled, Date.now());
            // Migración transparente única de mainState -> documentos modulares
            if (hasLegacyOnly && this.canEditCollection('meta')) {
              setTimeout(() => {
                if (this._syncGeneration === syncGen && this.getScopeKey() === syncScope) {
                  this.pushState(assembled, true).catch(() => {});
                }
              }, 600);
            }
          }
        } else if (!this.activeWorkspace) {
          // Guardia ERR-LOG-13: no subir estado semilla si el snapshot vacío proviene de caché local
          if (fromCache || hasPendingWrites || this._activePushCount > 0) {
            return;
          }
          // Cuenta personal nueva sin documentos aún (confirmado en servidor): subir estado local inicial
          console.log('[Firebase Sync] Creando documentos modulares iniciales en la nube para el usuario...');
          if (typeof window !== 'undefined' && window.pastoral && typeof window.pastoral.getData === 'function') {
            window.pastoral.getData().then(localState => {
              if (localState && this._syncGeneration === syncGen && !this.activeWorkspace) {
                this.pushState(localState, true);
              }
            });
          }
        }
      }, (error) => {
        if (this._syncGeneration !== syncGen || this.getScopeKey() !== syncScope) return;
        console.warn('[Firebase Sync] Error en listener de Firestore:', error);
        if (error && error.code === 'permission-denied') {
          this.lastError = 'Permiso denegado: revisa tus permisos o las Reglas de Firestore en Firebase Console.';
          this._updateStatus('error');
          if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
            window.showToast('⚠️ Permiso denegado en Firebase. Revisa las Reglas de Firestore o tu rol en el colegio.', 'error');
          }
        } else if (!this.isOnline) {
          this._updateStatus('offline');
        } else {
          this.lastError = error ? (error.message || error.code) : 'Error de sincronización';
          this._updateStatus('error');
        }
      });
    }

    _buildModularPayloads(state) {
      const serverTs = (typeof firebase !== 'undefined' && firebase.firestore?.FieldValue?.serverTimestamp)
        ? firebase.firestore.FieldValue.serverTimestamp()
        : new Date().toISOString();
      const ua = (typeof navigator !== 'undefined' && navigator.userAgent) ? navigator.userAgent.slice(0, 80) : 'Node/Test';
      const commonMeta = {
        updatedAt: serverTs,
        writerClientId: this.clientId,
        writerUid: this.currentUser.uid,
        lastDevice: ua,
        version: '2.6.0'
      };

      const cleanedDeleted = pruneDeletedIds(state.deletedIds || {});
      const safeSettings = stripCloudSecrets(state.settings || {});

      const docs = {
        meta: sanitizeForFirestore({
          deletedIds: cleanedDeleted,
          settings: safeSettings,
          customSongs: state.customSongs || [],
          customTemplates: state.customTemplates || [],
          ...commonMeta,
          updatedAt: serverTs
        })
      };
      // Re-asegurar serverTimestamp si sanitizeForFirestore copió FieldValue sentinel
      docs.meta.updatedAt = serverTs;

      const personsList = Array.isArray(state.persons) ? state.persons : (Array.isArray(state.people) ? state.people : []);
      const sourceMap = {
        notes: state.notes || [],
        events: state.events || [],
        tasks: state.tasks || [],
        groups: state.groups || [],
        persons: personsList,
        songs: state.songs || [],
        liturgicalScripts: state.liturgicalScripts || [],
        attendance: state.attendance || [],
        finance: state.finance || []
      };

      MODULAR_COLLECTIONS.forEach((colKey) => {
        const items = sanitizeForFirestore(sourceMap[colKey]);
        docs[colKey] = {
          collection: colKey,
          items,
          ...commonMeta,
          updatedAt: serverTs
        };
      });

      return docs;
    }

    /**
     * Sube únicamente los documentos modulares que cambiaron (respetando rol del workspace y sin apiKey)
     */
    pushState(state, immediate = false) {
      if (!this.db || !this.currentUser) return Promise.resolve(false);

      this._cancelPendingPushTimers();

      const expectedScope = this.getScopeKey();
      const expectedSyncGen = this._syncGeneration;
      if (!this._lastPushedHashesByScope[expectedScope]) {
        this._lastPushedHashesByScope[expectedScope] = {};
      }
      this._lastPushedHashes = this._lastPushedHashesByScope[expectedScope];

      this._updateStatus(this.isOnline ? 'syncing' : 'offline');

      const doPush = async () => {
        if (!this.db || !this.currentUser || this.getScopeKey() !== expectedScope) {
          return false;
        }
        this._activePushCount += 1;
        const writtenIds = [];
        try {
          const collectionRef = this._getBaseCollectionRef();
          if (!collectionRef) return false;

          const scopeHashes = this._lastPushedHashesByScope[expectedScope] || {};
          this._lastPushedHashesByScope[expectedScope] = scopeHashes;
          this._lastPushedHashes = scopeHashes;

          const allowed = this.getAllowedDocIds();
          const allPayloads = this._buildModularPayloads(state);
          const changedDocs = [];

          for (const docId of MODULAR_DOC_IDS) {
            if (!allowed.has(docId)) continue;
            const payload = allPayloads[docId];
            // Hash sin timestamp para detectar cambios reales
            const comparable = { ...payload };
            delete comparable.updatedAt;
            const hash = JSON.stringify(comparable);
            if (scopeHashes[docId] !== hash) {
              changedDocs.push({ docId, payload, hash });
            }
          }

          if (changedDocs.length === 0) {
            this.lastError = null;
            if (this.isOnline && !this.hasPendingWrites && !this.lastSyncAt) {
              this._recordLastSyncAt(Date.now(), expectedScope);
            }
            this._updateStatus(this.isOnline ? (this.hasPendingWrites ? 'syncing' : 'synced') : 'offline');
            return true;
          }

          changedDocs.forEach(({ docId }) => {
            this._pendingWriteDocIds.add(docId);
            writtenIds.push(docId);
          });
          this.hasPendingWrites = this._pendingWriteDocIds.size > 0;
          this.pendingWritesCount = Math.max(this.pendingWritesCount, this._pendingWriteDocIds.size);
          this._updateStatus(this.isOnline ? 'syncing' : 'offline');

          if (typeof this.db.batch === 'function') {
            const batch = this.db.batch();
            changedDocs.forEach(({ docId, payload }) => {
              batch.set(collectionRef.doc(docId), payload);
            });
            await batch.commit();
          } else {
            for (const { docId, payload } of changedDocs) {
              await collectionRef.doc(docId).set(payload);
            }
          }

          if (this.getScopeKey() !== expectedScope || this._syncGeneration !== expectedSyncGen) {
            return false;
          }

          if (this._pendingScopeResetFor === expectedScope) {
            this._pendingScopeResetFor = null;
          }

          changedDocs.forEach(({ docId, hash }) => {
            scopeHashes[docId] = hash;
            this._pendingWriteDocIds.delete(docId);
          });

          this.hasPendingWrites = this._pendingWriteDocIds.size > 0;
          this.pendingWritesCount = this._pendingWriteDocIds.size;
          if (!this.hasPendingWrites && this.isOnline) {
            this._recordLastSyncAt(Date.now(), expectedScope);
          }
          this.lastError = null;
          this._updateStatus(this.isOnline ? (this.hasPendingWrites ? 'syncing' : 'synced') : 'offline');
          return true;
        } catch (err) {
          writtenIds.forEach(docId => this._pendingWriteDocIds.delete(docId));
          this.hasPendingWrites = this._pendingWriteDocIds.size > 0;
          this.pendingWritesCount = this._pendingWriteDocIds.size;
          console.error('[Firebase Sync] Error guardando en Firestore:', err);
          if (err && err.code === 'permission-denied') {
            this.lastError = 'Permiso denegado: verifica las Reglas de Firestore o tu rol en el espacio compartido.';
            this._updateStatus('error');
            if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
              window.showToast('⚠️ Error de permisos en Firebase. Tu rol actual no puede editar esa sección o faltan las Reglas.', 'error');
            }
          } else {
            this.lastError = err ? (err.message || err.code) : 'Error al guardar';
            this._updateStatus(this.isOnline ? 'synced' : 'offline');
          }
          return false;
        } finally {
          this._activePushCount = Math.max(0, this._activePushCount - 1);
        }
      };

      if (immediate) {
        return doPush();
      }
      return new Promise((resolve) => {
        this._pendingPushResolvers.add(resolve);
        this.saveTimeout = setTimeout(async () => {
          this.saveTimeout = null;
          this._pendingPushResolvers.delete(resolve);
          const ok = await doPush();
          resolve(ok);
        }, 1000);
      });
    }

    /**
     * Crea un nuevo espacio compartido del colegio con el usuario actual como coordinador
     */
    async createWorkspace(workspaceName) {
      if (!this.db || !this.currentUser) {
        throw new Error('Debes iniciar sesión con Google primero.');
      }
      const cleanName = String(workspaceName || '').trim();
      if (cleanName.length < 3) {
        throw new Error('Ingresa un nombre válido para el espacio pastoral (mínimo 3 caracteres).');
      }
      const wsRef = this.db.collection('workspaces').doc();
      const serverTs = firebase.firestore.FieldValue.serverTimestamp();
      const payload = {
        name: cleanName.slice(0, 80),
        ownerUid: this.currentUser.uid,
        members: { [this.currentUser.uid]: 'coordinador' },
        memberNames: { [this.currentUser.uid]: this.currentUser.displayName || this.currentUser.email || 'Coordinador' },
        createdAt: serverTs,
        updatedAt: serverTs
      };
      await wsRef.set(payload);
      return this.setActiveWorkspace({ id: wsRef.id, name: payload.name, role: 'coordinador' });
    }

    /**
     * Genera un código de invitación para un rol específico en el espacio compartido
     */
    async createWorkspaceInvite(role = 'catequista') {
      if (!this.db || !this.currentUser || !this.activeWorkspace?.id) {
        throw new Error('Debes estar dentro de un espacio compartido como coordinador.');
      }
      const validRole = ['coordinador', 'catequista', 'coro'].includes(role) ? role : 'catequista';
      const code = generateInviteCode();
      const serverTs = (typeof firebase !== 'undefined' && firebase.firestore?.FieldValue?.serverTimestamp)
        ? firebase.firestore.FieldValue.serverTimestamp()
        : new Date().toISOString();
      await this.db.collection('workspaceInvites').doc(code).set({
        workspaceId: this.activeWorkspace.id,
        workspaceName: this.activeWorkspace.name,
        role: validRole,
        active: true,
        usedCount: 0,
        createdBy: this.currentUser.uid,
        createdAt: serverTs
      });
      return { code, role: validRole };
    }

    /**
     * Se une a un espacio compartido del colegio mediante un código de invitación
     */
    async joinWorkspaceByInvite(inviteCode) {
      if (!this.db || !this.currentUser) {
        throw new Error('Debes iniciar sesión con Google primero.');
      }
      const cleanCode = String(inviteCode || '').trim().toUpperCase();
      if (!cleanCode) {
        throw new Error('Ingresa un código de invitación válido.');
      }

      const inviteRef = this.db.collection('workspaceInvites').doc(cleanCode);
      const inviteSnap = await inviteRef.get();
      if (!inviteSnap.exists) {
        throw new Error('Código de invitación inválido o revocado.');
      }
      const invite = inviteSnap.data() || {};
      if (!invite.active || !invite.workspaceId || !['coordinador', 'catequista', 'coro'].includes(invite.role)) {
        throw new Error('Esta invitación ya no está activa.');
      }

      if (invite.expiresAt) {
        const expMs = toEpochMs(invite.expiresAt);
        if (expMs > 0 && expMs <= Date.now()) {
          throw new Error('Esta invitación ha expirado.');
        }
      }

      const currentUsed = Number.isFinite(Number(invite.usedCount)) ? Math.max(0, Math.floor(Number(invite.usedCount))) : 0;
      const hasMaxUses = invite.maxUses !== undefined && invite.maxUses !== null && Number.isFinite(Number(invite.maxUses));
      const maxUsesNum = hasMaxUses ? Math.floor(Number(invite.maxUses)) : null;
      if (hasMaxUses && currentUsed >= maxUsesNum) {
        throw new Error('Esta invitación ya alcanzó su límite máximo de usos.');
      }

      const nextUsed = currentUsed + 1;
      const nextActive = (hasMaxUses && nextUsed >= maxUsesNum) ? false : Boolean(invite.active);

      const serverTs = (typeof firebase !== 'undefined' && firebase.firestore?.FieldValue?.serverTimestamp)
        ? firebase.firestore.FieldValue.serverTimestamp()
        : new Date().toISOString();
      const uid = this.currentUser.uid;
      const memberDisplayName = String(this.currentUser.displayName || this.currentUser.email || 'Colaborador').slice(0, 120);

      const wsRef = this.db.collection('workspaces').doc(invite.workspaceId);
      const wsUpdate = {
        [`members.${uid}`]: invite.role,
        inviteCodeUsed: cleanCode,
        updatedAt: serverTs
      };
      if (memberDisplayName) {
        wsUpdate[`memberNames.${uid}`] = memberDisplayName;
      }

      const inviteUpdate = {
        usedCount: nextUsed,
        active: nextActive,
        updatedAt: serverTs
      };

      if (typeof this.db.batch === 'function') {
        const batch = this.db.batch();
        batch.update(wsRef, wsUpdate);
        batch.update(inviteRef, inviteUpdate);
        await batch.commit();
      } else {
        await wsRef.update(wsUpdate);
        await inviteRef.update(inviteUpdate);
      }

      let wsName = invite.workspaceName || 'Colegio Compartido';
      if (typeof wsRef.get === 'function') {
        try {
          const wsSnap = await wsRef.get();
          if (wsSnap && wsSnap.exists) {
            const wsData = wsSnap.data() || {};
            if (wsData.name) wsName = wsData.name;
          }
        } catch (_) {}
      }

      return this.setActiveWorkspace({
        id: invite.workspaceId,
        name: wsName,
        role: invite.role
      });
    }

    async getWorkspaceDetails() {
      if (!this.db || !this.currentUser || !this.activeWorkspace?.id) return null;
      const snap = await this.db.collection('workspaces').doc(this.activeWorkspace.id).get();
      if (!snap.exists) return null;
      return { id: snap.id, ...snap.data() };
    }

    async updateWorkspaceMemberRole(targetUid, newRole) {
      if (!this.db || !this.currentUser || !this.activeWorkspace?.id) return false;
      if (!['coordinador', 'catequista', 'coro'].includes(newRole)) {
        throw new Error('Rol inválido.');
      }
      const wsRef = this.db.collection('workspaces').doc(this.activeWorkspace.id);
      await wsRef.update({
        [`members.${targetUid}`]: newRole,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
      });
      return true;
    }

    async removeWorkspaceMember(targetUid) {
      if (!this.db || !this.currentUser || !this.activeWorkspace?.id) return false;
      const wsRef = this.db.collection('workspaces').doc(this.activeWorkspace.id);
      await wsRef.update({
        [`members.${targetUid}`]: firebase.firestore.FieldValue.delete(),
        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
      });
      return true;
    }

    leaveWorkspace() {
      return this.setActiveWorkspace(null);
    }

    /**
     * Fusión inteligente entre datos remotos de la nube y locales
     */
    mergeStates(localState, remoteState) {
      if (!remoteState) return localState;
      if (!localState) return remoteState;

      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      const localScope = localState._syncScope || null;
      const remoteScope = remoteState._syncScope || null;
      const isScopeTransition = Boolean(
        (localScope && remoteScope && localScope !== remoteScope) ||
        (this._pendingScopeResetFor && remoteScope && remoteScope === this._pendingScopeResetFor)
      );

      const getTimestamp = (item) => {
        if (!item) return 0;
        const upd = toEpochMs(item.updatedAt);
        if (upd > 0) return upd;
        return toEpochMs(item.createdAt);
      };

      const sealItem = (item) => {
        if (!item || typeof item !== 'object') return item;
        const explicitUpd = toIsoTimestamp(item.updatedAt, '');
        const fallbackUpd = explicitUpd || toIsoTimestamp(item.createdAt, '') || nowIso;
        return { ...item, updatedAt: fallbackUpd };
      };

      const chooseWinner = (localItem, remoteItem) => {
        const localDate = getTimestamp(localItem);
        const remoteDate = getTimestamp(remoteItem);
        if (localDate !== remoteDate) {
          return localDate > remoteDate ? localItem : remoteItem;
        }
        const localHasUpd = toEpochMs(localItem.updatedAt) > 0;
        const remoteHasUpd = toEpochMs(remoteItem.updatedAt) > 0;
        if (localHasUpd !== remoteHasUpd) {
          return localHasUpd ? localItem : remoteItem;
        }
        const localScore = scoreItemCompleteness(localItem);
        const remoteScore = scoreItemCompleteness(remoteItem);
        if (localScore !== remoteScore) {
          return localScore > remoteScore ? localItem : remoteItem;
        }
        const localCanon = canonicalSerialize(localItem);
        const remoteCanon = canonicalSerialize(remoteItem);
        if (localCanon !== remoteCanon) {
          return localCanon > remoteCanon ? localItem : remoteItem;
        }
        return remoteItem;
      };

      const localSettings = localState.settings || {};
      const remoteSettings = stripCloudSecrets(remoteState.settings || {});
      const preservedApiKey = localSettings.cloud?.apiKey || '';
      const localCloud = (localSettings.cloud && typeof localSettings.cloud === 'object') ? localSettings.cloud : {};
      const remoteCloud = (remoteSettings.cloud && typeof remoteSettings.cloud === 'object') ? remoteSettings.cloud : {};

      if (isScopeTransition) {
        this._pendingScopeResetFor = null;
        const remoteDeleted = pruneDeletedIds(remoteState.deletedIds || {}, now);
        const filterRemote = (arr = []) => (Array.isArray(arr) ? arr : [])
          .filter(item => item && item.id && !remoteDeleted[String(item.id)])
          .map(sealItem);
        const remoteStateTs = toEpochMs(remoteState.updatedAt);
        return {
          ...remoteState,
          _syncScope: remoteScope || this.getScopeKey(),
          updatedAt: remoteStateTs > 0 ? new Date(remoteStateTs).toISOString() : nowIso,
          deletedIds: remoteDeleted,
          notes: filterRemote(remoteState.notes),
          events: filterRemote(remoteState.events),
          tasks: filterRemote(remoteState.tasks),
          groups: filterRemote(remoteState.groups),
          persons: filterRemote(remoteState.persons || remoteState.people),
          songs: filterRemote(remoteState.songs),
          liturgicalScripts: filterRemote(remoteState.liturgicalScripts),
          attendance: filterRemote(remoteState.attendance),
          finance: filterRemote(remoteState.finance),
          customSongs: filterRemote(remoteState.customSongs),
          customTemplates: filterRemote(remoteState.customTemplates),
          settings: {
            ...remoteSettings,
            cloud: {
              ...localCloud,
              ...remoteCloud,
              apiKey: preservedApiKey
            }
          }
        };
      }

      const combinedDeleted = {};
      for (const src of [localState.deletedIds, remoteState.deletedIds]) {
        if (src && typeof src === 'object' && !Array.isArray(src)) {
          for (const [id, ts] of Object.entries(src)) {
            const num = Number(ts);
            if (Number.isFinite(num) && num > 0) {
              combinedDeleted[id] = Math.max(combinedDeleted[id] || 0, num);
            }
          }
        }
      }
      const allDeleted = pruneDeletedIds(combinedDeleted, now);

      const mergeById = (localArr = [], remoteArr = []) => {
        const map = new Map();
        (Array.isArray(remoteArr) ? remoteArr : []).forEach(item => {
          if (item && item.id && !allDeleted[String(item.id)]) {
            map.set(String(item.id), item);
          }
        });
        (Array.isArray(localArr) ? localArr : []).forEach(localItem => {
          if (!localItem || !localItem.id || allDeleted[String(localItem.id)]) return;
          const idKey = String(localItem.id);
          const remoteItem = map.get(idKey);
          if (!remoteItem) {
            map.set(idKey, localItem);
          } else {
            map.set(idKey, chooseWinner(localItem, remoteItem));
          }
        });
        return Array.from(map.values()).map(sealItem);
      };

      const localStateTs = toEpochMs(localState.updatedAt);
      const remoteStateTs = toEpochMs(remoteState.updatedAt);
      const preferRemoteSettings = remoteStateTs > localStateTs;
      const mergedCloud = preferRemoteSettings
        ? { ...localCloud, ...remoteCloud, apiKey: preservedApiKey }
        : { ...remoteCloud, ...localCloud, apiKey: preservedApiKey };
      const mergedSettings = preferRemoteSettings
        ? { ...localSettings, ...remoteSettings, cloud: mergedCloud }
        : { ...remoteSettings, ...localSettings, cloud: mergedCloud };

      const mergedPersons = mergeById(localState.persons || localState.people, remoteState.persons || remoteState.people);
      const maxStateTs = Math.max(localStateTs, remoteStateTs);

      return {
        ...localState,
        _syncScope: remoteScope || localScope || this.getScopeKey(),
        updatedAt: maxStateTs > 0 ? new Date(maxStateTs).toISOString() : nowIso,
        deletedIds: allDeleted,
        notes: mergeById(localState.notes, remoteState.notes),
        events: mergeById(localState.events, remoteState.events),
        tasks: mergeById(localState.tasks, remoteState.tasks),
        groups: mergeById(localState.groups, remoteState.groups),
        persons: mergedPersons,
        songs: mergeById(localState.songs, remoteState.songs),
        liturgicalScripts: mergeById(localState.liturgicalScripts, remoteState.liturgicalScripts),
        attendance: mergeById(localState.attendance, remoteState.attendance),
        finance: mergeById(localState.finance, remoteState.finance),
        customSongs: mergeById(localState.customSongs, remoteState.customSongs),
        customTemplates: mergeById(localState.customTemplates, remoteState.customTemplates),
        settings: mergedSettings
      };
    }

    _updateStatus(status) {
      this.syncStatus = status;
      const details = this.getSyncDetails();
      this.statusListeners.forEach(fn => {
        try { fn(status, this.currentUser, this.lastError, details); } catch (_) {}
      });
    }

    _notifyDataUpdate(remoteState, remoteUpdatedAt) {
      this.dataUpdateListeners.forEach(fn => {
        try { fn(remoteState, remoteUpdatedAt); } catch (_) {}
      });
    }

    _notifyWorkspaceChange(wsData = null) {
      const ws = this.getActiveWorkspace();
      this.workspaceListeners.forEach(fn => {
        try { fn(ws, wsData); } catch (_) {}
      });
    }

    onStatusChange(callback) {
      this.statusListeners.add(callback);
      callback(this.syncStatus, this.currentUser, this.lastError, this.getSyncDetails());
      return () => this.statusListeners.delete(callback);
    }

    onDataUpdate(callback) {
      this.dataUpdateListeners.add(callback);
      return () => this.dataUpdateListeners.delete(callback);
    }

    onWorkspaceChange(callback) {
      this.workspaceListeners.add(callback);
      callback(this.getActiveWorkspace(), null);
      return () => this.workspaceListeners.delete(callback);
    }
  }

  const exportsObj = {
    PastoralFirebaseService,
    pruneDeletedIds,
    stripCloudSecrets,
    MODULAR_COLLECTIONS,
    MODULAR_DOC_IDS,
    ROLE_PERMISSIONS,
    DELETED_ID_TTL_MS
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportsObj;
  }
  if (typeof window !== 'undefined') {
    window.pastoralFirebase = new PastoralFirebaseService();
    window.PastoralFirebaseUtils = exportsObj;
  }

})(typeof window !== 'undefined' ? window : globalThis);
