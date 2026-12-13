'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const Exports = require(path.join(ROOT, 'renderer/pastoral-exports.js'));
const Finance = require(path.join(ROOT, 'shared/pastoral-finance.js'));
const Attendance = require(path.join(ROOT, 'shared/pastoral-attendance.js'));
const Projector = require(path.join(ROOT, 'renderer/pastoral-projector.js'));

function run() {
  // 1. Ninguna media query de ancho móvil sin "screen" en styles.css o styles-base.css
  const pwaCss = fs.readFileSync(path.join(ROOT, 'web/app/styles.css'), 'utf8');
  assert(!/@media\s*\(max-width:/.test(pwaCss), 'web/app/styles.css no debe tener @media (max-width:) sin "screen" (se activa al imprimir A4)');
  assert(pwaCss.includes('@media print') && pwaCss.includes('.ios-mobile-bottom-nav'), 'web/app/styles.css debe ocultar .ios-mobile-bottom-nav en @media print');

  const baseCss = fs.readFileSync(path.join(ROOT, 'shared/styles-base.css'), 'utf8');
  assert(!/@media\s*\(max-width:/.test(baseCss), 'shared/styles-base.css no debe tener @media (max-width:) sin "screen"');

  // 2. color-scheme: light, ahorro de tinta (sin banda azul .print-top-bar ni bordes/fondos #162d4c pesados), white-space: pre-wrap y sin selectores duplicados
  assert(baseCss.includes('color-scheme: light !important;'), '@media print debe forzar color-scheme: light para evitar checkboxes oscuros');
  assert(/\.print-top-bar[\s\S]*?display:\s*none\s*!important;/.test(baseCss), 'La banda superior debe estar oculta en impresión para ahorrar tinta');
  assert(/\.print-table th[\s\S]*?background:\s*#f8fafc\s*!important;/.test(baseCss), 'Las cabeceras de tabla deben usar fondo claro ahorro de tinta');
  assert(/\.print-song-lyric\s*\{[\s\S]*?white-space:\s*pre-wrap;/.test(baseCss), '.print-song-lyric debe usar white-space: pre-wrap para no comer espacios');

  const repMatches = baseCss.match(/^\s*\.print-repertoire-banner\s*\{/gm) || [];
  assert.strictEqual(repMatches.length, 1, 'No debe haber reglas duplicadas de .print-repertoire-banner');

  const grpMatches = baseCss.match(/^\s*\.print-group-card\s*\{/gm) || [];
  assert.strictEqual(grpMatches.length, 1, 'No debe haber reglas duplicadas de .print-group-card');

  // 3. Oración: sin comillas latinas duplicadas (««...»»)
  const prayerHtml = Exports.buildPrayerPrintHtml({
    title: 'Oración',
    gospelEcho: '«Yo soy el camino, la verdad y la vida» (Jn 14, 6)'
  }, { schoolName: 'Colegio Prueba' });
  assert(!prayerHtml.includes('&laquo;«') && !prayerHtml.includes('»&raquo;'), 'buildPrayerPrintHtml no debe duplicar comillas ««');

  // 4. Comunidad: pluralización correcta para 1 grupo / 1 persona
  const commHtml = Exports.buildCommunityPrintHtml(
    [{ name: 'Coro', leader: 'Ana' }],
    [{ name: 'Luis', role: 'Estudiante' }],
    { schoolName: 'Colegio Prueba' }
  );
  assert(commHtml.includes('1 grupo &middot; 1 persona'), 'buildCommunityPrintHtml debe usar singular para 1 grupo y 1 persona');

  // 5. Nota individual: sin fecha redundante en dos formatos si coincide con hoy
  const todayIso = new Date().toISOString().slice(0, 10);
  const todayEs = new Date().toLocaleDateString('es-ES');
  const noteHtml = Exports.buildNotePrintHtml(
    { title: 'Nota', updatedAt: todayIso, body: 'Texto' },
    { schoolName: 'Colegio Prueba', dateFormatted: todayEs }
  );
  assert(!noteHtml.includes(`Generado: ${todayEs} &middot; ${todayIso}`), 'buildNotePrintHtml no debe duplicar la fecha en dos formatos distintos');

  // 6. Finanzas y Asistencia: celdas fecha/tipo protegidas contra corte de palabra
  const finHtml = Finance.buildFinancePrintHtml([
    { date: '2026-12-05', type: 'income', category: 'Colecta Solidaria', activity: 'Navidad', amount: 50000 }
  ], { schoolName: 'Colegio Prueba' });
  assert(finHtml.includes('print-cell-nowrap'), 'buildFinancePrintHtml debe marcar fechas/tipos con print-cell-nowrap');

  const attHtml = Attendance.buildAttendancePrintHtml([
    { date: '2026-12-12', groupName: 'Confirmación', title: 'Sesión 1', records: [{ name: 'Sofía', status: 'present' }] }
  ], { schoolName: 'Colegio Prueba' });
  assert(attHtml.includes('print-cell-nowrap'), 'buildAttendancePrintHtml debe marcar fechas con print-cell-nowrap');

  // 7. Libro del Celebrante: sin emojis en cabecera y sin páginas vacías para secciones sin contenido
  const celebHtml = Projector.buildCelebrantBookHtml({
    title: 'Misa de Prueba',
    type: 'Misa Escolar',
    date: '2027-03-05',
    initialRites: { entranceCommentary: 'Bienvenidos hermanos.' }
  }, { settings: { schoolName: 'Colegio Prueba' }, songs: [] });
  assert(!celebHtml.includes('📜') && !celebHtml.includes('📅'), 'Libro del Celebrante no debe usar emojis en la cabecera');
  assert(celebHtml.includes('I. Ritos Iniciales'), 'Libro del Celebrante debe incluir sección I con contenido');
  assert(!celebHtml.includes('II. Liturgia de la Palabra'), 'Libro del Celebrante no debe generar página vacía para sección II sin contenido');
  assert(!celebHtml.includes('III. Liturgia Eucarística'), 'Libro del Celebrante no debe generar página vacía para sección III sin contenido');

  // 8. main.js maneja EBUSY/EPERM con mensaje claro en español
  const mainSrc = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  assert(mainSrc.includes("err.code === 'EBUSY'") && mainSrc.includes('abierto en otro programa'), 'main.js debe manejar EBUSY al sobrescribir PDFs abiertos');

  console.log('prod-pdf-audit.test.js: OK');
}

run();
