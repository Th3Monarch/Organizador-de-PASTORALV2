'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const cloudManager = require(path.join(ROOT, 'cloud-manager.js'));

function loadPwaAdapterSandbox() {
  const code = fs.readFileSync(path.join(ROOT, 'web/app/pastoral-pwa-adapter.js'), 'utf8');
  const storage = new Map();
  const sandbox = {
    console,
    Date,
    Math,
    JSON,
    URL,
    Set,
    Map,
    Promise,
    setTimeout,
    clearTimeout,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => { storage.set(k, String(v)); },
      removeItem: (k) => { storage.delete(k); }
    },
    navigator: { onLine: true },
    location: { origin: 'https://pastoral.example.com', href: 'https://pastoral.example.com/' },
    document: { addEventListener: () => {}, hidden: false },
    addEventListener: () => {},
    window: null
  };
  sandbox.window = sandbox;
  vm.runInNewContext(code, sandbox, { filename: 'pastoral-pwa-adapter.js' });
  return { pwa: sandbox.pastoral, internals: sandbox.__PastoralPwaInternals, sandbox };
}

async function run() {
  // 1. Paridad exacta de 32 herramientas entre Desktop (cloud-manager.js) y PWA (pastoral-pwa-adapter.js)
  const { pwa, internals } = loadPwaAdapterSandbox();
  const desktopToolNames = cloudManager.TOOLS_DEFINITIONS.map(t => t.function.name).sort();
  const geminiToolNames = cloudManager.GEMINI_FUNCTION_DECLARATIONS.map(t => t.name).sort();
  const pwaToolNames = Array.from(internals.PWA_TOOLS, t => t.function.name).sort();

  assert.strictEqual(desktopToolNames.length, 32, 'cloud-manager debe declarar 32 herramientas');
  assert.deepStrictEqual(geminiToolNames, desktopToolNames, 'GEMINI_FUNCTION_DECLARATIONS debe coincidir 1:1 con TOOLS_DEFINITIONS');
  assert.deepStrictEqual(pwaToolNames, desktopToolNames, 'PWA_TOOLS debe coincidir 1:1 con TOOLS_DEFINITIONS');

  const expectedNewTools = [
    'create_attendance_session',
    'delete_attendance_session',
    'create_finance_entry',
    'delete_finance_entry',
    'update_app_settings'
  ];
  for (const name of expectedNewTools) {
    assert(desktopToolNames.includes(name), `Falta herramienta ${name} en cloud-manager.js`);
    assert(pwaToolNames.includes(name), `Falta herramienta ${name} en pastoral-pwa-adapter.js`);
    assert.notStrictEqual(
      cloudManager.formatToolActionName(name),
      name,
      `formatToolActionName debe tener etiqueta humana para ${name}`
    );
  }

  // 2. Prompt de sistema incluye directiva de autonomía completa y contexto de asistencia/finanzas
  const prompt = cloudManager.buildSystemPrompt({
    schoolName: 'Colegio Santo Domingo',
    pastorName: 'Coordinador Pastoral',
    stats: { attendanceCount: 3, financeCount: 5, financeBalance: 125000 },
    attendanceList: [{ id: 'att_1', date: '2026-05-10', title: 'Catequesis #1', groupName: 'Confirmación', recordsCount: 12 }],
    financeList: [{ id: 'fin_1', date: '2026-05-11', type: 'income', amount: 150000, activity: 'Colecta Cuaresma', category: 'Colecta Solidaria' }]
  });
  assert(prompt.includes('AUTONOMÍA COMPLETA'), 'El prompt Desktop debe incluir sección de autonomía completa');
  assert(prompt.includes('Catequesis #1'), 'El prompt Desktop debe incluir sesiones de asistencia recientes');
  assert(prompt.includes('Colecta Cuaresma'), 'El prompt Desktop debe incluir movimientos financieros recientes');
  assert(prompt.includes('125000'), 'El prompt Desktop debe incluir balance financiero');

  // 3. Ejecución autónoma en PWA: asistencia, finanzas, personas extendidas, cantos multimedia, búsqueda y settings seguros
  const updatedEvents = [];
  pwa.ai.onDataUpdated((info) => updatedEvents.push(info));

  // 3a. Personas con sacramentos, autorización de retiro y notas médicas
  const personMsg = await internals.executePwaTool('create_person', {
    name: 'Sofía Martínez',
    role: 'Estudiante',
    group: 'Confirmación 2026',
    sacraments: ['Bautismo', 'Primera Comunión'],
    retreatAuthorization: true,
    emergencyContact: 'Mamá +56912345678',
    medicalNotes: 'Alergia al maní'
  });
  assert(personMsg.includes('Sofía Martínez'));

  // 3b. Asistencia con vinculación automática de personId
  const attMsg = await internals.executePwaTool('create_attendance_session', {
    title: 'Catequesis Confirmación #4',
    groupName: 'Confirmación 2026',
    date: '2026-06-05',
    records: [
      { name: 'Sofía Martínez', status: 'present' },
      { name: 'Diego Rojas', status: 'late' }
    ],
    notes: 'Excelente participación'
  });
  assert(attMsg.includes('Catequesis Confirmación #4'));

  // 3c. Finanzas / Colectas
  const finMsg = await internals.executePwaTool('create_finance_entry', {
    type: 'income',
    amount: 85000,
    category: 'Colecta Solidaria',
    activity: 'Campaña Invierno',
    description: 'Aporte 4° Medio',
    date: '2026-06-06',
    responsible: 'Prof. Ana'
  });
  assert(finMsg.includes('85000'));

  // 3d. Canto con capo y sanitización de URLs peligrosas
  const songMsg = await internals.executePwaTool('create_song', {
    title: 'Santo Domingo Faro de Verdad',
    category: 'Salida',
    key: 'G',
    capo: 2,
    lyrics: '[G]Luz en el camino [D]de verdad',
    audioUrl: 'https://example.com/audio.mp3',
    sheetUrl: 'javascript:alert(1)'
  });
  assert(songMsg.includes('Santo Domingo Faro de Verdad'));

  // 3e. update_app_settings: aplica preferencias seguras e ignora claves secretas
  const dataBeforeSettings = await pwa.getData();
  dataBeforeSettings.settings.cloud.apiKey = 'SUPER_SECRET_KEY_123';
  await pwa.saveData(dataBeforeSettings, false);

  const settingsMsg = await internals.executePwaTool('update_app_settings', {
    schoolName: 'Colegio Veritatis',
    theme: 'light',
    colorPalette: 'emerald',
    reminderDaysBefore: 3,
    notifications: true,
    apiKey: 'HACKED_KEY',
    cloud: { apiKey: 'HACKED_KEY' }
  });
  assert(settingsMsg.includes('schoolName') && settingsMsg.includes('colorPalette'));

  const afterAll = await pwa.getData();
  const sofia = afterAll.persons.find(p => p.name === 'Sofía Martínez');
  assert(sofia, 'Sofía Martínez debe existir en persons');
  assert.strictEqual(sofia.retreatAuthorization, true);
  assert.strictEqual(sofia.medicalNotes, 'Alergia al maní');
  assert.deepStrictEqual(Array.from(sofia.sacraments), ['Bautismo', 'Primera Comunión']);

  assert.strictEqual(afterAll.attendance.length, 1);
  assert.strictEqual(afterAll.attendance[0].records[0].personId, sofia.id, 'Asistencia debe vincular personId por nombre');
  assert.strictEqual(afterAll.attendance[0].records[1].status, 'late');

  assert.strictEqual(afterAll.finance.length, 1);
  assert.strictEqual(afterAll.finance[0].amount, 85000);
  assert.strictEqual(afterAll.finance[0].type, 'income');

  assert.strictEqual(afterAll.songs[0].capo, 2);
  assert.strictEqual(afterAll.songs[0].audioUrl, 'https://example.com/audio.mp3');
  assert.strictEqual(afterAll.songs[0].sheetUrl, '', 'sheetUrl con javascript: debe rechazarse');

  assert.strictEqual(afterAll.settings.schoolName, 'Colegio Veritatis');
  assert.strictEqual(afterAll.settings.theme, 'light');
  assert.strictEqual(afterAll.settings.colorPalette, 'emerald');
  assert.strictEqual(afterAll.settings.reminderDaysBefore, 3);
  assert.strictEqual(afterAll.settings.cloud.apiKey, 'SUPER_SECRET_KEY_123', 'update_app_settings JAMÁS debe modificar apiKey ni cloud');

  // 3f. search_records encuentra registros en attendance y finance
  const searchAtt = await internals.executePwaTool('search_records', { module: 'attendance', query: 'Confirmación' });
  assert(searchAtt.includes('Catequesis Confirmación #4'));
  const searchFin = await internals.executePwaTool('search_records', { module: 'finance', query: 'Invierno' });
  assert(searchFin.includes('Campaña Invierno') && searchFin.includes('85000'));

  // 3g. Eliminación autónoma de asistencia y finanzas
  const delAtt = await internals.executePwaTool('delete_attendance_session', { search_title: 'Catequesis Confirmación' });
  assert(delAtt.includes('eliminada'));
  const delFin = await internals.executePwaTool('delete_finance_entry', { search_query: 'Campaña Invierno' });
  assert(delFin.includes('eliminado'));

  const afterDel = await pwa.getData();
  assert.strictEqual(afterDel.attendance.length, 0);
  assert.strictEqual(afterDel.finance.length, 0);

  assert(updatedEvents.some(e => e.type === 'attendance' && e.action === 'created'));
  assert(updatedEvents.some(e => e.type === 'finance' && e.action === 'created'));
  assert(updatedEvents.some(e => e.type === 'settings' && e.action === 'updated'));

  // 4. Verificar que main.js implementa los 5 nuevos handlers y app-core.js refresca attendance/finance/settings
  const mainSrc = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  for (const name of expectedNewTools) {
    assert(mainSrc.includes(`toolName === '${name}'`), `main.js debe implementar ${name}`);
  }
  const appCoreSrc = fs.readFileSync(path.join(ROOT, 'shared/app-core.js'), 'utf8');
  assert(appCoreSrc.includes('attendanceList:') && appCoreSrc.includes('financeList:'), 'app-core.js debe enviar attendanceList y financeList en appContext');
  assert(appCoreSrc.includes("info.type === 'settings'"), 'handleAiDataUpdated debe aplicar cambios de settings en vivo');

  console.log('prod-ai-autonomy.test.js: OK');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
