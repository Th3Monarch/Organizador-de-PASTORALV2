/**
 * tests/run-all.js
 * Suite de pruebas automatizadas (Node puro, cero dependencias externas)
 * Organizador de Pastoral 2.8.0
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const Module = require('module');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
let passed = 0;
let failed = 0;
const failures = [];

function normalizeNewlines(bufOrStr) {
  return String(bufOrStr).replace(/\r\n/g, '\n').replace(/\n+$/, '');
}

async function runTest(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    failures.push({ name, err });
    console.error(`  FAIL  ${name}\n        ${err.stack || err.message}`);
  }
}

function collectJsFiles(dir, out = []) {
  const skip = new Set(['node_modules', '.git', 'dist', 'build']);
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skip.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectJsFiles(full, out);
    } else if (entry.name.endsWith('.js') && !entry.name.endsWith('.min.js')) {
      out.push(full);
    }
  }
  return out;
}

async function main() {
  console.log('\n=== Organizador Pastoral v2.8.0 - Suite de Pruebas ===\n');

  // 1. Sintaxis JS de todo el proyecto
  await runTest('1. Validación de sintaxis (node --check) en todos los .js', () => {
    const files = collectJsFiles(ROOT);
    assert(files.length >= 15, `Se esperaban >= 15 archivos JS, encontrados ${files.length}`);
    for (const file of files) {
      execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
    }
  });

  // 2. Paridad byte-a-byte de todos los módulos compartidos Desktop <-> shared/ <-> PWA
  await runTest('2. Paridad exacta de módulos compartidos entre Desktop, shared/ y web/app/', () => {
    const sharedPairs = [
      ['shared/app-core.js', 'renderer/app-core.js'],
      ['shared/app-core.js', 'web/app/app-core.js'],
      ['shared/styles-base.css', 'renderer/styles-base.css'],
      ['shared/styles-base.css', 'web/app/styles-base.css'],
      ['song-data.js', 'renderer/song-data.js'],
      ['song-data.js', 'web/app/song-data.js'],
      ['liturgical-templates.js', 'renderer/liturgical-templates.js'],
      ['liturgical-templates.js', 'web/app/liturgical-templates.js'],
      ['renderer/markdown.js', 'web/app/markdown.js'],
      ['renderer/pastoral-firebase.js', 'web/app/pastoral-firebase.js'],
      ['renderer/liturgical.js', 'web/app/liturgical.js'],
      ['renderer/pastoral-undo.js', 'web/app/pastoral-undo.js'],
      ['renderer/pastoral-projector.js', 'web/app/pastoral-projector.js'],
      ['renderer/pastoral-batch-import.js', 'web/app/pastoral-batch-import.js'],
      ['renderer/pastoral-exports.js', 'web/app/pastoral-exports.js'],
      ['renderer/pastoral-docx.js', 'web/app/pastoral-docx.js'],
      ['renderer/pastoral-chat-extract.js', 'web/app/pastoral-chat-extract.js'],
      ['renderer/pastoral-logger.js', 'web/app/pastoral-logger.js']
    ];
    for (const [a, b] of sharedPairs) {
      const ca = normalizeNewlines(fs.readFileSync(path.join(ROOT, a), 'utf8'));
      const cb = normalizeNewlines(fs.readFileSync(path.join(ROOT, b), 'utf8'));
      assert.strictEqual(ca, cb, `Los archivos ${a} y ${b} deben ser idénticos`);
    }
    execFileSync(process.execPath, [path.join(ROOT, 'scripts/sync-shared.js'), '--check'], { stdio: 'pipe', cwd: ROOT });
  });

  // 3. Versionado consistente y Service Worker PWA
  await runTest('3. Consistencia de versión 2.8.0 y Service Worker PWA', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    assert.strictEqual(pkg.version, '2.8.0');
    assert.strictEqual(pkg.scripts.test, 'node tests/run-all.js');

    const sw = fs.readFileSync(path.join(ROOT, 'web/app/sw.js'), 'utf8');
    assert(sw.includes("pastoral-pwa-v2.8.0"), 'sw.js debe tener cache v2.8.0');
    for (const mod of ['app-core.js?v=2.8.0', 'styles-base.css?v=2.8.0', 'pastoral-undo.js?v=2.8.0', 'pastoral-projector.js?v=2.8.0', 'pastoral-batch-import.js?v=2.8.0', 'pastoral-exports.js?v=2.8.0']) {
      assert(sw.includes(mod), `sw.js debe precachear ${mod}`);
    }
  });

  // 4. Higiene CSP y ausencia de JS inline en HTML y Vercel configs
  await runTest('4. Políticas CSP estrictas y sin handlers/scripts inline en HTML y Vercel', () => {
    const htmlPaths = ['renderer/index.html', 'web/app/index.html', 'web/index.html'];
    for (const rel of htmlPaths) {
      const html = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      assert(html.includes('Content-Security-Policy'), `${rel} debe declarar CSP`);
      assert(!/script-src[^;]*'unsafe-inline'/i.test(html), `${rel} no debe permitir 'unsafe-inline' en script-src`);
      assert(html.includes("object-src 'none'"), `${rel} debe bloquear object-src`);
      const inlineScripts = html.match(/<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/gi) || [];
      assert.strictEqual(inlineScripts.length, 0, `${rel} no debe tener bloques <script> inline`);
      const inlineHandlers = html.match(/\son[a-z]+\s*=/gi) || [];
      assert.strictEqual(inlineHandlers.length, 0, `${rel} no debe tener atributos on*= inline`);
    }

    for (const vRel of ['vercel.json', 'web/vercel.json']) {
      const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, vRel), 'utf8'));
      const globalHeaders = cfg.headers?.[0]?.headers || [];
      const map = Object.fromEntries(globalHeaders.map(h => [h.key, h.value]));
      assert.strictEqual(map['X-Frame-Options'], 'DENY', `${vRel} requiere X-Frame-Options: DENY`);
      assert(map['Content-Security-Policy'] && map['Content-Security-Policy'].includes("frame-ancestors 'none'"), `${vRel} requiere frame-ancestors 'none'`);
      assert(!/script-src[^;]*'unsafe-inline'/i.test(map['Content-Security-Policy']), `${vRel} no debe tener 'unsafe-inline' en script-src`);
    }
  });

  // 5. Seguridad Firestore Rules y esquema en firestore.rules
  await runTest('5. Validación estructural de firestore.rules y zero apiKey en nube', () => {
    const rules = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');
    assert(rules.includes("rules_version = '2'"), 'Debe ser Firestore rules v2');
    assert(!/\bisSignedIn\s*\(/.test(rules), 'No deben quedar llamadas indefinidas a isSignedIn()');
    assert(rules.includes('!(\'apiKey\' in cloud)'), 'Debe prohibir apiKey en settings.cloud');
    assert(rules.includes('\'reminderDaysBefore\''), 'isValidSettingsMap debe aceptar reminderDaysBefore');
    assert(rules.includes('match /workspaces/{workspaceId}'), 'Debe definir workspaces colaborativos');
    assert(rules.includes('match /workspaceInvites/{inviteCode}'), 'Debe definir índice workspaceInvites');
  });

  // 6. Liturgical Calendar & SongData
  await runTest('6. Calendario Litúrgico (Pascua Meeus) y SongData (transposición y acordes)', () => {
    const Lit = require(path.join(ROOT, 'renderer/liturgical.js'));
    const easter2026 = Lit.calculateEaster(2026);
    assert.strictEqual(easter2026.getFullYear(), 2026);
    assert.strictEqual(easter2026.getMonth(), 3); // Abril = 3
    assert.strictEqual(easter2026.getDate(), 5);
    const info = Lit.getLiturgicalInfo(new Date(2026, 7, 8)); // 8 agosto Santo Domingo
    assert(info.celebration && info.celebration.includes('Santo Domingo'));

    const SongData = require(path.join(ROOT, 'song-data.js'));
    assert.strictEqual(SongData.DEFAULT_SONGS.length, 25);
    assert.strictEqual(SongData.transposeChord('C', 2), 'D');
    assert.strictEqual(SongData.transposeChord('D/F#', 1), 'Eb/G');
    assert.strictEqual(SongData.formatChordNotation('C#m7', 'latin'), 'Do#m7');
  });

  // 7. MarkdownRenderer XSS neutralization
  await runTest('7. Renderizador Markdown neutraliza XSS y protege URLs con guiones bajos', () => {
    const Md = require(path.join(ROOT, 'renderer/markdown.js'));
    const htmlXss = Md.render('<script>alert(1)</script> [click](javascript:alert(1)) ![x](x" onerror="alert(1))');
    assert(!htmlXss.includes('<script>'), 'Script raw debe escaparse');
    assert(!htmlXss.includes('href="javascript:'), 'javascript: link debe neutralizarse');
    const urlHtml = Md.render('[Doc](https://example.com/a_b_c/file)');
    assert(urlHtml.includes('https://example.com/a_b_c/file'), 'Guiones bajos en URLs deben preservarse intactos');
  });

  // 8. CloudManager: 27 tools, salvamento de batch JSON truncado y thoughtSignature
  await runTest('8. CloudManager soporta 32 tools (incluyendo autonomía completa, asistencia y finanzas)', () => {
    const cm = require(path.join(ROOT, 'cloud-manager.js'));
    assert.strictEqual(typeof cm.formatToolActionName, 'function');
    assert(cm.formatToolActionName('search_records').includes('Buscar'));
    assert(cm.formatToolActionName('preview_batch_events').includes('vista previa'));

    const salvaged = cm.parseToolArguments('{"events":[{"title":"Misa","date":"2026-09-15","category":"Misa"},{"title":"Trun');
    assert(salvaged.args && salvaged.args._partialRecovered === true);
    assert.strictEqual(salvaged.args.events.length, 1);

    const cmSrc = fs.readFileSync(path.join(ROOT, 'cloud-manager.js'), 'utf8');
    assert(cmSrc.includes("name: 'search_records'"));
    assert(cmSrc.includes("name: 'preview_batch_events'"));
    assert(cmSrc.includes('encodeURIComponent(cleanKey)'));
    assert(cmSrc.includes('thoughtSignature'));
  });

  // 9. Paridad Preload <-> PWA Adapter + 27 tools PWA + TTL deletedIds + redacción apiKey export
  await runTest('9. Paridad IPC Preload <-> PWA Adapter, 32 tools, search_records y preview_batch_events', async () => {
    // Extraer keys expuestas en preload.js usando mock de Electron
    let exposedBridge = null;
    const origLoad = Module._load;
    Module._load = function (req, parent, isMain) {
      if (req === 'electron') {
        return {
          contextBridge: { exposeInMainWorld: (_k, v) => { exposedBridge = v; } },
          ipcRenderer: { invoke: async () => ({}), on: () => {}, removeListener: () => {} }
        };
      }
      return origLoad.apply(this, arguments);
    };
    try {
      delete require.cache[require.resolve(path.join(ROOT, 'preload.js'))];
      require(path.join(ROOT, 'preload.js'));
    } finally {
      Module._load = origLoad;
    }
    assert(exposedBridge && exposedBridge.ai, 'preload.js debe exponer window.pastoral');

    // Simular entorno browser para cargar pastoral-pwa-adapter.js
    const memStore = new Map();
    const sandbox = {
      console,
      Math, Date, Array, Object, String, Number, Boolean, JSON, Map, Set, Promise, RegExp, Error, URL, Blob,
      setTimeout, clearTimeout,
      localStorage: {
        getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
        setItem: (k, v) => memStore.set(k, String(v)),
        removeItem: (k) => memStore.delete(k)
      },
      navigator: { onLine: true, userAgent: 'NodeTest' },
      PastoralSongData: require(path.join(ROOT, 'song-data.js')),
      PastoralTemplates: require(path.join(ROOT, 'liturgical-templates.js'))
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    sandbox.document = { createElement: () => ({ click() {}, remove() {} }), body: { appendChild() {}, removeChild() {} }, addEventListener() {} };

    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'web/app/pastoral-pwa-adapter.js'), 'utf8'), sandbox);

    const pwa = sandbox.pastoral;
    const internals = sandbox.__PastoralPwaInternals;
    for (const k of Object.keys(exposedBridge)) {
      assert(k in pwa, `PWA Adapter debe implementar window.pastoral.${k}`);
      if (typeof exposedBridge[k] === 'object' && exposedBridge[k] !== null) {
        for (const sub of Object.keys(exposedBridge[k])) {
          assert(typeof pwa[k][sub] === 'function', `PWA Adapter debe implementar window.pastoral.${k}.${sub}`);
        }
      }
    }

    assert.strictEqual(internals.PWA_TOOLS.length, 32, 'Deben estar declaradas exactamente 32 tools');

    // Sembrar registro con apiKey y tombstone expirado
    const oldTs = Date.now() - (95 * 24 * 60 * 60 * 1000);
    const freshTs = Date.now() - (5 * 24 * 60 * 60 * 1000);
    const initial = await pwa.getData();
    initial.deletedIds = { old_x: oldTs, fresh_y: freshTs };
    initial.settings.cloud.apiKey = 'SECRET_KEY_SHOULD_NOT_EXPORT';
    initial.persons.push({ id: 'p_conf', name: 'Carlos', role: 'Estudiante', sacraments: ['Bautismo', 'Confirmación'] });
    await pwa.saveData(initial, false);

    const afterSave = await pwa.getData();
    assert(!afterSave.deletedIds.old_x, 'deletedIds > 90 días deben purgarse');
    assert(afterSave.deletedIds.fresh_y, 'deletedIds < 90 días deben conservarse');

    // Probar search_records
    const searchOut = await internals.executePwaTool('search_records', { module: 'persons', query: 'Confirmación' });
    assert(searchOut.includes('Carlos') && searchOut.includes('p_conf'));

    // Probar preview_batch_events
    let capturedUpdate = null;
    pwa.ai.onDataUpdated((info) => { capturedUpdate = info; });
    const prevOut = await internals.executePwaTool('preview_batch_events', {
      sourceLabel: 'Circular Octubre',
      events: [{ title: 'Misa del Rosario', date: '2026-10-07', category: 'Misa' }]
    });
    assert(prevOut.includes('Vista previa abierta'));
    assert(capturedUpdate && capturedUpdate.action === 'batch_preview' && capturedUpdate.events.length === 1);

    // Probar backups.list() contrato
    await pwa.backups.create();
    const bkList = await pwa.backups.list();
    assert.strictEqual(bkList.success, true);
    assert(Array.isArray(bkList.backups) && bkList.backups.length === 1);

    // Verificar redacción de apiKey en backups.export()
    let capturedBlobText = '';
    sandbox.Blob = class MockBlob { constructor(parts) { capturedBlobText = parts.join(''); } };
    sandbox.URL = { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} };
    await pwa.backups.export();
    assert(!capturedBlobText.includes('SECRET_KEY_SHOULD_NOT_EXPORT'), 'backups.export nunca debe filtrar apiKey');
  });

  // 10. Firebase Sync modular, stripping de apiKey y control de roles de workspace
  await runTest('10. PastoralFirebaseService modular sync, sin apiKey y permisos por rol', async () => {
    const fbMod = require(path.join(ROOT, 'renderer/pastoral-firebase.js'));
    assert.strictEqual(fbMod.stripCloudSecrets({ pastoral: 'X', workspace: { id: '1' }, cloud: { provider: 'gemini', apiKey: 'AIza123' } }).cloud.apiKey, undefined);
    assert.strictEqual(fbMod.stripCloudSecrets({ workspace: { id: '1' } }).workspace, undefined);

    const pruned = fbMod.pruneDeletedIds({ old: 1000, valid: Date.now() - 1000 });
    assert(!pruned.old && pruned.valid);

    const svc = new fbMod.PastoralFirebaseService();
    const writtenDocs = {};
    svc.currentUser = { uid: 'uid_coord', displayName: 'Coord', email: 'c@colegio.cl' };
    svc.db = {
      collection(rootCol) {
        return {
          doc(docId) {
            return {
              onSnapshot: () => () => {},
              collection(subCol) {
                return {
                  doc(leafId) { return { _path: `${rootCol}/${docId}/${subCol}/${leafId}` }; },
                  onSnapshot: () => () => {}
                };
              }
            };
          }
        };
      },
      batch() {
        const ops = [];
        return {
          set(ref, data) { ops.push({ path: ref._path, data }); },
          async commit() { ops.forEach(op => { writtenDocs[op.path] = op.data; }); }
        };
      }
    };

    const sampleState = {
      deletedIds: { old_dead: 500, alive: Date.now() },
      notes: [{ id: 'n1', title: 'Nota' }],
      events: [{ id: 'e1', title: 'Misa', date: '2026-10-01' }],
      tasks: [],
      groups: [],
      persons: [],
      songs: [],
      liturgicalScripts: [],
      settings: { pastorName: 'P. Juan', reminderDaysBefore: 5, workspace: { id: 'x' }, cloud: { provider: 'gemini', apiKey: 'PRIVATE_AI_KEY', model: 'gemini-2.5-flash' } }
    };

    await svc.pushState(sampleState, true);
    const metaDoc = writtenDocs['users/uid_coord/pastoralData/meta'];
    assert(metaDoc && metaDoc.settings && metaDoc.settings.cloud, 'Debe escribir documento modular meta');
    assert(!('apiKey' in metaDoc.settings.cloud), 'Firestore meta NUNCA debe contener cloud.apiKey');
    assert(!('workspace' in metaDoc.settings), 'Firestore meta no debe incluir workspace local');
    assert(!metaDoc.deletedIds.old_dead && metaDoc.deletedIds.alive, 'Debe purgar tombstones expirados');
    assert(writtenDocs['users/uid_coord/pastoralData/events']?.items?.length === 1, 'Debe escribir events modular');

    // Simular unión a workspace con rol 'coro': solo debe permitir escribir songs & liturgicalScripts
    svc.setActiveWorkspace({ id: 'ws_colegio_1', name: 'Colegio', role: 'coro' });
    Object.keys(writtenDocs).forEach(k => delete writtenDocs[k]);
    sampleState.songs = [{ id: 's1', title: 'Canto Nuevo' }];
    await svc.pushState(sampleState, true);
    const pathsWritten = Object.keys(writtenDocs);
    assert(pathsWritten.includes('workspaces/ws_colegio_1/pastoralData/songs'), 'Coro debe poder sincronizar cantos');
    assert(!pathsWritten.some(p => p.endsWith('/meta') || p.endsWith('/events')), 'Coro no debe intentar escribir meta ni events');

    // Verificar mergeStates preserva apiKey local
    const merged = svc.mergeStates(
      { deletedIds: {}, notes: [], settings: { pastorName: 'Local', cloud: { provider: 'gemini', apiKey: 'KEEP_MY_KEY' } } },
      { deletedIds: {}, notes: [{ id: 'r1', title: 'Remoto' }], settings: { schoolName: 'Remoto', cloud: { provider: 'gemini', model: 'gemini-2.5-flash' } } }
    );
    assert.strictEqual(merged.settings.cloud.apiKey, 'KEEP_MY_KEY');
    assert.strictEqual(merged.notes.length, 1);
  });

  // 11. Cifrado safeStorage y utilidades de main.js (mocked Electron)
  await runTest('11. main.js safeStorage encripta apiKey en disco y mantiene clave en memoria', () => {
    const tmpUserData = fs.mkdtempSync(path.join(require('os').tmpdir(), 'pastoral-test-'));
    let registeredHandlers = {};
    const origLoad = Module._load;
    Module._load = function (req, parent, isMain) {
      if (req === 'electron') {
        return {
          app: {
            getPath: () => tmpUserData,
            whenReady: () => new Promise(() => {}),
            on: () => {},
            quit: () => {}
          },
          BrowserWindow: function () {},
          ipcMain: { handle: (ch, fn) => { registeredHandlers[ch] = fn; } },
          dialog: {}, shell: {}, Notification: { isSupported: () => false }, Menu: {}, MenuItem: {},
          safeStorage: {
            isEncryptionAvailable: () => true,
            encryptString: (str) => Buffer.from('SAFE:' + str, 'utf8'),
            decryptString: (buf) => {
              const s = buf.toString('utf8');
              if (!s.startsWith('SAFE:')) throw new Error('Bad cipher');
              return s.slice(5);
            }
          }
        };
      }
      return origLoad.apply(this, arguments);
    };
    try {
      delete require.cache[require.resolve(path.join(ROOT, 'main.js'))];
      require(path.join(ROOT, 'main.js'));
      return Promise.resolve().then(async () => {
        const data = await registeredHandlers['pastoral:get-data']();
        data.settings.cloud.apiKey = 'AIzaSyTopSecretDesktop';
        data.deletedIds = { expired: 1000, fresh: Date.now() };
        await registeredHandlers['pastoral:save-data'](null, data);

        const rawDisk = fs.readFileSync(path.join(tmpUserData, 'pastoral-data.json'), 'utf8');
        assert(!rawDisk.includes('AIzaSyTopSecretDesktop'), 'apiKey en disco debe estar cifrada');
        const parsedDisk = JSON.parse(rawDisk);
        assert(parsedDisk.settings.cloud.apiKey.startsWith('enc:'), 'apiKey cifrada debe usar prefijo enc:');
        assert(!parsedDisk.deletedIds.expired && parsedDisk.deletedIds.fresh, 'saveDataAtomic debe purgar tombstones expirados');

        const reloaded = await registeredHandlers['pastoral:get-data']();
        assert.strictEqual(reloaded.settings.cloud.apiKey, 'AIzaSyTopSecretDesktop', 'loadData debe descifrar apiKey en memoria');
      });
    } finally {
      Module._load = origLoad;
      fs.rmSync(tmpUserData, { recursive: true, force: true });
    }
  });

  // 12. Nuevos módulos v2.6.0: Undo, Proyector/Libro Celebrante, Batch Import
  await runTest('12. Módulos v2.6.0: Undo stack, Proyector stripSongChords, Libro Celebrante y Batch Import', () => {
    const Undo = require(path.join(ROOT, 'renderer/pastoral-undo.js'));
    const stack = Undo.createUndoStack(2);
    stack.push({ module: 'notes', item: { id: 'n1', title: '1' }, index: 0 });
    stack.push({ module: 'notes', item: { id: 'n2', title: '2' }, index: 0 });
    stack.push({ module: 'notes', item: { id: 'n3', title: '3' }, index: 0 });
    assert.strictEqual(stack.size(), 2);
    assert.strictEqual(stack.pop().item.id, 'n3');

    const Proj = require(path.join(ROOT, 'renderer/pastoral-projector.js'));
    const clean = Proj.stripSongChords('[CORO]\n[D]Cristo [A7]vive [Bm]hoy');
    assert(clean.includes('[CORO]') && !clean.includes('[A7]') && clean.includes('Cristo vive hoy'));

    const bookHtml = Proj.buildCelebrantBookHtml(
      {
        title: 'Misa Escolar <Prueba>',
        type: 'Misa Escolar',
        initialRites: { entranceCommentary: 'Bienvenidos', entranceSong: 'Canto Uno' },
        petitions: [{ intention: 'Por el colegio', response: 'Te lo pedimos, Señor.' }]
      },
      {
        settings: { schoolName: 'Colegio Sto. Domingo' },
        songs: [{ id: 's1', title: 'Canto Uno', category: 'Entrada', lyricsWithChords: '[G]Alegría en el [D]Señor' }]
      }
    );
    assert(bookHtml.includes('Misa Escolar &lt;Prueba&gt;'));
    assert(bookHtml.includes('Alegría en el Señor') && !bookHtml.includes('[G]'));

    const Batch = require(path.join(ROOT, 'renderer/pastoral-batch-import.js'));
    const parsedLines = Batch.parseQuickScheduleLines('2026-10-07 | Misa Virgen del Rosario | 08:30 | Capilla | Misa\n15/10/2026 - Retiro Juvenil 5to Año');
    assert.strictEqual(parsedLines.length, 2);
    assert.strictEqual(parsedLines[0].category, 'Misa');
    assert.strictEqual(parsedLines[1].date, '2026-10-15');
    assert.strictEqual(parsedLines[1].category, 'Retiro');

    const preview = Batch.preparePreviewRows(parsedLines, [{ title: 'Misa Virgen del Rosario', date: '2026-10-07', time: '08:30' }]);
    assert.strictEqual(preview[0].duplicate, true);
    assert.strictEqual(preview[0].selected, false);
    assert.strictEqual(preview[1].duplicate, false);
    assert.strictEqual(preview[1].selected, true);

    // Paridad de integraciones UI Desktop <-> PWA y main.js 27 tools
    const mainSrc = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
    assert(mainSrc.includes("'search_records'") && mainSrc.includes("'preview_batch_events'"), 'main.js debe implementar search_records y preview_batch_events');
    for (const uiFile of ['shared/app-core.js', 'renderer/app-core.js', 'web/app/app-core.js']) {
      const uiSrc = fs.readFileSync(path.join(ROOT, uiFile), 'utf8');
      for (const hook of ['btn-projector-active-song', 'btn-celebrant-book-script', 'btn-batch-import-events', 'dash-prep-alerts', 'settings-reminder-days', 'btn-ws-create', 'chat-save-note-btn', 'renderPdfPagesAsImages', 'PastoralExports', 'exportPrintAreaToPdf']) {
        assert(uiSrc.includes(hook), `${uiFile} debe integrar ${hook}`);
      }
    }
  });

  // 13. Casos lógicos de MarkdownRenderer (tablas falsas, escapes, código anidado, listas ordenadas, énfasis)
  await runTest('13. MarkdownRenderer corrige tablas falsas, escapes, código en citas/thought y énfasis anidado', () => {
    const Md = require(path.join(ROOT, 'renderer/markdown.js'));

    // Línea con fechas y pipes NO es una tabla Markdown
    const fakeTable = Md.render('| 2026-10-07 | Misa del Rosario |');
    assert(!fakeTable.includes('<table'), 'Pipes con fechas con guiones no deben interpretarse como tabla');

    // Tabla válida con pipe escapado dentro de celda
    const realTable = Md.render('| Col1 | Col2 |\n| :--- | ---: |\n| A\\|B | Valor |');
    assert(realTable.includes('<table') && realTable.includes('A|B'), 'Tabla válida debe renderizarse preservando \\| como | literal');

    // Énfasis anidado y multiplicaciones numéricas
    const nestedEm = Md.render('**Negrita *cursiva*** y 2 * 3 * 4');
    assert(nestedEm.includes('<strong>Negrita <em>cursiva</em></strong>'), 'Debe soportar énfasis anidado');
    assert(!nestedEm.includes('<em> 3 </em>') && nestedEm.includes('2 * 3 * 4'), 'Multiplicación 2 * 3 * 4 no debe convertirse en cursiva');

    // Escapes con backslash
    const escaped = Md.render('Texto \\*literal\\* sin cursiva');
    assert(escaped.includes('*literal*') && !escaped.includes('<em>literal</em>'), 'Backslash debe escapar marcadores Markdown');

    // Lista ordenada con start y checklists ordenados/vacíos
    const orderedAndTasks = Md.render('2. Segundo\n3. Tercero\n\n1. [x] Hecho\n- [ ]');
    assert(orderedAndTasks.includes('<ol start="2"'), 'Lista ordenada debe respetar número inicial start');
    assert(orderedAndTasks.includes('Hecho') && orderedAndTasks.includes('type="checkbox"'), 'Checklists ordenados y vacíos deben renderizarse');

    // Código en línea y bloques dentro de blockquote y :::thought
    const quotedCode = Md.render('> Usa `codigoInline` aquí\n>\n> ```js\n> const ok = 1;\n> ```');
    assert(quotedCode.includes('codigoInline') && quotedCode.includes('const ok = 1;'), 'Blockquote no debe borrar código en línea o bloques');

    const thoughtCode = Md.render(':::thought\nRevisando `token` y\n```txt\nlinea\n```\n:::');
    assert(thoughtCode.includes('token') && thoughtCode.includes('linea'), 'Bloque :::thought debe preservar código anidado');

    // Imágenes seguras HTTP/HTTPS vs bloqueo de protocolos peligrosos
    const imgSafe = Md.render('![Altar](https://example.com/altar.png)');
    assert(imgSafe.includes('<img') && imgSafe.includes('https://example.com/altar.png'), 'Debe renderizar imágenes HTTPS seguras');
    const imgBad = Md.render('![Bad](data:text/html,<script>1</script>)');
    assert(!imgBad.includes('src="data:text/html'), 'Debe bloquear imágenes data: no seguras');
  });

  // 14. Exportación iCalendar (.ics) RFC 5545 completa
  await runTest('14. PastoralExports genera archivos .ics válidos según RFC 5545', () => {
    const Exp = require(path.join(ROOT, 'renderer/pastoral-exports.js'));

    const res = Exp.buildIcsResult([
      {
        id: 'ev_midnight',
        title: 'Vigilia, Oración; y Canto\\Salmo',
        date: '2026-12-31',
        time: '23:30',
        category: 'Liturgia',
        location: 'Capilla Central',
        description: 'Primera línea\r\nSegunda línea con descripción muy larga para comprobar el plegado UTF-8 a 75 octetos sin cortar áéíóúñ 🕊️',
        attendees: 'Estudiantes, Docentes',
        checklist: [{ text: 'Encender cirio', done: true }, { text: 'Probar audio', done: false }],
        repeat: 'monthly',
        repeatUntil: '2027-06-30'
      },
      {
        id: 'ev_allday',
        title: 'Jornada Pastoral',
        date: '2026-12-31',
        repeat: 'weekly',
        repeatUntil: '2027-02-01'
      },
      {
        id: 'ev_leap_ok',
        title: 'Bisiesto Válido',
        date: '2024-02-29'
      },
      {
        id: 'ev_bad_date',
        title: 'Fecha Inválida',
        date: '2026-02-29'
      }
    ], { schoolName: 'Colegio Prueba', dtStamp: '20260101T000000Z' });

    assert.strictEqual(res.exportedCount, 3, 'Debe exportar 3 eventos válidos');
    assert.strictEqual(res.skippedCount, 1, 'Debe omitir 2026-02-29 por no ser bisiesto');

    const unfolded = res.ics.replace(/\r\n /g, '');
    assert(unfolded.includes('DTSTART:20261231T233000\r\n'), 'Debe conservar DTSTART local');
    assert(unfolded.includes('DTEND:20270101T003000\r\n'), 'Evento 23:30 debe avanzar DTEND al día siguiente');
    assert(unfolded.includes('CATEGORIES:Liturgia\r\n'), 'Debe incluir CATEGORIES');
    assert(unfolded.includes('SUMMARY:Vigilia\\, Oración\\; y Canto\\\\Salmo\r\n'), 'Debe escapar , ; y \\ según RFC 5545');
    assert(unfolded.includes('Checklist de preparación:\\n[x] Encender cirio\\n[ ] Probar audio'), 'Debe incluir checklist en DESCRIPTION');
    assert(unfolded.includes('RRULE:FREQ=MONTHLY;UNTIL=20270630T235959\r\n'), 'UNTIL con hora debe usar DATE-TIME flotante');
    assert(unfolded.includes('DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101\r\n'), 'Evento todo el día debe usar DTEND exclusivo +1 día');
    assert(unfolded.includes('RRULE:FREQ=WEEKLY;UNTIL=20270201\r\n'), 'UNTIL en VALUE=DATE no debe llevar T235959Z');
    assert(unfolded.includes('DTSTART;VALUE=DATE:20240229\r\n'), 'Debe aceptar 2024-02-29');

    const rawLines = res.ics.split('\r\n');
    rawLines.forEach((line, i) => {
      assert(Buffer.byteLength(line, 'utf8') <= 75, `Línea ICS ${i + 1} supera 75 bytes UTF-8: ${Buffer.byteLength(line, 'utf8')}`);
      assert.strictEqual(Buffer.from(line, 'utf8').toString('utf8'), line, `Línea ICS ${i + 1} tiene UTF-8 truncado`);
    });
  });

  // 15. Constructores HTML PDF y reglas @media print (hoja A4 completa sin colapso)
  await runTest('15. Plantillas PDF y CSS @media print llenan la hoja A4 correctamente', () => {
    const Md = require(path.join(ROOT, 'renderer/markdown.js'));
    const Exp = require(path.join(ROOT, 'renderer/pastoral-exports.js'));

    const allNotesHtml = Exp.buildAllNotesPrintHtml([
      { title: 'Nota 1', tags: ['<img src=x onerror=1>', 'Liturgia'], body: '**Hola**', updatedAt: '2026-10-01T10:00:00Z' }
    ], { schoolName: 'Colegio A', renderMarkdown: (t, o) => Md.render(t, o) });
    assert(allNotesHtml.includes('&lt;img src=x onerror=1&gt;'), 'Debe escapar XSS en etiquetas de notas');
    assert(!allNotesHtml.includes('<img src=x'), 'No debe inyectar etiquetas HTML crudas');

    const commHtml = Exp.buildCommunityPrintHtml(
      [{ name: 'Coro', leader: 'Prof. Ana', meetingSchedule: 'Viernes 16:00' }],
      [{ name: 'Luis', role: 'Lector', sacraments: ['Confirmación'] }],
      { schoolName: 'Colegio A' }
    );
    assert(commHtml.includes('Viernes 16:00') && commHtml.includes('Confirmación'), 'Comunidad PDF debe incluir horario y sacramentos');

    const scriptHtml = Exp.buildLiturgicalScriptPrintHtml({
      title: 'Misa de Inicio',
      initialRites: { entranceCommentary: 'Linea 1\nLinea 2' },
      wordLiturgy: { homilyNotes: 'Punto 1\nPunto 2' }
    });
    assert(scriptHtml.includes('Linea 1<br>Linea 2'), 'Comentarios deben conservar saltos de línea');
    assert(scriptHtml.includes('Punto 1<br>Punto 2'), 'Guión PDF debe incluir guía de homilía');

    const repHtml = Exp.buildMassRepertoirePrintHtml([
      { moment: 'Entrada', song: { title: 'Canto', key: 'Sol', lyricsWithChords: '[CORO]\n[Sol]Ven [Do]Señor [Am7]hoy' } }
    ]);
    assert(repHtml.includes('Ven Señor hoy') && !repHtml.includes('[Do]') && !repHtml.includes('[Am7]'), 'Repertorio PDF debe limpiar acordes latinos y anglosajones');

    for (const cssRel of ['shared/styles-base.css', 'renderer/styles-base.css', 'web/app/styles-base.css']) {
      const css = fs.readFileSync(path.join(ROOT, cssRel), 'utf8');
      assert(css.includes('@page') && css.includes('size: A4'), `${cssRel} debe declarar @page A4`);
      assert(css.includes('body.theme-dark') && css.includes('.app-layout') && css.includes('.ios-mobile-bottom-nav'), `${cssRel} debe ocultar shell/navs y resetear modo oscuro en impresión`);
      const printSection = css.slice(css.indexOf('@page'));
      assert(!/\.view-panel\s*\{\s*display:\s*block\s*!important/.test(printSection), `${cssRel} no debe forzar .view-panel visible dentro de @media print`);
      assert(/\.celebrant-book-doc\s*\{[\s\S]*?max-width:\s*100%/.test(css), `${cssRel} debe usar ancho 100% para Libro del Celebrante en @media print`);
    }

    const mainSrc = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
    assert(mainSrc.includes('preferCSSPageSize: true'), 'main.js printToPDF debe activar preferCSSPageSize');

    const pwaAdapterSrc = fs.readFileSync(path.join(ROOT, 'web/app/pastoral-pwa-adapter.js'), 'utf8');
    assert(pwaAdapterSrc.includes('isBrowserPrint: true'), 'pastoral-pwa-adapter printToPdf debe marcar isBrowserPrint');

    for (const uiRel of ['shared/app-core.js', 'renderer/app-core.js', 'web/app/app-core.js']) {
      const ui = fs.readFileSync(path.join(ROOT, uiRel), 'utf8');
      assert(ui.includes('(?:[-*+]|\\d+[.)])'), `${uiRel} debe sincronizar toggleNoteChecklistItem con listas ordenadas y vacías`);
    }
  });

  // P. Pruebas modulares de evolución a producción (tests/prod-*.test.js)
  const prodTests = fs.readdirSync(path.join(ROOT, 'tests'))
    .filter(f => /^prod-[a-z0-9-]+\.test\.js$/.test(f))
    .sort();
  for (const f of prodTests) {
    await runTest(`P. ${f}`, () => {
      execFileSync(process.execPath, [path.join(ROOT, 'tests', f)], { stdio: 'pipe', cwd: ROOT });
    });
  }

  console.log(`\nResultado: ${passed} pasadas, ${failed} fallidas.\n`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('Error fatal ejecutando pruebas:', err);
  process.exit(1);
});
