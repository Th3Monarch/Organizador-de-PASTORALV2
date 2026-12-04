/**
 * tests/prod-sync.test.js
 * Pruebas unitarias autónomas para sincronización Firebase, aislamiento de espacios,
 * seguridad Auth y alineación de contratos PWA Adapter (IMP-FIX-05, 07, 10).
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

function loadFirebaseInSandbox({ userAgent = 'NodeSyncTest', localStorageInit = {}, pastoralMock = null } = {}) {
  const mem = new Map(Object.entries(localStorageInit));
  const sandbox = {
    console,
    Math, Date, Array, Object, String, Number, Boolean, JSON, Map, Set, Promise, RegExp, Error,
    setTimeout, clearTimeout,
    navigator: { onLine: true, userAgent },
    localStorage: {
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => mem.set(k, String(v)),
      removeItem: (k) => mem.delete(k)
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  if (pastoralMock) {
    sandbox.pastoral = pastoralMock;
  }
  sandbox.addEventListener = () => {};
  sandbox.window.addEventListener = () => {};

  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'renderer/pastoral-firebase.js'), 'utf8'), sandbox);
  return {
    sandbox,
    svc: sandbox.window.pastoralFirebase,
    PastoralFirebaseService: sandbox.window.PastoralFirebaseUtils.PastoralFirebaseService,
    mem
  };
}

function loadPwaAdapterInSandbox({ notificationPermission = 'default', withNotification = true, openFn = null, filePickerPayload = null } = {}) {
  const mem = new Map();
  let lastCreatedLink = null;
  let lastNotified = null;

  const sandbox = {
    console,
    Math, Date, Array, Object, String, Number, Boolean, JSON, Map, Set, Promise, RegExp, Error, URL,
    Blob: globalThis.Blob,
    AbortController,
    encodeURIComponent,
    setTimeout, clearTimeout,
    localStorage: {
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => mem.set(k, String(v)),
      removeItem: (k) => mem.delete(k)
    },
    navigator: { onLine: true, userAgent: 'NodePwaSyncTest' },
    PastoralSongData: require(path.join(ROOT, 'song-data.js')),
    PastoralTemplates: require(path.join(ROOT, 'liturgical-templates.js'))
  };

  if (typeof openFn === 'function') {
    sandbox.open = openFn;
  }
  sandbox.location = { protocol: 'http:', href: 'https://app.pastoral.local/' };

  if (withNotification) {
    function MockNotification(title, opts) {
      lastNotified = { title, opts };
    }
    MockNotification.permission = notificationPermission;
    sandbox.Notification = MockNotification;
  }

  sandbox.FileReader = class MockFileReader {
    readAsText(file) {
      setTimeout(() => {
        if (this.onload) {
          this.onload({ target: { result: file._content } });
        }
      }, 0);
    }
  };

  sandbox.document = {
    createElement(tag) {
      if (tag === 'input') {
        const inputEl = {
          type: 'file',
          accept: '',
          onchange: null,
          oncancel: null,
          click() {
            setTimeout(() => {
              if (filePickerPayload === 'CANCEL_EVENT' && typeof inputEl.oncancel === 'function') {
                inputEl.oncancel();
              } else if (filePickerPayload === 'EMPTY_FILES' && typeof inputEl.onchange === 'function') {
                inputEl.onchange({ target: { files: [] } });
              } else if (typeof filePickerPayload === 'string' && typeof inputEl.onchange === 'function') {
                inputEl.onchange({ target: { files: [{ _content: filePickerPayload }] } });
              }
            }, 0);
          }
        };
        return inputEl;
      }
      const el = {
        tagName: tag,
        href: '',
        target: '',
        rel: '',
        download: '',
        clicked: false,
        removed: false,
        click() { el.clicked = true; },
        remove() { el.removed = true; }
      };
      lastCreatedLink = el;
      return el;
    },
    body: { appendChild() {}, removeChild() {} },
    addEventListener() {}
  };

  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'web/app/pastoral-pwa-adapter.js'), 'utf8'), sandbox);

  return {
    pwa: sandbox.pastoral,
    internals: sandbox.__PastoralPwaInternals,
    sandbox,
    getLastCreatedLink: () => lastCreatedLink,
    getLastNotified: () => lastNotified
  };
}

async function runTests() {
  // 1. Paridad byte-a-byte entre renderer/pastoral-firebase.js y web/app/pastoral-firebase.js
  {
    const a = fs.readFileSync(path.join(ROOT, 'renderer/pastoral-firebase.js'));
    const b = fs.readFileSync(path.join(ROOT, 'web/app/pastoral-firebase.js'));
    assert.strictEqual(Buffer.compare(a, b), 0, 'pastoral-firebase.js debe ser byte-idéntico');
  }

  // 2. Guardia onSnapshot (!fromCache) en nube personal (ERR-LOG-13)
  {
    let getDataCalls = 0;
    let pushCalls = 0;
    const { svc } = loadFirebaseInSandbox({
      pastoralMock: {
        getData: async () => {
          getDataCalls++;
          return { deletedIds: {}, notes: [{ id: 'seed-1', title: 'Semilla' }], settings: {} };
        }
      }
    });

    let snapshotCb = null;
    svc.currentUser = { uid: 'u_cache', email: 'u@colegio.cl' };
    svc.db = {
      collection: () => ({
        doc: () => ({
          collection: () => ({
            onSnapshot: (_opts, cb) => { snapshotCb = cb; return () => {}; }
          })
        })
      }),
      batch: () => ({
        set: () => {},
        commit: async () => { pushCalls++; }
      })
    };
    svc.pushState = async () => { pushCalls++; return true; };

    svc._startRealtimeSync();
    assert(typeof snapshotCb === 'function', 'Debe registrar listener onSnapshot');

    // Caso 2a: snapshot vacío desde caché local -> NO debe subir estado semilla
    snapshotCb({
      empty: true,
      metadata: { fromCache: true, hasPendingWrites: false },
      docs: [],
      docChanges: () => []
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(getDataCalls, 0, 'Con empty && fromCache NO debe leer/subir estado semilla');
    assert.strictEqual(pushCalls, 0, 'Con empty && fromCache NO debe llamar pushState');

    // Caso 2b: snapshot vacío confirmado por servidor (!fromCache) -> sí inicializa nube personal
    snapshotCb({
      empty: true,
      metadata: { fromCache: false, hasPendingWrites: false },
      docs: [],
      docChanges: () => []
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(getDataCalls, 1, 'Con empty && !fromCache debe leer estado inicial');
    assert.strictEqual(pushCalls, 1, 'Con empty && !fromCache debe subir estado inicial');
  }

  // 3. Batch atómico en joinWorkspaceByInvite alineado con firestore.rules 570-603 (ERR-LOG-14)
  {
    const { sandbox, svc } = loadFirebaseInSandbox();
    const serverSentinel = { _type: 'serverTimestamp' };
    sandbox.firebase = {
      firestore: {
        FieldValue: {
          serverTimestamp: () => serverSentinel,
          delete: () => ({ _type: 'delete' })
        }
      }
    };

    const batchUpdates = [];
    let batchCommitted = false;
    let wsGetCalledBeforeCommit = false;

    const invitesStore = {
      'PAS-ABC123-WXYZ': {
        workspaceId: 'ws_san_lucas',
        workspaceName: 'Colegio San Lucas',
        role: 'catequista',
        active: true,
        usedCount: 2,
        maxUses: 3
      },
      'PAS-EXPIRED-0001': {
        workspaceId: 'ws_san_lucas',
        role: 'coro',
        active: true,
        usedCount: 0,
        expiresAt: new Date(Date.now() - 60000).toISOString()
      },
      'PAS-MAXED-0002': {
        workspaceId: 'ws_san_lucas',
        role: 'coro',
        active: true,
        usedCount: 5,
        maxUses: 5
      }
    };

    svc.currentUser = { uid: 'uid_cat_9', displayName: 'Ana Catequista', email: 'ana@colegio.cl' };
    svc.db = {
      collection(colName) {
        return {
          doc(docId) {
            return {
              _path: `${colName}/${docId}`,
              async get() {
                if (colName === 'workspaceInvites') {
                  const data = invitesStore[docId];
                  return { exists: Boolean(data), data: () => (data ? { ...data } : null) };
                }
                if (colName === 'workspaces') {
                  if (!batchCommitted) wsGetCalledBeforeCommit = true;
                  return { exists: true, data: () => ({ name: 'Colegio San Lucas', members: { uid_cat_9: 'catequista' } }) };
                }
                return { exists: false, data: () => null };
              },
              onSnapshot: () => () => {},
              collection: () => ({ onSnapshot: () => () => {} })
            };
          }
        };
      },
      batch() {
        const ops = [];
        return {
          update(ref, data) {
            ops.push({ path: ref._path, data });
          },
          async commit() {
            batchCommitted = true;
            batchUpdates.push(...ops);
          }
        };
      }
    };

    const wsResult = await svc.joinWorkspaceByInvite('pas-abc123-wxyz');
    assert.strictEqual(wsGetCalledBeforeCommit, false, 'No debe leer workspaces/{wsId} antes de unirse (regla de lectura solo miembros)');
    assert.strictEqual(batchCommitted, true, 'Debe confirmar WriteBatch atómico');
    assert.strictEqual(batchUpdates.length, 2, 'La batch debe contener exactamente 2 updates (workspace + invite)');

    const wsOp = batchUpdates.find((o) => o.path === 'workspaces/ws_san_lucas');
    const invOp = batchUpdates.find((o) => o.path === 'workspaceInvites/PAS-ABC123-WXYZ');
    assert(wsOp && invOp, 'Debe actualizar ambos documentos en la misma batch');

    assert.deepStrictEqual(
      Object.keys(wsOp.data).sort(),
      ['inviteCodeUsed', 'memberNames.uid_cat_9', 'members.uid_cat_9', 'updatedAt'].sort(),
      'workspaces/{wsId} solo debe afectar members.<uid>, memberNames.<uid>, inviteCodeUsed y updatedAt'
    );
    assert.strictEqual(wsOp.data['members.uid_cat_9'], 'catequista');
    assert.strictEqual(wsOp.data['memberNames.uid_cat_9'], 'Ana Catequista');
    assert.strictEqual(wsOp.data.inviteCodeUsed, 'PAS-ABC123-WXYZ');
    assert.strictEqual(wsOp.data.updatedAt, serverSentinel);

    assert.deepStrictEqual(
      Object.keys(invOp.data).sort(),
      ['active', 'updatedAt', 'usedCount'].sort(),
      'workspaceInvites/{code} solo debe afectar usedCount, active y updatedAt'
    );
    assert.strictEqual(invOp.data.usedCount, 3);
    assert.strictEqual(invOp.data.active, false, 'active debe pasar a false cuando usedCount alcanza maxUses');
    assert.strictEqual(invOp.data.updatedAt, serverSentinel);
    assert.strictEqual(wsResult.id, 'ws_san_lucas');
    assert.strictEqual(wsResult.role, 'catequista');

    await assert.rejects(() => svc.joinWorkspaceByInvite('PAS-EXPIRED-0001'), /expirado/);
    await assert.rejects(() => svc.joinWorkspaceByInvite('PAS-MAXED-0002'), /límite máximo/);
  }

  // 4. mergeStates determinístico, sellado de updatedAt, sin 0 >= 0 pisando datos válidos y poda coherente (ERR-LOG-15)
  {
    const { svc } = loadFirebaseInSandbox();
    const freshTs = Date.now() - 1000 * 60 * 60;
    const expiredTs = Date.now() - (95 * 24 * 60 * 60 * 1000);

    // 4a. Local sin updatedAt (0) NO debe pisar remoto válido (con updatedAt o con más campos)
    const localState = {
      deletedIds: { del_keep: freshTs - 5000, del_old: expiredTs },
      notes: [
        { id: 'n_missing_ts', title: 'Borrador vacío' },
        { id: 'n_deleted', title: 'Debe eliminarse' },
        { id: 'n_tie_a', title: 'Solo título' }
      ],
      events: [{ id: 'ev_1', title: 'Misa vieja', date: '2099-12-25', updatedAt: '2026-01-01T10:00:00.000Z' }],
      settings: { pastorName: 'Local', cloud: { provider: 'gemini', apiKey: 'LOCAL_SECRET_KEY' } }
    };
    const remoteState = {
      deletedIds: { del_keep: freshTs, n_deleted: freshTs },
      notes: [
        { id: 'n_missing_ts', title: 'Nota válida nube', body: 'Contenido completo', updatedAt: '2026-06-01T12:00:00.000Z' },
        { id: 'n_tie_a', title: 'Con cuerpo válido', body: 'Detalle pastoral' }
      ],
      events: [{ id: 'ev_1', title: 'Misa actualizada', date: '2026-10-10', updatedAt: '2026-06-15T09:00:00.000Z' }],
      settings: { schoolName: 'Colegio Nube', cloud: { provider: 'gemini', model: 'gemini-2.5-flash' } }
    };

    const merged = svc.mergeStates(localState, remoteState);
    const nMissing = merged.notes.find((n) => n.id === 'n_missing_ts');
    assert.strictEqual(nMissing.title, 'Nota válida nube', 'Falta de updatedAt local no debe pisar dato con updatedAt');
    assert.strictEqual(nMissing.updatedAt, '2026-06-01T12:00:00.000Z');

    const nTie = merged.notes.find((n) => n.id === 'n_tie_a');
    assert.strictEqual(nTie.body, 'Detalle pastoral', '0 vs 0 sin updatedAt no debe pisar elemento con más campos válidos');
    assert(typeof nTie.updatedAt === 'string' && !isNaN(Date.parse(nTie.updatedAt)), 'Debe sellar updatedAt en formato ISO');

    const ev1 = merged.events.find((e) => e.id === 'ev_1');
    assert.strictEqual(ev1.title, 'Misa actualizada', 'event.date futuro no debe vencer a updatedAt más reciente');

    assert(!merged.notes.some((n) => n.id === 'n_deleted'), 'Tombstone vigente debe eliminar n_deleted');
    assert.strictEqual(merged.deletedIds.del_keep, freshTs, 'Tombstone debe conservar timestamp máximo');
    assert(!merged.deletedIds.del_old, 'Tombstone expirado (>90 días) debe podarse');
    assert.strictEqual(merged.settings.cloud.apiKey, 'LOCAL_SECRET_KEY', 'Debe preservar apiKey local');
    assert(!('updatedAt' in merged.settings), 'No debe inyectar updatedAt dentro de settings (regla Firestore)');

    // 4b. Determinismo conmutativo cuando hay empate total sin timestamps
    const a = { deletedIds: {}, notes: [{ id: 'eq1', title: 'Alpha' }], settings: {} };
    const b = { deletedIds: {}, notes: [{ id: 'eq1', title: 'Beta' }], settings: {} };
    const ab = svc.mergeStates(a, b);
    const ba = svc.mergeStates(b, a);
    assert.strictEqual(ab.notes[0].title, ba.notes[0].title, 'Resolución de empates debe ser determinística e independiente del orden');
  }

  // 5. Aislamiento personal vs ws_<id> (ERR-LOG-16) e ignorar ecos hasPendingWrites solapados
  {
    const { svc } = loadFirebaseInSandbox();
    let remoteNotifications = 0;
    svc.onDataUpdate(() => { remoteNotifications++; });

    svc.currentUser = { uid: 'u_iso', email: 'iso@colegio.cl' };
    const listeners = {};
    svc.db = {
      collection: (rootCol) => ({
        doc: (docId) => ({
          onSnapshot: () => () => {},
          collection: () => ({
            doc: (leaf) => ({ _path: `${rootCol}/${docId}/${leaf}` }),
            onSnapshot: (_opts, cb) => {
              listeners[`${rootCol}/${docId}`] = cb;
              return () => {};
            }
          })
        })
      }),
      batch: () => {
        const ops = [];
        return {
          set: (ref, data) => ops.push({ ref, data }),
          commit: async () => {}
        };
      }
    };

    svc._startRealtimeSync();
    const personalSnap = listeners['users/u_iso'];
    assert(typeof personalSnap === 'function');

    // Eco con hasPendingWrites: true o doc.metadata.hasPendingWrites: true debe ignorarse
    personalSnap({
      empty: false,
      metadata: { hasPendingWrites: false, fromCache: false },
      docs: [
        { id: 'notes', metadata: { hasPendingWrites: true }, data: () => ({ items: [{ id: 'p1', title: 'Eco pendiente' }] }) }
      ],
      docChanges: () => [{ doc: { data: () => ({ items: [{ id: 'p1' }] }) } }]
    });
    assert.strictEqual(remoteNotifications, 0, 'Debe ignorar snapshot con doc hasPendingWrites: true');

    // Eco propio sin docChanges (metadata-only) también debe ignorarse
    personalSnap({
      empty: false,
      metadata: { hasPendingWrites: false, fromCache: false },
      docs: [
        { id: 'notes', metadata: { hasPendingWrites: false }, data: () => ({ items: [], writerClientId: svc.clientId }) }
      ],
      docChanges: () => []
    });
    assert.strictEqual(remoteNotifications, 0, 'Debe ignorar eco propio metadata-only sin docChanges');

    // Programar push debounced en personal y cambiar a workspace antes de que dispare: debe cancelarse
    const pendingPersonalPush = svc.pushState({ notes: [{ id: 'priv_1', title: 'Personal' }], settings: {} }, false);
    svc.setActiveWorkspace({ id: 'colegio_alpha', name: 'Colegio Alpha', role: 'coordinador' });
    const pushCancelled = await pendingPersonalPush;
    assert.strictEqual(pushCancelled, false, 'Push debounced pendiente de personal debe cancelarse al cambiar a workspace');

    // Callback rezagado del listener anterior (personal) debe ignorarse tras cambiar a ws_colegio_alpha
    personalSnap({
      empty: false,
      metadata: { hasPendingWrites: false, fromCache: false },
      docs: [{ id: 'notes', metadata: { hasPendingWrites: false }, data: () => ({ items: [{ id: 'leak', title: 'Fuga' }], writerClientId: 'other_client' }) }],
      docChanges: () => [{ doc: { data: () => ({ writerClientId: 'other_client' }) } }]
    });
    assert.strictEqual(remoteNotifications, 0, 'Listener antiguo de personal no debe emitir tras cambiar a workspace');

    // mergeStates entre ámbitos distintos no debe contaminar ws_<id> con notas personales ni viceversa
    const personalLocal = {
      _syncScope: 'personal',
      deletedIds: { x1: Date.now() },
      notes: [{ id: 'priv_note', title: 'Nota Privada' }],
      settings: { pastorName: 'Yo', cloud: { provider: 'gemini', apiKey: 'MY_KEY' } }
    };
    const wsRemote = {
      _syncScope: 'ws_colegio_alpha',
      deletedIds: {},
      notes: [{ id: 'ws_note', title: 'Nota del Colegio' }],
      settings: { schoolName: 'Colegio Alpha', cloud: { provider: 'gemini', model: 'gemini-2.5-flash' } }
    };
    const isolatedWs = svc.mergeStates(personalLocal, wsRemote);
    assert.strictEqual(isolatedWs._syncScope, 'ws_colegio_alpha');
    assert.deepStrictEqual(isolatedWs.notes.map((n) => n.id), ['ws_note'], 'No debe mezclar notas personales dentro del workspace');
    assert.strictEqual(isolatedWs.settings.cloud.apiKey, 'MY_KEY', 'Debe preservar apiKey local al cambiar de ámbito');

    // Al volver a personal, las notas del workspace no deben contaminar personal
    svc.leaveWorkspace();
    const backPersonal = svc.mergeStates(isolatedWs, {
      _syncScope: 'personal',
      deletedIds: {},
      notes: [{ id: 'priv_note', title: 'Nota Privada' }],
      settings: { pastorName: 'Yo', cloud: { provider: 'gemini' } }
    });
    assert.strictEqual(backPersonal._syncScope, 'personal');
    assert.deepStrictEqual(backPersonal.notes.map((n) => n.id), ['priv_note'], 'Al volver a personal no deben quedar notas del workspace');
  }

  // 6. Auth: nunca redirect en popup-closed-by-user / cancelled-popup-request y sin listeners duplicados (ERR-LOG-17)
  {
    const { sandbox, svc } = loadFirebaseInSandbox({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15'
    });

    let authStateListenerCount = 0;
    let authUnsubCalls = 0;
    let redirectCalls = 0;
    let popupErrorCode = 'auth/popup-closed-by-user';

    const mockAuthInstance = {
      onAuthStateChanged(_cb) {
        authStateListenerCount++;
        return () => { authUnsubCalls++; };
      },
      async getRedirectResult() { return null; },
      async signInWithPopup() {
        const err = new Error('Popup cerrado');
        err.code = popupErrorCode;
        throw err;
      },
      async signInWithRedirect() {
        redirectCalls++;
      },
      async signOut() {}
    };

    class MockGoogleAuthProvider {
      addScope() {}
      setCustomParameters() {}
    }

    sandbox.firebase = {
      apps: [{ name: '[DEFAULT]' }],
      app: () => ({ name: '[DEFAULT]' }),
      auth: Object.assign(() => mockAuthInstance, { GoogleAuthProvider: MockGoogleAuthProvider }),
      firestore: () => ({
        enablePersistence: async () => {},
        collection: () => ({ doc: () => ({ onSnapshot: () => () => {}, collection: () => ({ onSnapshot: () => () => {} }) }) })
      })
    };

    // Llamar initialize() varias veces con la misma instancia de auth: solo 1 listener
    await svc.initialize();
    await svc.initialize();
    await svc.saveConfig({ apiKey: 'testKey', projectId: 'test-proj' });
    assert.strictEqual(authStateListenerCount, 1, 'No debe registrar listeners duplicados en onAuthStateChanged');
    assert.strictEqual(authUnsubCalls, 0);

    // popup-closed-by-user en iOS UA: NO debe disparar signInWithRedirect
    popupErrorCode = 'auth/popup-closed-by-user';
    await assert.rejects(() => svc.signInWithGoogle(), (e) => e.code === 'auth/popup-closed-by-user');
    assert.strictEqual(redirectCalls, 0, 'Nunca debe llamar signInWithRedirect ante auth/popup-closed-by-user');

    // cancelled-popup-request en iOS UA: NO debe disparar signInWithRedirect
    popupErrorCode = 'auth/cancelled-popup-request';
    await assert.rejects(() => svc.signInWithGoogle(), (e) => e.code === 'auth/cancelled-popup-request');
    assert.strictEqual(redirectCalls, 0, 'Nunca debe llamar signInWithRedirect ante auth/cancelled-popup-request');

    // popup-blocked SÍ debe usar signInWithRedirect
    popupErrorCode = 'auth/popup-blocked';
    await svc.signInWithGoogle();
    assert.strictEqual(redirectCalls, 1, 'Debe usar signInWithRedirect ante auth/popup-blocked');
  }

  // 7. Contratos PWA Adapter: backups.import no destructivo + parseLyrics + openExternal + notify + cache 24h (ERR-LOG-10)
  {
    const backupPayload = JSON.stringify({
      notes: [
        { id: 'note-local-conflict', title: 'Nota Importada Vieja', body: 'Vieja', updatedAt: '2026-01-01T00:00:00.000Z' },
        { id: 'note-new-import', title: 'Nueva del Respaldo', body: 'Importada con éxito', updatedAt: '2026-08-01T00:00:00.000Z' }
      ],
      events: [
        { id: 'ev-imported-1', title: 'Retiro Importado', date: '2026-11-20', category: 'Retiro' }
      ],
      settings: {
        theme: 'dark',
        cloud: { provider: 'gemini', apiKey: '' }
      }
    });

    const { pwa } = loadPwaAdapterInSandbox({
      filePickerPayload: backupPayload,
      notificationPermission: 'granted',
      withNotification: true
    });

    const initial = await pwa.getData();
    initial.settings.cloud.apiKey = 'SECRET_KEEP_ON_IMPORT';
    initial.notes = [
      { id: 'note-local-only', title: 'Solo Local', body: 'Debe conservarse', updatedAt: '2026-05-01T00:00:00.000Z' },
      { id: 'note-local-conflict', title: 'Nota Local Más Reciente', body: 'Debe ganar', updatedAt: '2026-07-01T00:00:00.000Z' }
    ];
    await pwa.saveData(initial, false);

    const importRes = await pwa.backups.import();
    assert.strictEqual(importRes.success, true);
    const merged = await pwa.getData();
    assert(merged.notes.some((n) => n.id === 'note-local-only'), 'backups.import debe conservar notas locales existentes');
    assert(merged.notes.some((n) => n.id === 'note-new-import'), 'backups.import debe agregar notas nuevas del respaldo');
    assert.strictEqual(
      merged.notes.find((n) => n.id === 'note-local-conflict').title,
      'Nota Local Más Reciente',
      'backups.import no debe pisar un registro local más reciente con uno más antiguo'
    );
    assert(merged.events.some((e) => e.id === 'ev-imported-1'), 'backups.import debe agregar eventos importados');
    assert.strictEqual(merged.settings.cloud.apiKey, 'SECRET_KEEP_ON_IMPORT', 'backups.import debe preservar apiKey local');
    assert.strictEqual(merged.settings.theme, 'dark', 'backups.import debe aplicar configuración importada');

    // Cancelación e inválido de backups.import deben devolver contratos consistentes
    const cancelCtx = loadPwaAdapterInSandbox({ filePickerPayload: 'CANCEL_EVENT' });
    const cancelRes = await cancelCtx.pwa.backups.import();
    assert.deepStrictEqual(JSON.parse(JSON.stringify(cancelRes)), { success: false, canceled: true });

    const badJsonCtx = loadPwaAdapterInSandbox({ filePickerPayload: '{not-valid-json' });
    const badJsonRes = await badJsonCtx.pwa.backups.import();
    assert.strictEqual(badJsonRes.success, false);
    assert(typeof badJsonRes.error === 'string' && badJsonRes.error.includes('inválido'));

    // parseLyrics alineado con main.js ({ text, semitones, notation } -> { success, sections, chordsUsed, stripped })
    const lyricsRes = await pwa.songs.parseLyrics({
      text: '[CORO]\n[C]Alabaré al [G]Señor',
      semitones: 2,
      notation: 'anglo'
    });
    assert.strictEqual(lyricsRes.success, true);
    assert(Array.isArray(lyricsRes.sections) && lyricsRes.sections.length === 1);
    assert(Array.isArray(lyricsRes.chordsUsed) && lyricsRes.chordsUsed.includes('D') && lyricsRes.chordsUsed.includes('A'));
    assert(lyricsRes.stripped.includes('Alabaré al Señor') && !lyricsRes.stripped.includes('[D]'));

    // openExternal: solo http(s) y retorno booleano consistente sin alterar location.href
    const { pwa: pwaExt, sandbox: extSandbox } = loadPwaAdapterInSandbox();
    assert.strictEqual(await pwaExt.openExternal('https://pastoral.app/ayuda'), true);
    assert.strictEqual(await pwaExt.openExternal('javascript:alert(1)'), false);
    assert.strictEqual(await pwaExt.openExternal(''), false);
    assert.strictEqual(extSandbox.location.href, 'https://app.pastoral.local/');

    // notify: retorno booleano consistente y seguro ante payload nulo
    assert.strictEqual(await pwa.notify({ title: 'Misa', body: 'Hoy 09:00' }), true);
    assert.strictEqual(await pwa.notify(null), true);
    const noPermCtx = loadPwaAdapterInSandbox({ notificationPermission: 'denied', withNotification: true });
    assert.strictEqual(await noPermCtx.pwa.notify({ title: 'Test' }), false);

    // saints y readings: caché de 24h persistida y soporte de targetDate
    const s1 = await pwa.saints.getSaintOfTheDay({ targetDate: '2026-08-08T12:00:00Z' });
    assert.strictEqual(s1.success, true);
    assert.strictEqual(s1.cached, false);
    assert(s1.saint.name.includes('Santo Domingo'));
    const s2 = await pwa.saints.getSaintOfTheDay({ targetDate: '2026-08-08T12:00:00Z' });
    assert.strictEqual(s2.success, true);
    assert.strictEqual(s2.cached, true, 'Segunda consulta el mismo día sin force debe usar caché');

    const r1 = await pwa.readings.getDailyReadings({ targetDate: '2026-08-08T12:00:00Z' });
    assert.strictEqual(r1.success, true);
    assert.strictEqual(r1.cached, false);
    const r2 = await pwa.readings.getDailyReadings({ targetDate: '2026-08-08T12:00:00Z' });
    assert.strictEqual(r2.success, true);
    assert.strictEqual(r2.cached, true, 'Segunda consulta de lecturas el mismo día debe usar caché');
  }

  console.log('prod-sync.test.js: todas las aserciones pasaron.');
}

runTests().catch((err) => {
  console.error('FALLO en prod-sync.test.js:', err);
  process.exit(1);
});
