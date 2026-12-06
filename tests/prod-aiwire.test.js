/**
 * tests/prod-aiwire.test.js
 * Pruebas unitarias y de integración para ERR-LOG-23 (cableado IA en Desktop main.js y PWA pastoral-pwa-adapter.js):
 * - findEntity tolerante a tildes, mayúsculas y espacios múltiples
 * - create_liturgical_script preservando wordLiturgy.homilyNotes, petitions y offerings
 * - edit_liturgical_script con fusión parcial segura preservando homilyNotes y subcampos
 * - get_daily_gospel_and_saint con fallback limpio ante fallos parciales o totales
 * - Paridad entre main.js (Electron mock) y executePwaTool (sandbox vm)
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const Module = require('module');
const os = require('os');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

function loadMainForAiTools({ userDataDir, readingManagerMock, saintManagerMock }) {
  const realCloudManager = require(path.join(ROOT, 'cloud-manager.js'));
  const registeredHandlers = {};
  const sentEvents = [];
  let pendingToolRun = null;

  const origLoad = Module._load;
  const appListeners = {};
  Module._load = function (req) {
    if (req === 'electron') {
      return {
        app: {
          getPath: () => userDataDir,
          whenReady: () => new Promise(() => {}),
          on: (ev, fn) => { appListeners[ev] = fn; },
          quit: () => {}
        },
        BrowserWindow: function () {
          this.isDestroyed = () => false;
          this.focus = () => {};
          this.loadURL = () => {};
          this.on = () => {};
          this.webContents = {
            setWindowOpenHandler: () => {},
            on: () => {},
            send: (channel, payload) => { sentEvents.push({ channel, payload }); }
          };
        },
        ipcMain: {
          handle: (ch, fn) => { registeredHandlers[ch] = fn; }
        },
        dialog: {},
        shell: { openExternal: async () => true, openPath: async () => '' },
        Notification: { isSupported: () => false },
        Menu: function () {},
        MenuItem: function () {},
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
    if (req === './cloud-manager') {
      return {
        findEntity: (...a) => realCloudManager.findEntity(...a),
        normalizeSearchText: (...a) => realCloudManager.normalizeSearchText(...a),
        buildLiturgicalScript: (...a) => realCloudManager.buildLiturgicalScript(...a),
        mergeLiturgicalScriptEdit: (...a) => realCloudManager.mergeLiturgicalScriptEdit(...a),
        formatDailyGospelAndSaint: (...a) => realCloudManager.formatDailyGospelAndSaint(...a),
        streamChat: async ({ onToolExecute }) => {
          const results = [];
          if (typeof pendingToolRun === 'function') {
            results.push(await pendingToolRun(onToolExecute));
          }
          return { role: 'assistant', content: 'OK', toolResults: results };
        }
      };
    }
    if (readingManagerMock && req === './reading-manager') return readingManagerMock;
    if (saintManagerMock && req === './saint-manager') return saintManagerMock;
    return origLoad.apply(this, arguments);
  };

  try {
    delete require.cache[require.resolve(path.join(ROOT, 'main.js'))];
    const mainMod = require(path.join(ROOT, 'main.js'));
    return {
      mainMod,
      handlers: registeredHandlers,
      appListeners,
      sentEvents,
      async runTools(appContext, fn) {
        pendingToolRun = fn;
        try {
          const res = await registeredHandlers['pastoral:ai-chat-start'](null, {
            provider: 'gemini',
            apiKey: 'AIzaTestMock',
            model: 'gemini-2.5-flash',
            messages: [{ role: 'user', content: 'Ejecutar herramientas' }],
            appContext
          });
          assert.strictEqual(res.success, true, `ai-chat-start falló: ${res.error || 'unknown'}`);
          return res;
        } finally {
          pendingToolRun = null;
        }
      }
    };
  } finally {
    Module._load = origLoad;
  }
}

function loadPwaAdapterSandbox() {
  const memStore = new Map();
  const sandbox = {
    console,
    Math,
    Date,
    Array,
    Object,
    String,
    Number,
    Boolean,
    JSON,
    Map,
    Set,
    Promise,
    RegExp,
    Error,
    URL,
    Blob: globalThis.Blob,
    AbortController,
    encodeURIComponent,
    setTimeout,
    clearTimeout,
    localStorage: {
      getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
      setItem: (k, v) => memStore.set(k, String(v)),
      removeItem: (k) => memStore.delete(k)
    },
    navigator: { onLine: true, userAgent: 'NodeAiWireTest' },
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
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'web/app/pastoral-pwa-adapter.js'), 'utf8'), sandbox);
  return {
    pwa: sandbox.pastoral,
    internals: sandbox.__PastoralPwaInternals
  };
}

async function testDesktopMainAiWiring() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pastoral-aiwire-'));
  let readingsBehavior = async () => ({
    readings: {
      liturgicTitle: 'Memoria de Santo Domingo',
      firstReading: { title: 'Sab 7, 7-14', text: 'Pedí y se me dio la prudencia.' },
      psalm: { title: 'Sal 37', text: 'El justo proclama la sabiduría.' },
      gospel: { title: 'Mt 5, 13-16', text: 'Ustedes son la sal de la tierra y la luz del mundo.' }
    }
  });
  let saintBehavior = async () => ({
    saint: {
      name: 'Santo Domingo de Guzmán',
      feastDate: '8 de agosto',
      shortBio: 'Fundador de la Orden de Predicadores.'
    }
  });

  let appListeners = {};
  try {
    const loaded = loadMainForAiTools({
      userDataDir: tmpDir,
      readingManagerMock: {
        getDailyReadings: (...a) => readingsBehavior(...a),
        generateMorningPrayer: async () => ({ title: 'Oración' })
      },
      saintManagerMock: {
        getSaintOfTheDay: (...a) => saintBehavior(...a)
      }
    });
    const { mainMod, handlers, sentEvents, runTools } = loaded;
    appListeners = loaded.appListeners;

    assert.strictEqual(typeof mainMod.withDataLock, 'function', 'main.js debe mantener exportado withDataLock');

    // Sembrar datos con tildes y mayúsculas mixtas
    const initial = await handlers['pastoral:get-data']();
    initial.notes.push({ id: 'n_acc', title: 'Reunión de Evaluación Pedagógica', body: 'Acta inicial', tags: ['Acta'] });
    initial.events.push({
      id: 'ev_acc',
      title: 'Misa de Acción de Gracias',
      date: '2026-11-20',
      category: 'Misa',
      checklist: [{ id: 'c1', text: 'Preparar Cáliz y Patena', done: false }]
    });
    initial.tasks.push({ id: 't_acc', title: 'Imprimir Trípticos de Oración', priority: 'alta', done: false });
    initial.groups.push({ id: 'g_acc', name: 'Acólitos San José', leader: 'Prof. Lucía' });
    initial.persons.push({
      id: 'p_acc',
      name: 'José María Ñuñoa',
      role: 'Catequista',
      sacraments: ['Confirmación']
    });
    initial.songs.push({ id: 's_acc', title: 'Canción del Espíritu', category: 'Comunión', key: 'G', lyricsWithChords: '[G]Ven' });
    await handlers['pastoral:save-data'](null, initial);

    // 1. Búsqueda tolerante a tildes, mayúsculas y espacios múltiples en todas las entidades
    const searchRes = await runTools({}, async (exec) => {
      const rNote = await exec('edit_note', { search_title: 'reunion de evaluacion pedagogica', body: 'Acta actualizada' });
      const rEvent = await exec('edit_event', { search_title: 'MISA DE ACCION DE GRACIAS', location: 'Capilla Mayor' });
      const rCheck = await exec('toggle_event_checklist_item', {
        search_event: 'accion de gracias',
        task_text: 'preparar caliz y patena',
        done: true
      });
      const rTask = await exec('edit_task', { search_title: 'tripticos de oracion', done: true });
      const rGroup = await exec('edit_group', { search_name: 'acolitos san jose', members: '12 integrantes' });
      const rPerson = await exec('edit_person', { search_name: 'JOSE   MARIA nunoa', role: 'Coordinador' });
      const rSong = await exec('edit_song', { search_title: 'cancion del espiritu', key: 'A' });
      const rSearch = await exec('search_records', { module: 'persons', query: 'confirmacion' });
      return { rNote, rEvent, rCheck, rTask, rGroup, rPerson, rSong, rSearch };
    });

    const toolOut = searchRes.response.toolResults[0];
    assert(toolOut.rNote.includes('actualizada'));
    assert(toolOut.rEvent.includes('actualizado'));
    assert(toolOut.rCheck.includes('COMPLETADA'));
    assert(toolOut.rTask.includes('completada'));
    assert(toolOut.rGroup.includes('actualizado'));
    assert(toolOut.rPerson.includes('actualizada'));
    assert(toolOut.rSong.includes('A'));
    assert(toolOut.rSearch.includes('p_acc'));

    const afterSearch = await handlers['pastoral:get-data']();
    assert.strictEqual(afterSearch.notes.find(n => n.id === 'n_acc').body, 'Acta actualizada');
    const ev = afterSearch.events.find(e => e.id === 'ev_acc');
    assert.strictEqual(ev.location, 'Capilla Mayor');
    assert.strictEqual(ev.checklist[0].done, true);
    assert.strictEqual(afterSearch.tasks.find(t => t.id === 't_acc').done, true);
    assert.strictEqual(afterSearch.groups.find(g => g.id === 'g_acc').members, '12 integrantes');
    assert.strictEqual(afterSearch.persons.find(p => p.id === 'p_acc').role, 'Coordinador');
    assert.strictEqual(afterSearch.songs.find(s => s.id === 's_acc').key, 'A');

    // 2. create_liturgical_script y edit_liturgical_script preservando homilyNotes y subcampos (con ventana activa para verificar evento IPC)
    await mainMod.createWindow();
    await runTools({}, async (exec) => {
      await exec('create_liturgical_script', {
        title: 'Misa de Acción de Gracias Escolar',
        date: '15/03/2026',
        celebrant: 'P. Martín',
        entranceSong: 'Vienen con Alegría',
        homilyNotes: 'Enfatizar la gratitud y la verdad dominicana.',
        petitions: [{ intention: 'Por los estudiantes', response: 'Te lo pedimos, Señor' }],
        offerings: [{ item: 'Cirio', meaning: 'Luz de Cristo' }]
      });
    });
    assert(sentEvents.some(e => e.channel === 'pastoral:data-updated' && e.payload?.type === 'liturgicalScript' && e.payload?.action === 'created'));

    let afterScriptCreate = await handlers['pastoral:get-data']();
    const createdScr = afterScriptCreate.liturgicalScripts.find(s => s.title === 'Misa de Acción de Gracias Escolar');
    assert(createdScr, 'Debe haberse creado el guión litúrgico');
    assert.strictEqual(createdScr.date, '2026-03-15');
    assert.strictEqual(createdScr.wordLiturgy.homilyNotes, 'Enfatizar la gratitud y la verdad dominicana.');
    assert.strictEqual(createdScr.petitions.length, 1);
    assert.strictEqual(createdScr.offertory.offerings.length, 1);

    // Edición parcial por búsqueda sin tildes con cadenas vacías que NO deben pisar datos existentes
    await runTools({}, async (exec) => {
      await exec('edit_liturgical_script', {
        search_title: 'misa de accion de gracias escolar',
        gospel: 'Mateo 5, 13-16',
        entranceSong: '',
        homilyNotes: '   ',
        celebrant: ''
      });
    });

    let afterPartialEdit = await handlers['pastoral:get-data']();
    let editedScr = afterPartialEdit.liturgicalScripts.find(s => s.id === createdScr.id);
    assert.strictEqual(editedScr.wordLiturgy.gospel, 'Mateo 5, 13-16');
    assert.strictEqual(editedScr.wordLiturgy.homilyNotes, 'Enfatizar la gratitud y la verdad dominicana.', 'Desktop no debe borrar homilyNotes con espacios');
    assert.strictEqual(editedScr.initialRites.entranceSong, 'Vienen con Alegría', 'Desktop no debe borrar entranceSong con ""');
    assert.strictEqual(editedScr.celebrant, 'P. Martín', 'Desktop no debe borrar celebrant con ""');

    // Actualización explícita de homilyNotes
    await runTools({}, async (exec) => {
      await exec('edit_liturgical_script', {
        id: createdScr.id,
        homilyNotes: 'Nueva guía de homilía dominicana.'
      });
    });
    afterPartialEdit = await handlers['pastoral:get-data']();
    editedScr = afterPartialEdit.liturgicalScripts.find(s => s.id === createdScr.id);
    assert.strictEqual(editedScr.wordLiturgy.homilyNotes, 'Nueva guía de homilía dominicana.');

    // 3. get_daily_gospel_and_saint (éxito, parcial y fallback total con appContext)
    const okRes = await runTools({}, (exec) => exec('get_daily_gospel_and_saint', {}));
    const okOut = okRes.response.toolResults[0];
    assert(okOut.includes('Mt 5, 13-16') && okOut.includes('Santo Domingo de Guzmán'));

    const onlySaintRes = await runTools({}, (exec) => exec('get_daily_gospel_and_saint', { includeReadings: false, includeSaint: true }));
    const onlySaintOut = onlySaintRes.response.toolResults[0];
    assert(!onlySaintOut.includes('LECTURAS LITÚRGICAS') && onlySaintOut.includes('Santo Domingo de Guzmán'));

    readingsBehavior = async () => { throw new Error('Timeout 10s'); };
    saintBehavior = async () => { throw new Error('Sin red'); };
    const fbRes = await runTools({
      liturgicalSeason: 'Tiempo Pascual',
      celebration: 'Santo Domingo de Guzmán',
      verseOfTheDay: '«La verdad los hará libres»'
    }, (exec) => exec('get_daily_gospel_and_saint', {}));
    const fbOut = fbRes.response.toolResults[0];
    assert(fbOut.includes('Tiempo Pascual') && fbOut.includes('Santo Domingo de Guzmán'));
    assert(!fbOut.includes('undefined') && !fbOut.includes('null'));

    // 4. Concurrencia sobre withDataLock en onToolExecute
    await runTools({}, async (exec) => {
      await Promise.all([
        exec('create_note', { title: 'Concurrente 1', body: 'A' }),
        exec('create_note', { title: 'Concurrente 2', body: 'B' }),
        exec('create_note', { title: 'Concurrente 3', body: 'C' })
      ]);
    });
    const afterConcurrent = await handlers['pastoral:get-data']();
    assert(afterConcurrent.notes.some(n => n.title === 'Concurrente 1'));
    assert(afterConcurrent.notes.some(n => n.title === 'Concurrente 2'));
    assert(afterConcurrent.notes.some(n => n.title === 'Concurrente 3'));
  } finally {
    if (typeof appListeners['will-quit'] === 'function') {
      appListeners['will-quit']();
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testPwaAdapterAiWiring() {
  const { pwa, internals } = loadPwaAdapterSandbox();

  assert.strictEqual(internals.PWA_TOOLS.length, 27, 'Deben mantenerse exactamente 27 PWA_TOOLS');
  const createDef = internals.PWA_TOOLS.find(t => t.function.name === 'create_liturgical_script');
  const editDef = internals.PWA_TOOLS.find(t => t.function.name === 'edit_liturgical_script');
  assert(createDef.function.parameters.properties.homilyNotes, 'PWA create_liturgical_script debe declarar homilyNotes');
  assert(editDef.function.parameters.properties.homilyNotes, 'PWA edit_liturgical_script debe declarar homilyNotes');
  assert(editDef.function.parameters.properties.petitions, 'PWA edit_liturgical_script debe declarar petitions');
  assert(editDef.function.parameters.properties.offerings, 'PWA edit_liturgical_script debe declarar offerings');

  const seed = await pwa.getData();
  seed.notes.push({ id: 'pwa_n1', title: 'Reunión de Evaluación Anual', body: 'Inicial', tags: [] });
  seed.events.push({
    id: 'pwa_e1',
    title: 'Misa de Acción de Gracias',
    date: '2026-11-18',
    category: 'Misa',
    checklist: [{ id: 'chk_1', text: 'Preparar Cáliz', done: false }]
  });
  seed.tasks.push({ id: 'pwa_t1', title: 'Revisar Álbum Fotográfico', priority: 'media', done: false });
  seed.groups.push({ id: 'pwa_g1', name: 'Coro Ángelus', leader: 'Ana' });
  seed.persons.push({ id: 'pwa_p1', name: 'Inés García Ñuñoa', role: 'Docente', sacraments: ['Confirmación'] });
  seed.songs.push({ id: 'pwa_s1', title: 'Canción del Espíritu', category: 'Entrada', key: 'C', lyricsWithChords: '[C]Ven' });
  await pwa.saveData(seed, false);

  // 1. Búsqueda tolerante a tildes/mayúsculas en executePwaTool
  await internals.executePwaTool('edit_note', { search_title: 'reunion de evaluacion anual', body: 'Actualizada PWA' });
  await internals.executePwaTool('edit_event', { search_title: 'MISA DE ACCION DE GRACIAS', location: 'Auditorio' });
  await internals.executePwaTool('toggle_event_checklist_item', {
    search_event: 'accion de gracias',
    task_text: 'preparar caliz',
    done: true
  });
  await internals.executePwaTool('edit_task', { search_title: 'album fotografico', done: true });
  await internals.executePwaTool('edit_group', { search_name: 'coro angelus', members: '20' });
  await internals.executePwaTool('edit_person', { search_name: 'INES  GARCIA  nunoa', role: 'Coordinadora' });
  await internals.executePwaTool('edit_song', { search_title: 'cancion del espiritu', key: 'D' });
  const searchPwaOut = await internals.executePwaTool('search_records', { module: 'persons', query: 'confirmacion' });
  assert(searchPwaOut.includes('pwa_p1'), 'search_records PWA debe ser tolerante a tildes');

  const afterEntityEdits = await pwa.getData();
  assert.strictEqual(afterEntityEdits.notes.find(n => n.id === 'pwa_n1').body, 'Actualizada PWA');
  const pwaEv = afterEntityEdits.events.find(e => e.id === 'pwa_e1');
  assert.strictEqual(pwaEv.location, 'Auditorio');
  assert.strictEqual(pwaEv.checklist[0].done, true);
  assert.strictEqual(afterEntityEdits.tasks.find(t => t.id === 'pwa_t1').done, true);
  assert.strictEqual(afterEntityEdits.groups.find(g => g.id === 'pwa_g1').members, '20');
  assert.strictEqual(afterEntityEdits.persons.find(p => p.id === 'pwa_p1').role, 'Coordinadora');
  assert.strictEqual(afterEntityEdits.songs.find(s => s.id === 'pwa_s1').key, 'D');

  // 2. create_liturgical_script y edit_liturgical_script en PWA
  await internals.executePwaTool('create_liturgical_script', {
    title: 'Vigilia de Acción de Gracias',
    date: '20/05/2026',
    celebrant: 'P. Andrés',
    entranceSong: 'Alma Misionera',
    homilyNotes: 'Destacar el servicio alegre.',
    petitions: [{ intention: 'Por la paz', response: 'Escúchanos, Señor' }],
    offerings: [{ item: 'Pan y Vino', meaning: 'Fruto del trabajo' }]
  });

  let afterScrCreate = await pwa.getData();
  const pwaScr = afterScrCreate.liturgicalScripts.find(s => s.title === 'Vigilia de Acción de Gracias');
  assert(pwaScr);
  assert.strictEqual(pwaScr.date, '2026-05-20');
  assert.strictEqual(pwaScr.wordLiturgy.homilyNotes, 'Destacar el servicio alegre.');
  assert.strictEqual(pwaScr.petitions.length, 1);
  assert.strictEqual(pwaScr.offertory.offerings.length, 1);

  await internals.executePwaTool('edit_liturgical_script', {
    search_title: 'vigilia de accion de gracias',
    gospel: 'Juan 15, 9-17',
    entranceSong: '',
    homilyNotes: '   ',
    celebrant: ''
  });

  let afterScrEdit = await pwa.getData();
  let updatedPwaScr = afterScrEdit.liturgicalScripts.find(s => s.id === pwaScr.id);
  assert.strictEqual(updatedPwaScr.wordLiturgy.gospel, 'Juan 15, 9-17');
  assert.strictEqual(updatedPwaScr.wordLiturgy.homilyNotes, 'Destacar el servicio alegre.', 'PWA no debe pisar homilyNotes con vacío');
  assert.strictEqual(updatedPwaScr.initialRites.entranceSong, 'Alma Misionera');
  assert.strictEqual(updatedPwaScr.celebrant, 'P. Andrés');

  await internals.executePwaTool('edit_liturgical_script', {
    id: pwaScr.id,
    homilyNotes: 'Guía actualizada de homilía.'
  });
  afterScrEdit = await pwa.getData();
  updatedPwaScr = afterScrEdit.liturgicalScripts.find(s => s.id === pwaScr.id);
  assert.strictEqual(updatedPwaScr.wordLiturgy.homilyNotes, 'Guía actualizada de homilía.');

  // 3. get_daily_gospel_and_saint en PWA (éxito y fallback limpio)
  pwa.readings.getDailyReadings = async () => ({
    success: true,
    readings: {
      liturgicTitle: 'Feria del Tiempo Ordinario',
      firstReading: { title: 'Rom 8, 1-11', text: 'No hay condenación para quienes están en Cristo.' },
      psalm: { title: 'Sal 23', text: 'El Señor es mi pastor.' },
      gospel: { title: 'Lc 13, 1-9', text: 'Den frutos de conversión.' }
    }
  });
  pwa.saints.getSaintOfTheDay = async () => ({
    success: true,
    saint: {
      name: 'Santa Rosa de Lima',
      feastDate: '23 de agosto',
      martirology: 'Primera santa de América.'
    }
  });

  const pwaDailyOk = await internals.executePwaTool('get_daily_gospel_and_saint', {});
  assert(pwaDailyOk.includes('Lc 13, 1-9') && pwaDailyOk.includes('Santa Rosa de Lima'));

  const pwaDailyOnlyReadings = await internals.executePwaTool('get_daily_gospel_and_saint', { includeReadings: true, includeSaint: false });
  assert(pwaDailyOnlyReadings.includes('Lc 13, 1-9') && !pwaDailyOnlyReadings.includes('Santa Rosa de Lima'));

  pwa.readings.getDailyReadings = async () => ({ success: false, error: 'Sin conexión' });
  pwa.saints.getSaintOfTheDay = async () => { throw new Error('Timeout'); };
  const pwaDailyFb = await internals.executePwaTool('get_daily_gospel_and_saint', {
    liturgicalSeason: 'Adviento',
    celebration: 'Inmaculada Concepción',
    verseOfTheDay: '«Alégrate, llena de gracia»'
  });
  assert(pwaDailyFb.includes('Adviento') && pwaDailyFb.includes('Inmaculada Concepción'));
  assert(!pwaDailyFb.includes('undefined') && !pwaDailyFb.includes('null'));
}

async function runTests() {
  // Verificar ausencia de lookbehinds en los archivos modificados (compatibilidad Safari iOS)
  for (const rel of ['main.js', 'web/app/pastoral-pwa-adapter.js']) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert(!/\(\?<[=!]/.test(src), `${rel} no debe contener lookbehinds en regex`);
  }

  await testDesktopMainAiWiring();
  await testPwaAdapterAiWiring();

  console.log('prod-aiwire.test.js: TODAS las pruebas pasaron.');
}

runTests().catch((err) => {
  console.error('prod-aiwire.test.js FALLÓ:', err);
  process.exit(1);
});
