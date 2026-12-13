'use strict';

/**
 * tests/prod-collab-notify.test.js
 * Pruebas unitarias de Fase 4:
 * - Motor unificado de recordatorios (Desktop + PWA) con deduplicación
 * - Autoría de ediciones, detección optimista de conflictos y feed de actividad de Workspace
 * - notificationclick en sw.js y paridad UI Desktop/PWA
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}\n    ${err.stack || err.message}`);
  }
}

async function run() {
  await test('1. computeDueReminders detecta eventos próximos (<=60m), hoy y preparativos con deduplicación', () => {
    const Collab = require(path.join(ROOT, 'shared/pastoral-collab-notify.js'));
    const now = new Date(2026, 9, 15, 10, 0, 0); // 2026-10-15 10:00 local
    const events = [
      { id: 'e1', title: 'Ensayo Coro', date: '2026-10-15', time: '10:30', location: 'Capilla' },
      { id: 'e2', title: 'Misa Aniversario', date: '2026-10-17', time: '09:00' }
    ];

    const due1 = Collab.computeDueReminders(events, { now, reminderDaysBefore: 3, notifiedMap: {} });
    assert(due1.some((r) => r.key.startsWith('soon:e1:')), 'Debe alertar evento que comienza en 30 min');
    assert(due1.some((r) => r.key === 'today:2026-10-15'), 'Debe generar resumen diario');
    assert(due1.some((r) => r.key.startsWith('prep:2026-10-15:')), 'Debe alertar preparativos próximos');

    // Al marcar todas las claves como notificadas, no debe duplicar avisos
    const notifiedMap = Object.fromEntries(due1.map((r) => [r.key, Date.now()]));
    const due2 = Collab.computeDueReminders(events, { now, reminderDaysBefore: 3, notifiedMap });
    assert.strictEqual(due2.length, 0, 'No debe repetir recordatorios ya notificados');
  });

  await test('2. stampEditMetadata, formatLastEditedLabel y detectRemoteConflict protegen ediciones colaborativas', () => {
    const Collab = require(path.join(ROOT, 'shared/pastoral-collab-notify.js'));
    const t0 = '2026-10-15T10:00:00.000Z';
    const t1 = '2026-10-15T10:05:00.000Z';

    const stamped = Collab.stampEditMetadata({ id: 'n1', title: 'Acta' }, {
      editorName: 'Prof. María',
      editorUid: 'uid_maria',
      nowIso: t1
    });
    assert.strictEqual(stamped.updatedByName, 'Prof. María');
    assert.strictEqual(stamped.updatedByUid, 'uid_maria');
    assert.strictEqual(stamped.updatedAt, t1);

    const label = Collab.formatLastEditedLabel(stamped, Date.parse('2026-10-15T10:10:00.000Z'));
    assert(label.includes('Prof. María') && label.includes('hace 5 min'), `Etiqueta inesperada: ${label}`);

    // Sin conflicto si no cambió desde apertura
    const noConf = Collab.detectRemoteConflict({
      openedUpdatedAt: t1,
      currentRemoteItem: stamped,
      localUid: 'uid_juan'
    });
    assert.strictEqual(noConf.hasConflict, false);

    // Con conflicto si María guardó después de que Juan abrió el editor en t0
    const yesConf = Collab.detectRemoteConflict({
      openedUpdatedAt: t0,
      currentRemoteItem: stamped,
      localUid: 'uid_juan'
    });
    assert.strictEqual(yesConf.hasConflict, true);
    assert.strictEqual(yesConf.remoteAuthor, 'Prof. María');
  });

  await test('3. buildWorkspaceActivityFeed agrega actividad reciente ordenada entre módulos', () => {
    const Collab = require(path.join(ROOT, 'shared/pastoral-collab-notify.js'));
    const feed = Collab.buildWorkspaceActivityFeed({
      notes: [{ id: 'n1', title: 'Reunión', updatedAt: '2026-10-15T09:00:00.000Z', updatedByName: 'Ana' }],
      liturgicalScripts: [{ id: 's1', title: 'Misa Pascua', updatedAt: '2026-10-15T11:00:00.000Z', updatedByName: 'P. Luis' }],
      finance: [{ id: 'f1', activity: 'Colecta', updatedAt: '2026-10-15T10:00:00.000Z', updatedByName: 'Coord' }]
    }, { limit: 5, nowMs: Date.parse('2026-10-15T11:10:00.000Z') });

    assert.strictEqual(feed.length, 3);
    assert.strictEqual(feed[0].title, 'Misa Pascua');
    assert.strictEqual(feed[1].title, 'Colecta');
    assert.strictEqual(feed[2].title, 'Reunión');
  });

  await test('4. sw.js gestiona notificationclick y Desktop/PWA comparten UI de permisos y actividad', () => {
    const sw = read('web/app/sw.js');
    assert(sw.includes("'./pastoral-collab-notify.js?v=2.8.0'"), 'sw.js debe precachear pastoral-collab-notify.js');
    assert(sw.includes("addEventListener('notificationclick'"), 'sw.js debe manejar notificationclick');

    const deskHtml = read('renderer/index.html');
    const pwaHtml = read('web/app/index.html');
    for (const id of ['notif-permission-bar', 'btn-enable-notifications', 'btn-test-notification', 'workspace-activity-feed-list']) {
      assert(deskHtml.includes(id), `renderer/index.html debe incluir #${id}`);
      assert(pwaHtml.includes(id), `web/app/index.html debe incluir #${id}`);
    }
    assert(deskHtml.includes('src="pastoral-collab-notify.js"'));
    assert(pwaHtml.includes('src="pastoral-collab-notify.js?v=2.8.0"'));
  });

  if (failed > 0) {
    console.error(`${failed} prueba(s) de Fase 4 fallaron`);
    process.exit(1);
  }
  console.log('prod-collab-notify: OK');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
