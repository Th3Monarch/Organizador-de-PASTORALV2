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

  const MODULAR_COLLECTIONS = ['notes', 'events', 'tasks', 'groups', 'persons', 'songs', 'liturgicalScripts'];
  const MODULAR_DOC_IDS = ['meta', ...MODULAR_COLLECTIONS];
  const ROLE_PERMISSIONS = {
    coordinador: new Set(MODULAR_DOC_IDS),
    catequista: new Set(['notes', 'events', 'tasks', 'groups', 'persons']),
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
      this.unsubscribeSnapshot = null;
      this.unsubscribeWorkspaceDoc = null;
      this.syncStatus = 'disconnected'; // 'disconnected' | 'synced' | 'syncing' | 'offline' | 'error'
      this.lastError = null;
      this.statusListeners = new Set();
      this.dataUpdateListeners = new Set();
      this.workspaceListeners = new Set();
      this.saveTimeout = null;
      this.isInitialized = false;
      this.isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
      this.clientId = 'client_' + Math.random().toString(36).substring(2, 11) + '_' + Date.now();
      this._syncingTimeout = null;
      this._lastPushedHashes = {};
      this.hasPendingWrites = false;
      this.pendingWritesCount = 0;
      this._pendingWriteDocIds = new Set();
      this.lastSyncAt = this._loadLastSyncAt();
      this.activeWorkspace = this._loadStoredWorkspace();

      this._initNetworkListeners();
    }

    _loadLastSyncAt() {
      try {
        const raw = safeStorageGet(LAST_SYNC_KEY);
        if (!raw) return null;
        const num = Number(raw);
        return Number.isFinite(num) && num > 0 ? num : null;
      } catch (_) {
        return null;
      }
    }

    _recordLastSyncAt(ts = Date.now()) {
      const num = Number(ts);
      if (!Number.isFinite(num) || num <= 0) return;
      this.lastSyncAt = num;
      safeStorageSet(LAST_SYNC_KEY, String(num));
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

    setActiveWorkspace(workspaceOrNull) {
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
      this._lastPushedHashes = {};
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

        this.auth.onAuthStateChanged(async (user) => {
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
        console.warn('[Firebase Sync] Popup bloqueado o fallido, intentando con Redirección:', err.code);
        const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
        if (err.code === 'auth/popup-blocked' || err.code === 'auth/popup-closed-by-user' || /iPad|iPhone|iPod|Android/.test(ua)) {
          await this.auth.signInWithRedirect(provider);
        } else {
          throw err;
        }
      }
    }

    /**
     * Cerrar sesión
     */
    async signOut() {
      this._stopListeners();
      if (this.auth) {
        await this.auth.signOut();
      }
      this.currentUser = null;
      this._pendingWriteDocIds.clear();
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

    _assembleStateFromSnapshotDocs(docsById) {
      const legacy = docsById.mainState && docsById.mainState.state ? docsById.mainState.state : {};
      const metaDoc = docsById.meta || {};
      const metaState = metaDoc.state && typeof metaDoc.state === 'object' ? metaDoc.state : metaDoc;

      const assembled = {
        deletedIds: pruneDeletedIds(metaState.deletedIds || legacy.deletedIds || {}),
        settings: stripCloudSecrets(metaState.settings || legacy.settings || {}),
        customSongs: Array.isArray(metaState.customSongs) ? metaState.customSongs : (legacy.customSongs || []),
        customTemplates: Array.isArray(metaState.customTemplates) ? metaState.customTemplates : (legacy.customTemplates || [])
      };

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

      // Si está en un espacio de trabajo del colegio, vigilar también membresía y rol en tiempo real
      if (this.activeWorkspace && this.activeWorkspace.id) {
        const wsRef = this.db.collection('workspaces').doc(this.activeWorkspace.id);
        if (wsRef && typeof wsRef.onSnapshot === 'function') {
          this.unsubscribeWorkspaceDoc = wsRef.onSnapshot((wsSnap) => {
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
            if (this.syncStatus === 'syncing' && this.isOnline && !this.hasPendingWrites) {
              this._updateStatus('synced');
            }
          }, 4000);
        } else {
          if (this._syncingTimeout) clearTimeout(this._syncingTimeout);
          this._pendingWriteDocIds.clear();
          this.hasPendingWrites = false;
          this.pendingWritesCount = 0;
          this._recordLastSyncAt(Date.now());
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
            const d = ch.doc.data();
            return d && d.writerClientId === this.clientId;
          });
          if (onlySelfEcho) {
            return;
          }

          if (!snapshotPending && Object.keys(docsById).length > 0) {
            const { assembled, hasLegacyOnly } = this._assembleStateFromSnapshotDocs(docsById);
            this._notifyDataUpdate(assembled, Date.now());
            // Migración transparente única de mainState -> documentos modulares
            if (hasLegacyOnly && this.canEditCollection('meta')) {
              setTimeout(() => {
                this.pushState(assembled, true).catch(() => {});
              }, 600);
            }
          }
        } else if (!this.activeWorkspace) {
          // Cuenta personal nueva sin documentos aún: subir estado local inicial
          console.log('[Firebase Sync] Creando documentos modulares iniciales en la nube para el usuario...');
          if (typeof window !== 'undefined' && window.pastoral && typeof window.pastoral.getData === 'function') {
            window.pastoral.getData().then(localState => {
              if (localState) this.pushState(localState, true);
            });
          }
        }
      }, (error) => {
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
        liturgicalScripts: state.liturgicalScripts || []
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

      if (this.saveTimeout) {
        clearTimeout(this.saveTimeout);
        this.saveTimeout = null;
      }

      this._updateStatus(this.isOnline ? 'syncing' : 'offline');

      const doPush = async () => {
        try {
          const collectionRef = this._getBaseCollectionRef();
          if (!collectionRef) return false;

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
            if (this._lastPushedHashes[docId] !== hash) {
              changedDocs.push({ docId, payload, hash });
            }
          }

          if (changedDocs.length === 0) {
            this.lastError = null;
            if (this.isOnline && !this.hasPendingWrites && !this.lastSyncAt) {
              this._recordLastSyncAt(Date.now());
            }
            this._updateStatus(this.isOnline ? (this.hasPendingWrites ? 'syncing' : 'synced') : 'offline');
            return true;
          }

          changedDocs.forEach(({ docId }) => this._pendingWriteDocIds.add(docId));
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

          changedDocs.forEach(({ docId, hash }) => {
            this._lastPushedHashes[docId] = hash;
            this._pendingWriteDocIds.delete(docId);
          });

          this.hasPendingWrites = this._pendingWriteDocIds.size > 0;
          this.pendingWritesCount = this._pendingWriteDocIds.size;
          if (!this.hasPendingWrites && this.isOnline) {
            this._recordLastSyncAt(Date.now());
          }
          this.lastError = null;
          this._updateStatus(this.isOnline ? (this.hasPendingWrites ? 'syncing' : 'synced') : 'offline');
          return true;
        } catch (err) {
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
        }
      };

      if (immediate) {
        return doPush();
      }
      return new Promise((resolve) => {
        this.saveTimeout = setTimeout(async () => {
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
      await this.db.collection('workspaceInvites').doc(code).set({
        workspaceId: this.activeWorkspace.id,
        workspaceName: this.activeWorkspace.name,
        role: validRole,
        active: true,
        createdBy: this.currentUser.uid,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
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

      const inviteSnap = await this.db.collection('workspaceInvites').doc(cleanCode).get();
      if (!inviteSnap.exists) {
        throw new Error('Código de invitación inválido o revocado.');
      }
      const invite = inviteSnap.data() || {};
      if (!invite.active || !invite.workspaceId || !['coordinador', 'catequista', 'coro'].includes(invite.role)) {
        throw new Error('Esta invitación ya no está activa.');
      }

      const wsRef = this.db.collection('workspaces').doc(invite.workspaceId);
      const wsSnap = await wsRef.get();
      if (!wsSnap.exists) {
        throw new Error('El espacio pastoral asociado ya no existe.');
      }
      const wsData = wsSnap.data() || {};
      const nextMembers = { ...(wsData.members || {}), [this.currentUser.uid]: invite.role };
      const nextNames = { ...(wsData.memberNames || {}), [this.currentUser.uid]: this.currentUser.displayName || this.currentUser.email || 'Colaborador' };

      await wsRef.update({
        members: nextMembers,
        memberNames: nextNames,
        inviteCodeUsed: cleanCode,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
      });

      return this.setActiveWorkspace({
        id: invite.workspaceId,
        name: wsData.name || invite.workspaceName || 'Colegio Compartido',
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

      const getTimestamp = (item) => {
        if (!item) return 0;
        const val = item.updatedAt || item.createdAt || item.date;
        if (!val) return 0;
        const t = new Date(val).getTime();
        return isNaN(t) ? 0 : t;
      };

      const allDeleted = pruneDeletedIds({
        ...(localState.deletedIds || {}),
        ...(remoteState.deletedIds || {})
      });

      const mergeById = (localArr = [], remoteArr = []) => {
        const map = new Map();
        (Array.isArray(remoteArr) ? remoteArr : []).forEach(item => {
          if (item && item.id && !allDeleted[String(item.id)]) {
            map.set(String(item.id), item);
          }
        });
        (Array.isArray(localArr) ? localArr : []).forEach(localItem => {
          if (!localItem || !localItem.id || allDeleted[String(localItem.id)]) return;
          const remoteItem = map.get(String(localItem.id));
          if (!remoteItem) {
            map.set(String(localItem.id), localItem);
          } else {
            const localDate = getTimestamp(localItem);
            const remoteDate = getTimestamp(remoteItem);
            if (localDate >= remoteDate) {
              map.set(String(localItem.id), localItem);
            }
          }
        });
        return Array.from(map.values());
      };

      const localSettings = localState.settings || {};
      const remoteSettings = stripCloudSecrets(remoteState.settings || {});
      const preservedApiKey = localSettings.cloud?.apiKey || '';
      const mergedCloud = {
        ...(remoteSettings.cloud || {}),
        ...(localSettings.cloud || {}),
        apiKey: preservedApiKey
      };

      const mergedPersons = mergeById(localState.persons || localState.people, remoteState.persons || remoteState.people);

      return {
        ...localState,
        deletedIds: allDeleted,
        notes: mergeById(localState.notes, remoteState.notes),
        events: mergeById(localState.events, remoteState.events),
        tasks: mergeById(localState.tasks, remoteState.tasks),
        groups: mergeById(localState.groups, remoteState.groups),
        persons: mergedPersons,
        songs: mergeById(localState.songs, remoteState.songs),
        liturgicalScripts: mergeById(localState.liturgicalScripts, remoteState.liturgicalScripts),
        customSongs: mergeById(localState.customSongs, remoteState.customSongs),
        customTemplates: mergeById(localState.customTemplates, remoteState.customTemplates),
        settings: {
          ...remoteSettings,
          ...localSettings,
          cloud: mergedCloud
        }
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
