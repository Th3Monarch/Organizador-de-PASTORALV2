/**
 * tests/prod-contentai.test.js
 * Pruebas unitarias y de integración para:
 * 1) web/app/pastoral-docx.js (lectura ZIP central directory, deflate-raw, párrafos, Heading y tablas Markdown)
 * 2) Progreso/cancelación PDF/OCR, límite de 4 adjuntos y fix ERR-LOG-19 ({ url })
 * 3) web/app/pastoral-chat-extract.js (conversión Markdown -> Guión Litúrgico y Oración Matutina)
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..');
const Docx = require(path.join(ROOT, 'web/app/pastoral-docx.js'));
const ChatExtract = require(path.join(ROOT, 'web/app/pastoral-chat-extract.js'));
const BatchImport = require(path.join(ROOT, 'web/app/pastoral-batch-import.js'));

/**
 * Construye un buffer ZIP mínimo válido con entradas comprimidas con zlib.deflateRawSync
 * (opcionalmente usando data descriptor en Local File Header para verificar lectura real del directorio central).
 */
function buildZipBuffer(files, { useDataDescriptor = false } = {}) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8');
    const rawBuf = Buffer.from(file.content, 'utf8');
    const method = file.stored ? 0 : 8;
    const compBuf = file.stored ? rawBuf : zlib.deflateRawSync(rawBuf);
    const flags = useDataDescriptor && method === 8 ? 0x0008 : 0x0000;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4); // version needed
    lfh.writeUInt16LE(flags, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(0, 14); // crc32 omitted in minimal fixture
    lfh.writeUInt32LE(useDataDescriptor ? 0 : compBuf.length, 18);
    lfh.writeUInt32LE(useDataDescriptor ? 0 : rawBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localParts.push(lfh, nameBuf, compBuf);

    let ddLen = 0;
    if (useDataDescriptor && method === 8) {
      const dd = Buffer.alloc(16);
      dd.writeUInt32LE(0x08074b50, 0);
      dd.writeUInt32LE(0, 4);
      dd.writeUInt32LE(compBuf.length, 8);
      dd.writeUInt32LE(rawBuf.length, 12);
      localParts.push(dd);
      ddLen = 16;
    }

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(flags, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0, 14);
    cd.writeUInt32LE(0, 16);
    cd.writeUInt32LE(compBuf.length, 20);
    cd.writeUInt32LE(rawBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);

    cdParts.push(cd, nameBuf);
    offset += 30 + nameBuf.length + compBuf.length + ddLen;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

async function runTests() {
  // 1. Extracción .docx con zlib.deflateRawSync (incluyendo data descriptor, estilos Heading y tablas)
  const sampleStylesXml = `<?xml version="1.0" encoding="UTF-8"?>
    <w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:style w:type="paragraph" w:styleId="Ttulo1"><w:name w:val="heading 1"/></w:style>
    </w:styles>`;

  const sampleDocXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body>
        <w:p>
          <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
          <w:r><w:t>Cronograma Pastoral 2026</w:t></w:r>
        </w:p>
        <w:p>
          <w:pPr><w:pStyle w:val="Heading2"/></w:pPr>
          <w:r><w:t>Primer Semestre</w:t></w:r>
        </w:p>
        <w:p>
          <w:pPr><w:pStyle w:val="Ttulo1"/></w:pPr>
          <w:r><w:t>Actividades &amp; Fechas</w:t></w:r>
        </w:p>
        <w:p>
          <w:r><w:t>Bienvenidos al nuevo año escolar.</w:t></w:r>
          <w:r><w:br/><w:t>Caminamos en la fe.</w:t></w:r>
        </w:p>
        <w:tbl>
          <w:tr>
            <w:tc><w:p><w:r><w:t>Fecha</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>Actividad</w:t></w:r></w:p></w:tc>
          </w:tr>
          <w:tr>
            <w:tc><w:p><w:r><w:t>2026-03-10</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>Misa de Inicio | Capilla</w:t></w:r></w:p></w:tc>
          </w:tr>
        </w:tbl>
        <w:p>
          <w:r><w:delText>Texto borrado</w:delText><w:t>Contacto: pastoral@colegio.cl</w:t></w:r>
        </w:p>
      </w:body>
    </w:document>`;

  const docxBuf = buildZipBuffer([
    { name: '[Content_Types].xml', content: '<Types/>' },
    { name: 'word/styles.xml', content: sampleStylesXml },
    { name: 'word/document.xml', content: sampleDocXml }
  ], { useDataDescriptor: true });

  const extractedDocx = await Docx.extractTextFromDocx(docxBuf, {
    inflate: (bytes) => zlib.inflateRawSync(Buffer.from(bytes))
  });

  assert(extractedDocx.includes('# Cronograma Pastoral 2026'), 'Heading1 debe convertirse a #');
  assert(extractedDocx.includes('## Primer Semestre'), 'Heading2 debe convertirse a ##');
  assert(extractedDocx.includes('# Actividades & Fechas'), 'Estilo mapeado en styles.xml + entidad XML debe convertirse');
  assert(extractedDocx.includes('Bienvenidos al nuevo año escolar.\nCaminamos en la fe.'), 'Párrafos y saltos deben preservarse');
  assert(extractedDocx.includes('| Fecha | Actividad |\n| --- | --- |\n| 2026-03-10 | Misa de Inicio \\| Capilla |'), 'Tabla debe convertirse a tabla Markdown');
  assert(!extractedDocx.includes('Texto borrado') && extractedDocx.includes('Contacto: pastoral@colegio.cl'), 'Debe ignorar w:delText');

  // Verificar también con DecompressionStream nativo de Node (si está disponible)
  if (typeof DecompressionStream === 'function') {
    const extractedNative = await Docx.extractTextFromDocx(new Uint8Array(docxBuf));
    assert.strictEqual(extractedNative, extractedDocx, 'DecompressionStream("deflate-raw") debe producir el mismo resultado');
  }

  // Verificar mensaje claro cuando no hay DecompressionStream ni inflate
  const origDS = global.DecompressionStream;
  try {
    global.DecompressionStream = undefined;
    let dsError = null;
    try {
      await Docx.inflateRawBytes(new Uint8Array([1, 2, 3]));
    } catch (e) {
      dsError = e;
    }
    assert(dsError && /DecompressionStream/i.test(dsError.message), 'Debe lanzar mensaje claro sin DecompressionStream');
  } finally {
    global.DecompressionStream = origDS;
  }

  // Verificar error si falta word/document.xml
  const badZip = buildZipBuffer([{ name: 'otro.txt', content: 'hola' }]);
  let missingDocErr = null;
  try {
    await Docx.extractTextFromDocx(badZip, { inflate: (b) => zlib.inflateRawSync(Buffer.from(b)) });
  } catch (e) {
    missingDocErr = e;
  }
  assert(missingDocErr && missingDocErr.message.includes('word/document.xml'), 'Debe reportar falta de word/document.xml');

  // 2. Parser Chat -> Guión Litúrgico
  const scriptMarkdown = `
# Guión Litúrgico: Misa de Inicio Escolar
**Tema:** «Caminando juntos en la luz de Cristo»
**Curso:** 7° Básico
**Celebrante:** P. Andrés Silva

## 1. Monición de entrada
Bienvenidos queridos estudiantes y docentes a esta eucaristía de inicio de año.
Canto de entrada: Vienen con Alegría

## 2. Acto penitencial
Por las veces que no fuimos solidarios: Señor, ten piedad.

## 3. Primera lectura
Colosenses 3, 12-17: Revístanse de compasión y humildad.

## 4. Salmo
Salmo 22: El Señor es mi pastor, nada me falta.

## 5. Evangelio
Mateo 5, 13-16: Ustedes son la sal de la tierra y la luz del mundo.

## 6. Homilía
- Vivir la fraternidad en cada sala de clases.
- Cuidar al compañero nuevo.

## 7. Peticiones
Respuesta: Escúchanos, Señor.
1. Por la Iglesia y el Papa, para que sigan guiando con esperanza.
2. Por nuestros profesores y familias. (R: Te lo pedimos, Señor.)

## 8. Ofrendas
Presentamos con alegría estos signos escolares:
- **Pan y Vino:** Cuerpo y sangre de Cristo.
- **Cuadernos y Libros** — Nuestro esfuerzo diario de estudio.
Canto de ofertorio: Saber que Vendrás

## 9. Comunión
Nos acercamos en silencio y recogimiento a recibir a Jesús.
Canto de comunión: Pescador de Hombres

## 10. Acción de gracias
Gracias Señor por reunirnos como comunidad educativa. Amén.
Canto de salida: Santa María del Camino
  `.trim();

  const parsedScript = ChatExtract.extractLiturgicalScriptFromMarkdown(scriptMarkdown);
  assert.strictEqual(parsedScript.title, 'Misa de Inicio Escolar');
  assert.strictEqual(parsedScript.theme, 'Caminando juntos en la luz de Cristo');
  assert.strictEqual(parsedScript.course, '7° Básico');
  assert.strictEqual(parsedScript.celebrant, 'P. Andrés Silva');
  assert(parsedScript.initialRites.entranceCommentary.includes('Bienvenidos queridos estudiantes'));
  assert.strictEqual(parsedScript.initialRites.entranceSong, 'Vienen con Alegría');
  assert(parsedScript.initialRites.penitentialAct.includes('Señor, ten piedad'));
  assert(parsedScript.wordLiturgy.firstReading.includes('Colosenses 3, 12-17'));
  assert(parsedScript.wordLiturgy.psalm.includes('Salmo 22'));
  assert(parsedScript.wordLiturgy.gospel.includes('Mateo 5, 13-16'));
  assert(parsedScript.wordLiturgy.homilyNotes.includes('Vivir la fraternidad'));
  assert.strictEqual(parsedScript.petitions.length, 2);
  assert.strictEqual(parsedScript.petitions[0].response, 'Escúchanos, Señor.');
  assert.strictEqual(parsedScript.petitions[1].intention, 'Por nuestros profesores y familias.');
  assert.strictEqual(parsedScript.petitions[1].response, 'Te lo pedimos, Señor.');
  assert(parsedScript.offertory.offertoryCommentary.includes('signos escolares'));
  assert.strictEqual(parsedScript.offertory.offerings.length, 2);
  assert.deepStrictEqual(parsedScript.offertory.offerings[0], { item: 'Pan y Vino', meaning: 'Cuerpo y sangre de Cristo.' });
  assert.deepStrictEqual(parsedScript.offertory.offerings[1], { item: 'Cuadernos y Libros', meaning: 'Nuestro esfuerzo diario de estudio.' });
  assert.strictEqual(parsedScript.offertory.offertorySong, 'Saber que Vendrás');
  assert(parsedScript.communion.communionCommentary.includes('recogimiento'));
  assert.strictEqual(parsedScript.communion.communionSong, 'Pescador de Hombres');
  assert(parsedScript.concludingRites.thanksgivingPrayer.includes('comunidad educativa'));
  assert.strictEqual(parsedScript.concludingRites.recessionalSong, 'Santa María del Camino');

  // 3. Parser Chat -> Oración Matutina
  const prayerMarkdown = `
# Oración de la Mañana: Sembradores de Paz

En el nombre del Padre, y del Hijo y del Espíritu Santo. Amén.

## Palabra de hoy
> «Felices los que trabajan por la paz» (Mt 5, 9)

## Reflexión
Hoy iniciamos nuestra jornada escolar abriendo el corazón al diálogo.

Que cada palabra en el recreo construya amistad y respeto.

## Peticiones
- Por la paz en nuestros hogares y colegio.
- Por quienes atraviesan momentos difíciles.

## Cierre
Señor Jesús, quédate con nosotros hoy y siempre. Amén.
  `.trim();

  const parsedPrayer = ChatExtract.extractMorningPrayerFromMarkdown(prayerMarkdown);
  assert.strictEqual(parsedPrayer.title, 'Oración de la Mañana: Sembradores de Paz');
  assert.strictEqual(parsedPrayer.signOfCross, 'En el nombre del Padre, y del Hijo y del Espíritu Santo. Amén.');
  assert(parsedPrayer.gospelEcho.includes('Felices los que trabajan por la paz'));
  assert(parsedPrayer.reflection.includes('diálogo') && parsedPrayer.reflection.includes('\n\n'));
  assert.deepStrictEqual(parsedPrayer.petitions, [
    'Por la paz en nuestros hogares y colegio.',
    'Por quienes atraviesan momentos difíciles.'
  ]);
  assert(parsedPrayer.closing.includes('quédate con nosotros'));

  // 4. Progreso y cancelación en renderPdfPagesAsImages
  const progressLog = [];
  const abortCtrl = new AbortController();
  const mockPdfDoc = {
    numPages: 3,
    async getPage(n) {
      return {
        getViewport: () => ({ width: 100, height: 100 }),
        render: () => ({
          promise: Promise.resolve().then(() => {
            if (n === 2) abortCtrl.abort();
          })
        })
      };
    }
  };
  const origDoc = global.document;
  global.document = {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({}),
      toDataURL: () => 'data:image/jpeg;base64,MOCK'
    })
  };
  try {
    let cancelErr = null;
    try {
      await BatchImport.renderPdfPagesAsImages(new ArrayBuffer(0), mockPdfDoc, {
        maxPages: 4,
        signal: abortCtrl.signal,
        onProgress: (p, t) => progressLog.push(`${p}/${t}`)
      });
    } catch (e) {
      cancelErr = e;
    }
    assert(cancelErr && cancelErr.name === 'AbortError', 'renderPdfPagesAsImages debe abortar con AbortError al cancelar');
    assert.deepStrictEqual(progressLog, ['1/3', '2/3'], 'onProgress debe reportar página X de N antes de abortar');
  } finally {
    if (origDoc === undefined) delete global.document;
    else global.document = origDoc;
  }

  // 5. Verificaciones estructurales en web/app (ERR-LOG-19, límite 4, progreso, botones, CSP, sw.js, sin lookbehind)
  const appJs = fs.readFileSync(path.join(ROOT, 'web/app/app-core.js'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(ROOT, 'web/app/index.html'), 'utf8');
  const swJs = fs.readFileSync(path.join(ROOT, 'web/app/sw.js'), 'utf8');
  const docxSrc = fs.readFileSync(path.join(ROOT, 'web/app/pastoral-docx.js'), 'utf8');
  const extractSrc = fs.readFileSync(path.join(ROOT, 'web/app/pastoral-chat-extract.js'), 'utf8');

  assert(!/\(\?<[=!]/.test(docxSrc), 'pastoral-docx.js no debe usar regex lookbehind (Safari iOS)');
  assert(!/\(\?<[=!]/.test(extractSrc), 'pastoral-chat-extract.js no debe usar regex lookbehind (Safari iOS)');

  assert(indexHtml.includes('.docx') && indexHtml.includes('pastoral-docx.js?v=2.7.0') && indexHtml.includes('pastoral-chat-extract.js?v=2.7.0'), 'index.html debe aceptar .docx y cargar los scripts nuevos');
  assert(swJs.includes('./pastoral-docx.js?v=2.7.0') && swJs.includes('./pastoral-chat-extract.js?v=2.7.0'), 'sw.js debe precachear los scripts nuevos');

  // Fix ERR-LOG-19: el flujo OCR debe guardar { url: img.dataUrl } y NO { dataUrl: img.dataUrl }
  assert(!/currentChatImages\.push\(\{[\s\S]{0,160}\bdataUrl\s*:\s*img\.dataUrl/.test(appJs), 'OCR no debe usar propiedad dataUrl (bug ERR-LOG-19)');
  assert(/currentChatImages\.push\(\{[\s\S]{0,120}\burl\s*:\s*img\.dataUrl/.test(appJs), 'OCR debe usar la forma { url: img.dataUrl }');

  assert(appJs.includes('Procesando página ${currentPage} de ${totalPages}'), 'Debe mostrar "Procesando página X de N"');
  assert(appJs.includes('Crear Guión Litúrgico') && appJs.includes('Usar como Oración'), 'Mensajes del asistente deben incluir ambos botones');
  assert(appJs.includes('PastoralDocx.extractTextFromDocx'), 'app.js debe conectar PastoralDocx al flujo de adjuntos');

  console.log('prod-contentai.test.js: todas las aserciones pasaron.');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
