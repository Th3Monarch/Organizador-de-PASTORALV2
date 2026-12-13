/**
 * tests/prod-ai.test.js
 * Pruebas unitarias y de integración para:
 * - ERR-LOG-20: Filtrado de bloques thought: true de Gemini 2.5
 * - ERR-LOG-21: Llamada de síntesis al alcanzar MAX_TOOL_STEPS y acumulación tool_calls OpenRouter sin colisión
 * - ERR-LOG-23: findEntity con tildes/mayúsculas, create/edit_liturgical_script preservando homilyNotes y get_daily_gospel_and_saint fallback
 * - ERR-LOG-24: Higiene de parámetros entre openrouter/free y Gemini
 * - ERR-LOG-27: Edge cases de markdown.js, pastoral-undo.js y pastoral-batch-import.js + paridad y cero lookbehinds
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const cloudManager = require(path.join(ROOT, 'cloud-manager.js'));
const Markdown = require(path.join(ROOT, 'renderer/markdown.js'));
const Undo = require(path.join(ROOT, 'renderer/pastoral-undo.js'));
const BatchImport = require(path.join(ROOT, 'renderer/pastoral-batch-import.js'));

function makeSseResponse(events, ok = true, status = 200) {
  const encoder = new TextEncoder();
  const chunks = events.map(ev => encoder.encode(typeof ev === 'string' ? ev : `data: ${JSON.stringify(ev)}\n\n`));
  let idx = 0;
  return {
    ok,
    status,
    body: {
      getReader() {
        return {
          async read() {
            if (idx >= chunks.length) return { done: true, value: undefined };
            return { done: false, value: chunks[idx++] };
          }
        };
      }
    },
    async text() {
      return '';
    },
    async json() {
      return {};
    }
  };
}

async function runTests() {
  // 1. ERR-LOG-20: Filtrado de bloques part.thought === true en Gemini 2.5
  {
    const visibleText = cloudManager.extractGeminiVisibleText({
      candidates: [{
        content: {
          parts: [
            { thought: true, text: 'Internal reasoning that must not leak' },
            { text: 'Paz y bien, ' },
            { text: 'hermano.' }
          ]
        }
      }]
    });
    assert.strictEqual(visibleText, 'Paz y bien, hermano.', 'extractGeminiVisibleText debe filtrar thought: true');

    const origFetch = global.fetch;
    const chunks = [];
    const statuses = [];
    const thoughts = [];
    global.fetch = async () => makeSseResponse([
      { candidates: [{ content: { parts: [{ thought: true, text: 'Let me think step by step...' }] } }] },
      { candidates: [{ content: { parts: [{ thought: true, text: ' Still thinking.' }, { text: 'Hola, ' }] } }] },
      { candidates: [{ content: { parts: [{ text: 'bendiciones.' }] } }] }
    ]);
    try {
      const res = await cloudManager.streamChatGemini({
        apiKey: 'AIzaTestKey123',
        model: 'gemini-2.5-flash',
        messages: [{ role: 'user', content: 'Salúdame' }],
        onChunk: (c) => chunks.push(c),
        onStatus: (s) => statuses.push(s),
        onThought: (t) => thoughts.push(t)
      });
      assert.strictEqual(chunks.join(''), 'Hola, bendiciones.', 'onChunk no debe recibir bloques thought: true');
      assert.strictEqual(res.content, 'Hola, bendiciones.', 'content final debe excluir bloques thought: true');
      assert(res.thought && res.thought.includes('Let me think step by step'), 'thought debe quedar disponible por separado');
      assert.strictEqual(thoughts.join(''), 'Let me think step by step... Still thinking.');
      assert(statuses.includes('Reflexionando...'), 'Pensamientos deben canalizarse al estado');
    } finally {
      global.fetch = origFetch;
    }
  }

  // 2. ERR-LOG-21 (a): Síntesis final sin herramientas al alcanzar MAX_TOOL_STEPS (Gemini y OpenRouter)
  {
    const origFetch = global.fetch;
    const payloads = [];
    let callNum = 0;
    global.fetch = async (_url, opts) => {
      callNum++;
      payloads.push(JSON.parse(opts.body));
      if (callNum <= 6) {
        return makeSseResponse([
          {
            candidates: [{
              content: {
                parts: [{ functionCall: { name: 'create_note', args: { title: `Nota ${callNum}`, body: 'Contenido' } } }]
              }
            }]
          }
        ]);
      }
      return makeSseResponse([
        { candidates: [{ content: { parts: [{ thought: true, text: 'Summarizing 6 notes' }, { text: 'Resumen final: registré las 6 notas solicitadas.' }] } }] }
      ]);
    };
    try {
      const statuses = [];
      const chunks = [];
      const res = await cloudManager.streamChatGemini({
        apiKey: 'AIzaTestKey123',
        model: 'gemini-2.5-flash',
        messages: [{ role: 'user', content: 'Crea 6 notas' }],
        maxToolSteps: 6,
        onChunk: (c) => chunks.push(c),
        onStatus: (s) => statuses.push(s),
        onToolExecute: async (name, args) => `Creada ${name}: ${args.title}`
      });
      assert.strictEqual(callNum, 7, 'Gemini debe realizar 6 pasos de tools + 1 llamada de síntesis');
      assert.strictEqual(payloads[6].tools, undefined, 'La llamada de síntesis Gemini no debe incluir tools');
      assert(statuses.includes('Sintetizando resumen final...'), 'Debe reportar estado de síntesis');
      assert(res.content.includes('Resumen final: registré las 6 notas solicitadas.'));
      assert(chunks.join('').includes('Resumen final'));
    } finally {
      global.fetch = origFetch;
    }

    // OpenRouter MAX_TOOL_STEPS synthesis
    const orPayloads = [];
    let orCall = 0;
    global.fetch = async (_url, opts) => {
      orCall++;
      orPayloads.push(JSON.parse(opts.body));
      if (orCall <= 6) {
        return makeSseResponse([
          { choices: [{ delta: { tool_calls: [{ index: 0, id: `call_${orCall}`, function: { name: 'create_task', arguments: `{"title":"Tarea ${orCall}"}` } }] } }] },
          'data: [DONE]\n\n'
        ]);
      }
      return makeSseResponse([
        { choices: [{ delta: { content: 'Síntesis OpenRouter: las 6 tareas fueron creadas.' } }] },
        'data: [DONE]\n\n'
      ]);
    };
    try {
      const chunks = [];
      const res = await cloudManager.streamChatOpenRouter({
        apiKey: 'sk-or-test',
        model: 'openrouter/free',
        messages: [{ role: 'user', content: 'Crea 6 tareas' }],
        maxToolSteps: 6,
        onChunk: (c) => chunks.push(c),
        onToolExecute: async (_n, a) => `OK ${a.title}`
      });
      assert.strictEqual(orCall, 7, 'OpenRouter debe realizar 6 pasos de tools + 1 llamada de síntesis');
      assert.strictEqual(orPayloads[6].tools, undefined, 'Síntesis OpenRouter no debe enviar tools');
      assert.strictEqual(orPayloads[6].tool_choice, undefined, 'Síntesis OpenRouter no debe enviar tool_choice');
      assert(res.content.includes('Síntesis OpenRouter'));
    } finally {
      global.fetch = origFetch;
    }
  }

  // 3. ERR-LOG-21 (b): Streaming tool_calls OpenRouter sin colisión por index + id
  {
    const origFetch = global.fetch;
    let step = 0;
    const executedTools = [];
    global.fetch = async () => {
      step++;
      if (step === 1) {
        return makeSseResponse([
          { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_alpha', function: { name: 'create_note', arguments: '{"title":' } }] } }] },
          { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'create_note', arguments: '"Nota Uno","body":"Texto"}' } }] } }] },
          { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_beta', function: { name: 'create_task', arguments: '{"title":"Ta' } }] } }] },
          { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'rea Dos"}' } }] } }] },
          { choices: [{ delta: { tool_calls: [{ id: 'call_gamma', function: { name: 'create_group', arguments: '{"name":"Coro"}' } }] } }] },
          'data: [DONE]\n\n'
        ]);
      }
      return makeSseResponse([
        { choices: [{ delta: { content: 'Todo registrado sin colisiones.' } }] },
        'data: [DONE]\n\n'
      ]);
    };
    try {
      const res = await cloudManager.streamChatOpenRouter({
        apiKey: 'sk-or-test',
        model: 'minimax/minimax-m3.1-flash:free',
        messages: [{ role: 'user', content: 'Crea nota, tarea y grupo' }],
        onToolExecute: async (name, args) => {
          executedTools.push({ name, args });
          return 'OK';
        }
      });
      assert.strictEqual(executedTools.length, 3, 'Deben ejecutarse los 3 tool calls sin colisión');
      assert.deepStrictEqual(executedTools[0], { name: 'create_note', args: { title: 'Nota Uno', body: 'Texto' } });
      assert.deepStrictEqual(executedTools[1], { name: 'create_task', args: { title: 'Tarea Dos' } });
      assert.deepStrictEqual(executedTools[2], { name: 'create_group', args: { name: 'Coro' } });
      assert.strictEqual(res.content, 'Todo registrado sin colisiones.');
    } finally {
      global.fetch = origFetch;
    }
  }

  // 4. ERR-LOG-23: findEntity tolerante a tildes/mayúsculas, create/edit_liturgical_script y get_daily_gospel_and_saint
  {
    const records = [
      { id: 'scr_1', title: 'Misa de Acción de Gracias' },
      { id: 'per_1', name: 'José María Ñuñoa' }
    ];
    assert.strictEqual(cloudManager.findEntity(records, null, 'title', 'accion de gracias').item.id, 'scr_1');
    assert.strictEqual(cloudManager.findEntity(records, null, 'name', 'JOSE   MARIA nunoa').item.id, 'per_1');
    assert.strictEqual(cloudManager.findEntity(records, 'scr_1', 'title', 'otra cosa').item.id, 'scr_1');

    // Schemas deben incluir homilyNotes
    const createDef = cloudManager.TOOLS_DEFINITIONS.find(t => t.function.name === 'create_liturgical_script');
    const editDef = cloudManager.TOOLS_DEFINITIONS.find(t => t.function.name === 'edit_liturgical_script');
    assert(createDef.function.parameters.properties.homilyNotes, 'create_liturgical_script debe declarar homilyNotes');
    assert(editDef.function.parameters.properties.homilyNotes, 'edit_liturgical_script debe declarar homilyNotes');
    assert(editDef.function.parameters.properties.petitions, 'edit_liturgical_script debe declarar petitions');

    // create_liturgical_script preserva homilyNotes
    const built = cloudManager.buildLiturgicalScript({
      title: 'Misa Inicio de Año',
      date: '15/03/2026',
      entranceSong: 'Vienen con Alegría',
      homilyNotes: 'Enfatizar la alegría del reencuentro escolar.'
    }, 'scr_test');
    assert.strictEqual(built.date, '2026-03-15');
    assert.strictEqual(built.wordLiturgy.homilyNotes, 'Enfatizar la alegría del reencuentro escolar.');

    // edit_liturgical_script preserva homilyNotes y subcampos existentes cuando llegan vacíos
    cloudManager.mergeLiturgicalScriptEdit(built, {
      gospel: 'Mateo 5, 13-16',
      entranceSong: '',
      homilyNotes: '   ',
      celebrant: ''
    });
    assert.strictEqual(built.wordLiturgy.gospel, 'Mateo 5, 13-16');
    assert.strictEqual(built.wordLiturgy.homilyNotes, 'Enfatizar la alegría del reencuentro escolar.', 'No debe sobrescribir homilyNotes con vacío');
    assert.strictEqual(built.initialRites.entranceSong, 'Vienen con Alegría', 'No debe sobrescribir entranceSong existente con ""');

    // Explicit non-empty homilyNotes sí actualiza
    cloudManager.mergeLiturgicalScriptEdit(built, { homilyNotes: 'Nueva guía de homilía.' });
    assert.strictEqual(built.wordLiturgy.homilyNotes, 'Nueva guía de homilía.');

    // get_daily_gospel_and_saint fallback limpio
    const fbOut = cloudManager.formatDailyGospelAndSaint({
      readingsRes: null,
      saintRes: null,
      readingsError: new Error('Timeout 10s'),
      saintError: new Error('Sin red'),
      fallbackInfo: {
        liturgicalSeason: 'Tiempo Pascual',
        celebration: 'Santo Domingo de Guzmán',
        verseOfTheDay: '«La verdad los hará libres»'
      }
    });
    assert(fbOut.includes('Tiempo Pascual') && fbOut.includes('Santo Domingo de Guzmán'));
    assert(!fbOut.includes('undefined') && !fbOut.includes('null'));
  }

  // 5. ERR-LOG-24: Higiene de parámetros entre openrouter/free y Gemini
  {
    assert.strictEqual(cloudManager.normalizeGeminiModel('openrouter/free'), 'gemini-2.5-flash');
    assert.strictEqual(cloudManager.normalizeGeminiModel('minimax/minimax-m3.1-flash:free'), 'gemini-2.5-flash');
    assert.strictEqual(cloudManager.normalizeGeminiModel('models/gemini-2.5-pro'), 'gemini-2.5-pro');

    assert.strictEqual(cloudManager.normalizeOpenRouterModel('gemini-2.5-flash', true), 'openrouter/free');
    assert.strictEqual(cloudManager.normalizeOpenRouterModel('models/gemini-2.5-pro', true), 'openrouter/free');
    assert.strictEqual(cloudManager.normalizeOpenRouterModel('llama3', false), 'llama3');

    const contents = cloudManager.buildGeminiContents([
      { role: 'system', content: 'sys' },
      { role: 'assistant', content: 'Hola, soy tu asistente.' },
      { role: 'user', content: '   ' },
      { role: 'user', content: 'Primera pregunta' },
      { role: 'user', content: 'Segunda línea' }
    ]);
    assert.strictEqual(contents[0].role, 'user', 'Gemini contents debe iniciar en rol user');
    assert.strictEqual(contents[1].role, 'model');
    assert.strictEqual(contents[2].role, 'user');
    assert.strictEqual(contents[2].parts.length, 2, 'Turnos consecutivos del mismo rol deben fusionarse');

    const payloadWithTools = cloudManager.buildOpenRouterPayload({
      model: 'gemini-2.5-flash',
      messages: [{ role: 'user', content: 'Hola' }],
      useTools: true
    });
    assert.strictEqual(payloadWithTools.model, 'minimax/minimax-m3.1-flash:free');
    assert(Array.isArray(payloadWithTools.models) && payloadWithTools.models.length <= 3);
    assert(Array.isArray(payloadWithTools.tools));

    const payloadSynth = cloudManager.buildOpenRouterPayload({
      model: 'openrouter/free',
      messages: [{ role: 'user', content: 'Resume' }],
      useTools: false
    });
    assert.strictEqual(payloadSynth.model, 'openrouter/free');
    assert.strictEqual(payloadSynth.tools, undefined);
    assert.strictEqual(payloadSynth.tool_choice, undefined);
  }

  // 6. ERR-LOG-27: Edge cases de markdown.js, pastoral-undo.js, pastoral-batch-import.js y paridad
  {
    // Markdown: enlaces con paréntesis balanceados, autolinks, tablas falsas con HR y checklists
    const wikiHtml = Markdown.render('[Santo Domingo](https://es.wikipedia.org/wiki/Domingo_(santo)) y (https://example.com/a_b) y <https://example.com/doc>');
    assert(wikiHtml.includes('href="https://es.wikipedia.org/wiki/Domingo_(santo)"'), 'Debe preservar paréntesis balanceados en enlaces');
    assert(wikiHtml.includes('href="https://example.com/a_b"'), 'Debe enlazar autolinks dentro de paréntesis sin romper guiones bajos');
    assert(wikiHtml.includes('href="https://example.com/doc"'), 'Debe enlazar autolinks entre <>');

    const notATableHr = Markdown.render('Opción A | Opción B\n---');
    assert(!notATableHr.includes('<table'), 'Línea con | seguida de --- (HR) no debe convertirse en tabla');

    const mismatchTable = Markdown.render('| A | B |\n| --- |');
    assert(!mismatchTable.includes('<table'), 'Tabla con distinto número de columnas en separador no debe abrir tabla');

    const tableThenQuote = Markdown.render('| Fecha | Acto |\n| --- | --- |\n| 2026-10-07 | Misa |\n> Cita | Bíblica');
    assert(tableThenQuote.includes('<table') && tableThenQuote.includes('<blockquote'), 'Blockquote con | tras tabla no debe absorberse en la tabla');

    const interactiveChecks = Markdown.render('- [ ] Paso 1\n  - [x] Subpaso\n1. [ ] Paso 2', { interactiveCheckboxes: true });
    assert(interactiveChecks.includes('data-task-index="0"') && interactiveChecks.includes('data-task-index="1"') && interactiveChecks.includes('data-task-index="2"'));

    // Undo: stack multi-módulo, index negativo, error en onRestore y concurrencia
    const stack = Undo.createUndoStack(0);
    assert(stack.push({ module: 'notes', item: { id: 'n1', title: 'Nota 1' }, index: -3 }));
    assert.strictEqual(stack.peek().index, 0, 'Índice negativo debe normalizarse a 0');
    assert(stack.push({ module: 'events', item: { id: 'e1', title: 'Misa' }, index: 1 }));
    assert(stack.push({ module: 'notes', item: { id: 'n2', title: 'Nota 2' }, index: 2 }));
    assert.strictEqual(stack.sizeByModule('notes'), 2);
    assert.strictEqual(stack.sizeByModule('events'), 1);
    const poppedEvent = stack.popByModule('events');
    assert.strictEqual(poppedEvent.item.id, 'e1');
    assert.strictEqual(stack.size(), 2);
    assert.strictEqual(stack.clearModule('notes'), 2);
    assert.strictEqual(stack.size(), 0);

    let failOnce = true;
    const notices = [];
    const mgr = Undo.createUndoManager({
      notify: (m, t) => notices.push({ m, t }),
      onRestore: async () => {
        if (failOnce) {
          failOnce = false;
          throw new Error('Fallo temporal de disco');
        }
      }
    });
    mgr.pushAndNotify({ module: 'tasks', item: { id: 't1', title: 'Preparar velas' }, index: 0 });
    const firstTry = await mgr.undoLatest();
    assert.strictEqual(firstTry, false, 'Si onRestore falla debe devolver false');
    assert.strictEqual(mgr.size(), 1, 'Si onRestore falla debe reponer el elemento en el stack');
    assert(notices.some(n => n.t === 'error'));
    const secondTry = await mgr.undoLatest();
    assert.strictEqual(secondTry, true);
    assert.strictEqual(mgr.size(), 0);

    // BatchImport: validación real de calendario y fechas inválidas
    assert.strictEqual(BatchImport.isValidYmd('2024-02-29'), true);
    assert.strictEqual(BatchImport.isValidYmd('2026-02-29'), false);
    assert.strictEqual(BatchImport.isValidYmd('2026-04-31'), false);
    assert.strictEqual(BatchImport.normalizeYmd('15/10/2026'), '2026-10-15');
    assert.strictEqual(BatchImport.normalizeYmd('31/02/2026'), '');

    const parsedQuick = BatchImport.parseQuickScheduleLines(
      '2026-02-29 | Misa bisiesto inválido | 08:30\n' +
      '31/04/2026 - Retiro imposible\n' +
      '2026/05/12 | Misa Mariana | 8:30 | Capilla | Misa\n' +
      '2024-02-29 | Jornada Bisiesta Válida'
    );
    assert.strictEqual(parsedQuick.length, 2, 'Fechas inválidas de calendario deben descartarse en parseQuickScheduleLines');
    assert.strictEqual(parsedQuick[0].date, '2026-05-12');
    assert.strictEqual(parsedQuick[0].time, '08:30');
    assert.strictEqual(parsedQuick[1].date, '2024-02-29');

    const preview = BatchImport.preparePreviewRows([
      { title: 'Fecha mala', date: '2026-02-29' },
      { title: 'Fecha buena', date: '2026-10-07' }
    ]);
    assert.strictEqual(preview.length, 2);
    assert.strictEqual(preview[0].invalidDate, true);
    assert.strictEqual(preview[0].selected, false, 'Fecha inválida nunca debe preseleccionarse');
    assert.strictEqual(preview[0].date, '');
    assert.strictEqual(preview[1].invalidDate, false);
    assert.strictEqual(preview[1].selected, true);

    // Paridad byte-a-byte y cero lookbehinds
    for (const rel of ['markdown.js', 'pastoral-undo.js', 'pastoral-batch-import.js']) {
      const a = fs.readFileSync(path.join(ROOT, 'renderer', rel));
      const b = fs.readFileSync(path.join(ROOT, 'web/app', rel));
      assert(a.equals(b), `Paridad byte-a-byte requerida entre renderer/${rel} y web/app/${rel}`);
      assert(!/\(\?<[=!]/.test(a.toString('utf8')), `${rel} no debe contener lookbehinds`);
    }
    const cmSrc = fs.readFileSync(path.join(ROOT, 'cloud-manager.js'), 'utf8');
    assert(!/\(\?<[=!]/.test(cmSrc), 'cloud-manager.js no debe contener lookbehinds');
  }

  console.log('prod-ai.test.js: TODAS las pruebas pasaron.');
}

runTests().catch((err) => {
  console.error('prod-ai.test.js FALLÓ:', err);
  process.exit(1);
});
