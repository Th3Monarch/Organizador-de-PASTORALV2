'use strict';

/**
 * tests/prod-modular-ui.test.js
 * Pruebas unitarias de Fase 5:
 * - Extracción modular de PastoralDashboardCards y PastoralCommunityUI desde shared/app-core.js
 * - Helpers puros de limpieza de texto sacro y validación de caché 24h
 * - Paridad Desktop/PWA, registro en sync-shared.js y precacheo en sw.js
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
  await test('1. PastoralDashboardCards limpia entidades HTML, filtra promos de lecturas y valida caché 24h', () => {
    const DashCards = require(path.join(ROOT, 'shared/pastoral-dashboard-cards.js'));
    assert.strictEqual(DashCards.cleanSaintText('&iquest;Qui&eacute;n es? &laquo;Santo&raquo;'), '¿Quién es? «Santo»');

    const cleanedGospel = DashCards.cleanScriptureText('En aquel tiempo...\nFuente: evangelizo.org\nPara recibir cada mañana el evangelio\nPalabra del Señor.');
    assert(cleanedGospel.includes('En aquel tiempo...'));
    assert(cleanedGospel.includes('Palabra del Señor.'));
    assert(!cleanedGospel.includes('evangelizo.org'), 'Debe filtrar pie de evangelizo.org');

    const now = Date.now();
    const todayKey = DashCards.getTodayDateKey(new Date(now));
    assert.strictEqual(DashCards.isSaintCacheValid({
      dateKey: todayKey,
      name: 'Santo Domingo',
      history: 'Fundador de la Orden de Predicadores.',
      imageUrl: '',
      timestamp: now - 1000
    }, now), true);

    assert.strictEqual(DashCards.isSaintCacheValid({
      dateKey: todayKey,
      name: 'Santo Domingo',
      history: 'Texto con &iquest;entidad?',
      imageUrl: '',
      timestamp: now - 1000
    }, now), false);

    assert.strictEqual(DashCards.isReadingCacheValid({
      dateKey: todayKey,
      firstReading: { text: 'Lectura 1' },
      psalm: { text: 'Salmo' },
      gospel: { text: 'Evangelio' },
      timestamp: now - 1000
    }, now), true);

    assert.strictEqual(DashCards.isReadingCacheValid({
      dateKey: todayKey,
      firstReading: 'No disponible',
      psalm: 'Salmo',
      gospel: 'Evangelio',
      timestamp: now - 1000
    }, now), false);
  });

  await test('2. PastoralCommunityUI y PastoralDashboardCards exponen createController desacoplado', () => {
    const DashCards = require(path.join(ROOT, 'shared/pastoral-dashboard-cards.js'));
    const CommUI = require(path.join(ROOT, 'shared/pastoral-community-ui.js'));

    const dCtrl = DashCards.createController({ getState: () => ({}) });
    for (const method of ['loadSaintOfTheDay', 'renderSaintCard', 'loadDailyReadings', 'renderGospelCard', 'openMorningPrayerModal', 'openMorningPrayerWithData', 'bindEvents']) {
      assert.strictEqual(typeof dCtrl[method], 'function', `PastoralDashboardCards controller debe exponer ${method}`);
    }

    assert(Array.isArray(CommUI.SACRAMENT_OPTIONS) && CommUI.SACRAMENT_OPTIONS.includes('Confirmación'));
    const cCtrl = CommUI.createController({ getState: () => ({}) });
    for (const method of ['renderCommunity', 'openGroupEditorModal', 'openPersonEditorModal', 'openAttendanceSessionModal', 'openFinanceEntryModal', 'bindEvents']) {
      assert.strictEqual(typeof cCtrl[method], 'function', `PastoralCommunityUI controller debe exponer ${method}`);
    }
  });

  await test('3. shared/app-core.js delega en los controladores modulares y ambos clientes los cargan ordenados', () => {
    const core = read('shared/app-core.js');
    assert(core.includes('window.PastoralDashboardCards.createController'), 'app-core.js debe delegar en PastoralDashboardCards');
    assert(core.includes('window.PastoralCommunityUI.createController'), 'app-core.js debe delegar en PastoralCommunityUI');

    const deskHtml = read('renderer/index.html');
    const pwaHtml = read('web/app/index.html');
    const sw = read('web/app/sw.js');

    for (const mod of ['pastoral-dashboard-cards.js', 'pastoral-community-ui.js']) {
      assert(deskHtml.indexOf(`src="${mod}"`) !== -1 && deskHtml.indexOf(`src="${mod}"`) < deskHtml.indexOf('src="app-core.js"'), `Desktop debe cargar ${mod} antes de app-core.js`);
      assert(pwaHtml.indexOf(`src="${mod}?v=2.8.0"`) !== -1 && pwaHtml.indexOf(`src="${mod}?v=2.8.0"`) < pwaHtml.indexOf('src="app-core.js?v=2.8.0"'), `PWA debe cargar ${mod} antes de app-core.js`);
      assert(sw.includes(`'./${mod}?v=2.8.0'`), `sw.js debe precachear ${mod}`);
      assert(!/\(\?<[=!]/.test(read(`shared/${mod}`)), `shared/${mod} no debe usar regex lookbehind (Safari iOS)`);
    }
  });

  if (failed > 0) {
    console.error(`${failed} prueba(s) de Fase 5 fallaron`);
    process.exit(1);
  }
  console.log('prod-modular-ui: OK');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
