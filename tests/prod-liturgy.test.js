const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const Lit = require(path.join(ROOT, 'renderer/liturgical.js'));
const Exp = require(path.join(ROOT, 'renderer/pastoral-exports.js'));
const Tmpl = require(path.join(ROOT, 'liturgical-templates.js'));

// 1. Paridad exacta de módulos modificados
assert.strictEqual(
  fs.readFileSync(path.join(ROOT, 'renderer/liturgical.js'), 'utf8'),
  fs.readFileSync(path.join(ROOT, 'web/app/liturgical.js'), 'utf8'),
  'liturgical.js debe ser byte-idéntico entre renderer/ y web/app/'
);
assert.strictEqual(
  fs.readFileSync(path.join(ROOT, 'renderer/pastoral-exports.js'), 'utf8'),
  fs.readFileSync(path.join(ROOT, 'web/app/pastoral-exports.js'), 'utf8'),
  'pastoral-exports.js debe ser byte-idéntico entre renderer/ y web/app/'
);
assert.strictEqual(
  fs.readFileSync(path.join(ROOT, 'liturgical-templates.js'), 'utf8'),
  fs.readFileSync(path.join(ROOT, 'web/app/liturgical-templates.js'), 'utf8'),
  'liturgical-templates.js debe ser byte-idéntico entre raíz y web/app/'
);

// 2. ERR-LOG-29: 29 al 31 de diciembre no deben devolver null ni upcoming null
for (const day of [29, 30, 31]) {
  const info = Lit.getLiturgicalInfo(new Date(2026, 11, day));
  assert(info && typeof info === 'object', `29-31 dic (${day}) no debe devolver null`);
  assert.strictEqual(info.season, 'Tiempo de Navidad');
  assert(info.celebration && info.celebration.length > 0, `29-31 dic (${day}) debe tener celebration`);
  assert(info.upcoming && info.upcoming.name, `29-31 dic (${day}) debe devolver próxima celebración`);
  assert.strictEqual(info.upcoming.daysLeft, 32 - day);
}

// 3. ERR-LOG-29: precedencia del Triduo Pascual no invertida cuando coincide con fiesta fija (25 marzo = Anunciación)
// 2027-03-25 es Jueves Santo; 2016-03-25 fue Viernes Santo
const holyThursday2027 = Lit.getLiturgicalInfo(new Date(2027, 2, 25));
assert(holyThursday2027.celebration.includes('Jueves Santo'), 'Jueves Santo debe vencer a la Anunciación del 25 de marzo');
assert.strictEqual(holyThursday2027.season, 'Triduo Pascual');

const goodFriday2016 = Lit.getLiturgicalInfo(new Date(2016, 2, 25));
assert(goodFriday2016.celebration.includes('Viernes Santo'), 'Viernes Santo debe vencer a la Anunciación del 25 de marzo');
assert.strictEqual(goodFriday2016.color, 'Rojo');

// 4. Celebraciones propias del colegio y precedencia litúrgica
const customCelebrations = [
  // Domingo de Tiempo Ordinario: 2026-07-12
  { month: 7, day: 12, name: 'Aniversario Patronal del Colegio', rank: 'solemnidad', color: 'Blanco' },
  // Domingo de Tiempo Ordinario: 2026-07-19 (fiesta no vence a domingo TO)
  { month: 7, day: 19, name: 'Fiesta Menor Colegio', rank: 'fiesta', color: 'Rojo' },
  // Feria de Tiempo Ordinario: 2026-07-14
  { month: 7, day: 14, name: 'Memoria del Fundador', rank: 'memoria', color: 'Blanco' },
  // 1er Domingo de Adviento: 2026-11-29 (solemnidad propia NO vence)
  { month: 11, day: 29, name: 'Solemnidad Propia en Adviento', rank: 'solemnidad', color: 'Blanco' },
  // Domingo de Cuaresma: 2026-03-01 (solemnidad propia NO vence)
  { month: 3, day: 1, name: 'Solemnidad Propia en Cuaresma', rank: 'solemnidad', color: 'Blanco' },
  // Domingo de Pascua (3er domingo): 2026-04-19 (solemnidad propia NO vence)
  { month: 4, day: 19, name: 'Solemnidad Propia en Pascua', rank: 'solemnidad', color: 'Blanco' },
  // Martes Santo: 2026-03-31 (Semana Santa NO se vence)
  { month: 3, day: 31, name: 'Solemnidad Propia en Semana Santa', rank: 'solemnidad', color: 'Blanco' },
  // Viernes Santo: 2026-04-03 (Triduo Pascual NO se vence)
  { month: 4, day: 3, name: 'Solemnidad Propia en Triduo', rank: 'solemnidad', color: 'Blanco' }
];

