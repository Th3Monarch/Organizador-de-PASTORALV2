'use strict';

/**
 * tests/prod-pastoral-modules.test.js
 * Pruebas unitarias de Fase 3:
 * - Módulo PastoralAttendance (resúmenes, estadísticas por persona, CSV anti-inyección, PDF sin XSS)
 * - Módulo PastoralFinance (ingresos, egresos, balance, CSV anti-inyección, PDF sin XSS)
 * - Permisos por rol en PastoralFirebaseService y firestore.rules para attendance y finance
 * - Paridad UI Desktop/PWA de sub-pestañas y filtros de retiros/sacramentos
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
  await test('1. PastoralAttendance calcula resúmenes, estadísticas y protege CSV/PDF contra inyección', () => {
    const Att = require(path.join(ROOT, 'shared/pastoral-attendance.js'));
    const s1 = Att.normalizeAttendanceSession({
      id: 'att_1',
      date: '2026-10-5',
      groupName: 'Confirmación',
      title: 'Sesión 1',
      records: [
        { personId: 'p1', name: 'Ana', status: 'present' },
        { personId: 'p2', name: 'Luis', status: 'late' },
        { personId: 'p3', name: '=CMD|calc', status: 'absent' },
        { personId: 'p4', name: '<script>x</script>', status: 'excused' }
      ]
    });
    assert.strictEqual(s1.date, '2026-10-05');
    const sum = Att.computeSessionSummary(s1);
    assert.strictEqual(sum.total, 4);
    assert.strictEqual(sum.present, 1);
    assert.strictEqual(sum.late, 1);
    assert.strictEqual(sum.absent, 1);
    assert.strictEqual(sum.excused, 1);
    assert.strictEqual(sum.ratePct, 50);

    const stats = Att.computePersonAttendanceStats([s1], [{ id: 'p1', name: 'Ana', group: 'Confirmación' }]);
    const ana = stats.find((x) => x.personId === 'p1');
    assert(ana && ana.ratePct === 100 && ana.present === 1);

    const csv = Att.buildAttendanceCsv([s1]);
    assert(csv.includes(`"'=CMD|calc"`), 'CSV de asistencia debe neutralizar fórmulas (=, +, -, @)');

    const html = Att.buildAttendancePrintHtml([s1], { schoolName: 'Colegio <b>Test</b>' });
    assert(!html.includes('<script>'), 'PDF de asistencia debe escapar XSS');
    assert(html.includes('&lt;script&gt;x&lt;/script&gt;'));
  });

  await test('2. PastoralFinance calcula ingresos, egresos, balance y protege CSV/PDF', () => {
    const Fin = require(path.join(ROOT, 'shared/pastoral-finance.js'));
    const e1 = Fin.normalizeFinanceEntry({
      id: 'f1',
      date: '2026-11-2',
      type: 'income',
      category: 'Colecta Solidaria',
      activity: 'Campaña Navidad',
      amount: 120000,
      responsible: 'Prof. María'
    });
    const e2 = Fin.normalizeFinanceEntry({
      id: 'f2',
      date: '2026-11-3',
      type: 'expense',
      category: 'Retiro / Convivencia',
      activity: 'Retiro Confirmación',
      description: '+1+1 gasto colaciones',
      amount: 45500,
      responsible: 'Prof. Juan'
    });
    assert.strictEqual(e1.date, '2026-11-02');
    assert.strictEqual(Fin.parsePositiveAmount(-500), 0);

    const summary = Fin.computeFinanceSummary([e1, e2]);
    assert.strictEqual(summary.totalIncome, 120000);
    assert.strictEqual(summary.totalExpense, 45500);
    assert.strictEqual(summary.balance, 74500);
    assert.strictEqual(summary.byCategory['Colecta Solidaria'].income, 120000);

    const csv = Fin.buildFinanceCsv([e1, e2]);
    assert(csv.includes(`"'+1+1 gasto colaciones"`), 'CSV de finanzas debe neutralizar fórmulas');
    assert(csv.includes('"-45500"'), 'Egresos deben exportarse con signo negativo');

    const html = Fin.buildFinancePrintHtml([e1, e2], { schoolName: 'Colegio Católico' });
    assert(html.includes('Resumen de Finanzas y Colectas'));
    assert(html.includes('Campaña Navidad'));
  });

  await test('3. PastoralFirebaseService y firestore.rules soportan attendance/finance con permisos por rol', async () => {
    const fbMod = require(path.join(ROOT, 'renderer/pastoral-firebase.js'));
    assert(fbMod.MODULAR_COLLECTIONS.includes('attendance'), 'MODULAR_COLLECTIONS debe incluir attendance');
    assert(fbMod.MODULAR_COLLECTIONS.includes('finance'), 'MODULAR_COLLECTIONS debe incluir finance');
    assert(fbMod.ROLE_PERMISSIONS.coordinador.has('attendance') && fbMod.ROLE_PERMISSIONS.coordinador.has('finance'));
    assert(fbMod.ROLE_PERMISSIONS.catequista.has('attendance') && !fbMod.ROLE_PERMISSIONS.catequista.has('finance'), 'Catequista puede escribir asistencia pero NO finanzas');
    assert(!fbMod.ROLE_PERMISSIONS.coro.has('attendance') && !fbMod.ROLE_PERMISSIONS.coro.has('finance'));

    const svc = new fbMod.PastoralFirebaseService();
    const merged = svc.mergeStates(
      { deletedIds: {}, attendance: [{ id: 'a1', title: 'Local' }], finance: [{ id: 'f1', amount: 100 }] },
      { deletedIds: {}, attendance: [{ id: 'a2', title: 'Remoto' }], finance: [{ id: 'f2', amount: 200 }] }
    );
    assert.strictEqual(merged.attendance.length, 2);
    assert.strictEqual(merged.finance.length, 2);

    const rules = read('firestore.rules');
    assert(rules.includes("'attendance'") && rules.includes("'finance'"), 'firestore.rules debe incluir attendance y finance');
    assert(rules.includes("'minimizeToTray'"), 'firestore.rules debe aceptar minimizeToTray en settings');
  });

  await test('4. Desktop y PWA incluyen sub-pestañas de Asistencia, Finanzas y filtros de Retiros/Sacramentos', () => {
    const deskHtml = read('renderer/index.html');
    const pwaHtml = read('web/app/index.html');
    const requiredIds = [
      'count-attendance',
      'count-finance',
      'persons-quick-filters',
      'community-subview-attendance',
      'community-subview-finance',
      'finance-category-filter'
    ];
    for (const id of requiredIds) {
      assert(deskHtml.includes(id), `renderer/index.html debe incluir #${id}`);
      assert(pwaHtml.includes(id), `web/app/index.html debe incluir #${id}`);
    }
    assert(deskHtml.includes('src="pastoral-attendance.js"') && deskHtml.includes('src="pastoral-finance.js"'));
    assert(pwaHtml.includes('src="pastoral-attendance.js?v=2.8.0"') && pwaHtml.includes('src="pastoral-finance.js?v=2.8.0"'));
  });

  if (failed > 0) {
    console.error(`${failed} prueba(s) de Fase 3 fallaron`);
    process.exit(1);
  }
  console.log('prod-pastoral-modules: OK');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