const solOverOrdSun = Lit.getLiturgicalInfo(new Date(2026, 6, 12), { customCelebrations });
assert.strictEqual(solOverOrdSun.celebration, 'Aniversario Patronal del Colegio');
assert.strictEqual(solOverOrdSun.isCustom, true);

const fiestaUnderOrdSun = Lit.getLiturgicalInfo(new Date(2026, 6, 19), { customCelebrations });
assert.strictEqual(fiestaUnderOrdSun.celebration, 'Domingo del Tiempo Ordinario');
assert.strictEqual(fiestaUnderOrdSun.isCustom, false);

const memOverFeria = Lit.getLiturgicalInfo(new Date(2026, 6, 14), { customCelebrations });
assert.strictEqual(memOverFeria.celebration, 'Memoria del Fundador');
assert.strictEqual(memOverFeria.isCustom, true);

const solUnderAdvent = Lit.getLiturgicalInfo(new Date(2026, 10, 29), { customCelebrations });
assert(solUnderAdvent.celebration.includes('Adviento'), 'Solemnidad propia no debe vencer al Domingo de Adviento');
assert.strictEqual(solUnderAdvent.isCustom, false);

const solUnderLent = Lit.getLiturgicalInfo(new Date(2026, 2, 1), { customCelebrations });
assert.strictEqual(solUnderLent.celebration, 'Domingo de Cuaresma');
assert.strictEqual(solUnderLent.isCustom, false);

const solUnderEaster = Lit.getLiturgicalInfo(new Date(2026, 3, 19), { customCelebrations });
assert.strictEqual(solUnderEaster.celebration, 'Domingo de Pascua');
assert.strictEqual(solUnderEaster.isCustom, false);

const solUnderHolyWeek = Lit.getLiturgicalInfo(new Date(2026, 2, 31), { customCelebrations });
assert.strictEqual(solUnderHolyWeek.celebration, 'Martes Santo');
assert.strictEqual(solUnderHolyWeek.isCustom, false);

const solUnderTriduum = Lit.getLiturgicalInfo(new Date(2026, 3, 3), { customCelebrations });
assert(solUnderTriduum.celebration.includes('Viernes Santo'));
assert.strictEqual(solUnderTriduum.isCustom, false);

// 5. ICS sin tzid mantiene formato flotante; con tzid genera VTIMEZONE, TZID y UNTIL en Z
const sampleEvents = [
  {
    id: 'ev_misa',
    title: 'Misa Escolar',
    date: '2026-10-15',
    time: '09:00',
    endTime: '10:30',
    repeat: 'monthly',
    repeatUntil: '2027-06-30'
  },
  {
    id: 'ev_retiro',
    title: 'Retiro Todo el Día',
    date: '2026-10-20',
    repeat: 'weekly',
    repeatUntil: '2026-11-30'
  }
];

const floatingRes = Exp.buildIcsResult(sampleEvents, { dtStamp: '20260101T000000Z' });
const floatingUnfolded = floatingRes.ics.replace(/\r\n /g, '');
assert(!floatingUnfolded.includes('BEGIN:VTIMEZONE'), 'Sin tzid no debe generar VTIMEZONE');
assert(floatingUnfolded.includes('DTSTART:20261015T090000\r\n'));
assert(floatingUnfolded.includes('UNTIL=20270630T235959\r\n'));

// Zona sin horario de verano: America/Caracas (UTC-4 todo el año)
const caracasRes = Exp.buildIcsResult(sampleEvents, {
  tzid: 'America/Caracas',
  dtStamp: '20260101T000000Z'
});
const caracasUnfolded = caracasRes.ics.replace(/\r\n /g, '');
assert(caracasUnfolded.includes('BEGIN:VTIMEZONE\r\nTZID:America/Caracas\r\n'));
assert(caracasUnfolded.includes('BEGIN:STANDARD\r\n'));
assert(!caracasUnfolded.includes('BEGIN:DAYLIGHT\r\n'), 'America/Caracas no tiene horario de verano');
assert(caracasUnfolded.includes('TZOFFSETFROM:-0400\r\nTZOFFSETTO:-0400\r\n'));
assert(caracasUnfolded.includes('DTSTART;TZID=America/Caracas:20261015T090000\r\n'));
assert(caracasUnfolded.includes('DTEND;TZID=America/Caracas:20261015T103000\r\n'));
assert(caracasUnfolded.includes('RRULE:FREQ=MONTHLY;UNTIL=20270701T035959Z\r\n'), 'UNTIL con TZID debe convertirse a UTC con Z');
assert(caracasUnfolded.includes('DTSTART;VALUE=DATE:20261020\r\nDTEND;VALUE=DATE:20261021\r\n'), 'Evento día completo no cambia');
assert(caracasUnfolded.includes('RRULE:FREQ=WEEKLY;UNTIL=20261130\r\n'), 'UNTIL de día completo no lleva Z');

// Zona con horario de verano: America/New_York
const nyRes = Exp.buildIcsResult(sampleEvents, {
  tzid: 'America/New_York',
  dtStamp: '20260101T000000Z'
});
const nyUnfolded = nyRes.ics.replace(/\r\n /g, '');
assert(nyUnfolded.includes('BEGIN:VTIMEZONE\r\nTZID:America/New_York\r\n'));
assert(nyUnfolded.includes('BEGIN:DAYLIGHT\r\nDTSTART:20260308T020000\r\nTZOFFSETFROM:-0500\r\nTZOFFSETTO:-0400\r\n'));
assert(nyUnfolded.includes('BEGIN:STANDARD\r\nDTSTART:20261101T020000\r\nTZOFFSETFROM:-0400\r\nTZOFFSETTO:-0500\r\n'));
assert(nyUnfolded.includes('DTSTART;TZID=America/New_York:20261015T090000\r\n'));
assert(/RRULE:FREQ=MONTHLY;UNTIL=\d{8}T\d{6}Z\r\n/.test(nyUnfolded));

// Verificar límite de 75 bytes UTF-8 por línea
nyRes.ics.split('\r\n').forEach((line, i) => {
  assert(Buffer.byteLength(line, 'utf8') <= 75, `Línea ${i + 1} supera 75 bytes`);
});

// 6. Plantillas propias: validación de esquema, import/export JSON y escape HTML anti-XSS
const badJson = Tmpl.parseImportedTemplatesJson('{not json');
assert.strictEqual(badJson.ok, false);

const badSchema = Tmpl.parseImportedTemplatesJson(JSON.stringify({ schema: 'otro-esquema', templates: [] }));
assert.strictEqual(badSchema.ok, false);

const missingTitle = Tmpl.parseImportedTemplatesJson(JSON.stringify({ templates: [{ theme: 'sin título' }] }));
assert.strictEqual(missingTitle.ok, false);

const xssTemplatesPayload = Tmpl.exportTemplatesJson([
  {
    id: 'custom-tmpl-xss',
    title: '<script>alert("xss")</script> Misa Patronal',
    type: 'Misa <img src=x onerror=alert(1)>',
    theme: '" onclick="alert(2)"',
    initialRites: { entranceSong: '<svg onload=alert(3)>Vienen' },
    petitions: [{ intention: 'Por la paz', response: 'Te lo pedimos, Señor.' }],
    offertory: { offerings: [{ item: 'Cirio', meaning: 'Luz' }] }
  }
], { schoolName: 'Colegio Prueba' });

const imported = Tmpl.parseImportedTemplatesJson(xssTemplatesPayload);
assert.strictEqual(imported.ok, true);
assert.strictEqual(imported.templates.length, 1);

const cardHtml = Tmpl.renderTemplateCardHtml(imported.templates[0], { isCustom: true, index: 0 });
assert(!cardHtml.includes('<script>'), 'El HTML renderizado no debe contener <script> sin escapar');
assert(!cardHtml.includes('<img '), 'El HTML renderizado no debe contener <img sin escapar');
assert(!cardHtml.includes('<svg '), 'El HTML renderizado no debe contener <svg sin escapar');
assert(!cardHtml.includes('" onclick="'), 'El HTML renderizado no debe permitir inyección de atributos');
assert(cardHtml.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'));
assert(cardHtml.includes('&lt;img src=x onerror=alert(1)&gt;'));

// 7. Verificación de integración en web/app/app.js y web/app/styles.css
const appSrc = fs.readFileSync(path.join(ROOT, 'web/app/app-core.js'), 'utf8');
assert(appSrc.includes('customCelebrations: getCustomCelebrations()'), 'app.js debe pasar customCelebrations a getLiturgicalInfo');
assert(appSrc.includes('resolvedOptions().timeZone'), 'app.js debe pasar tzid del navegador al exportar .ics');
assert(appSrc.includes('script-editor-save-template-btn'), 'app.js debe conectar Guardar como plantilla');

const cssSrc = fs.readFileSync(path.join(ROOT, 'web/app/styles-base.css'), 'utf8');
assert(cssSrc.includes('/* === liturgy === */'), 'styles.css debe incluir sección /* === liturgy === */');

console.log('OK: prod-liturgy.test.js pasó todas las aserciones');
