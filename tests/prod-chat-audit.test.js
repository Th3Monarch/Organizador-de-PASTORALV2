'use strict';

/**
 * tests/prod-chat-audit.test.js
 * Pruebas de regresión de auditoría del Chat IA (IPC, Gemini API, OpenRouter SSE, PWA y UI).
 */

const assert = require('assert');
const fs = require('fs');
const Module = require('module');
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
  await test('1. preload.js elimina AbortSignal no clonable antes de ipcRenderer.invoke(pastoral:ai-chat-start)', async () => {
    let capturedPayload = null;
    let exposed = null;
    const origLoad = Module._load;
    Module._load = function (req, parent, isMain) {
      if (req === 'electron') {
        return {
          contextBridge: { exposeInMainWorld: (_name, api) => { exposed = api; } },
          ipcRenderer: {
            invoke: async (_ch, payload) => { capturedPayload = payload; return { success: true }; },
            on: () => {},
            removeListener: () => {}
          }
        };
      }
      return origLoad.apply(this, arguments);
    };
    try {
      delete require.cache[require.resolve(path.join(ROOT, 'preload.js'))];
      require(path.join(ROOT, 'preload.js'));
      const ac = new AbortController();
      await exposed.ai.startChat({ provider: 'gemini', apiKey: 'k', messages: [{ role: 'user', content: 'Hola' }], signal: ac.signal });
      assert(capturedPayload && !('signal' in capturedPayload), 'preload.js nunca debe enviar AbortSignal por IPC');
      assert.strictEqual(capturedPayload.provider, 'gemini');
    } finally {
      Module._load = origLoad;
    }
  });

  await test('2. cloud-manager.js agrupa múltiples functionResponse de Gemini en un único turno', async () => {
    const cm = require(path.join(ROOT, 'cloud-manager.js'));
    const origFetch = global.fetch;
    const seenBodies = [];
    let callNum = 0;

    global.fetch = async (_url, opts) => {
      callNum++;
      seenBodies.push(JSON.parse(opts.body));
      const sse = callNum === 1
        ? `data: ${JSON.stringify({
            candidates: [{
              content: {
                role: 'model',
                parts: [
                  { functionCall: { name: 'create_note', args: { title: 'Nota 1', body: 'A' } } },
                  { functionCall: { name: 'create_task', args: { title: 'Tarea 1' } } }
                ]
              }
            }]
          })}\n\n`
        : `data: ${JSON.stringify({
            candidates: [{ content: { role: 'model', parts: [{ text: 'Todo creado.' }] } }]
          })}\n\n`;

      const enc = new TextEncoder().encode(sse);
      let sent = false;
      return {
        ok: true,
        status: 200,
        body: {
          getReader: () => ({
            read: async () => {
              if (sent) return { done: true, value: undefined };
              sent = true;
              return { done: false, value: enc };
            }
          })
        }
      };
    };

    try {
      const res = await cm.streamChatGemini({
        apiKey: 'AIzaTestKey',
        model: 'gemini-2.5-flash',
        messages: [{ role: 'user', content: 'Crea una nota y una tarea' }],
        appContext: {},
        onToolExecute: async (name) => `OK:${name}`
      });
      assert.strictEqual(res.content, 'Todo creado.');
      assert.strictEqual(seenBodies.length, 2);
      const fnTurns = seenBodies[1].contents.filter((c) => c.role === 'function');
      assert.strictEqual(fnTurns.length, 1, 'Todas las functionResponse del turno deben agruparse en 1 solo bloque');
      assert.strictEqual(fnTurns[0].parts.length, 2, 'El bloque function debe contener exactamente 2 functionResponse');
    } finally {
      global.fetch = origFetch;
    }
  });

  await test('3. pastoral-pwa-adapter.js protege API key (sin ?key= en URL), filtra thought, hace flush SSE y no duplica errores', () => {
    const src = read('web/app/pastoral-pwa-adapter.js');
    assert(!src.includes('streamGenerateContent?alt=sse&key='), 'Gemini PWA no debe exponer apiKey en query string');
    assert(src.includes('if (p.thought === true)'), 'Gemini PWA debe omitir fragmentos thought del texto visible');
    assert(src.includes('const tail = (buffer + decoder.decode()).trim();'), 'Gemini PWA debe hacer flush del último evento SSE');
    assert(src.includes('const orTail = (buffer + decoder.decode()).trim();'), 'OpenRouter PWA debe hacer flush del último evento SSE');
    assert(!src.includes("emitChunk(`\\n\\n❌ **Error en la IA:**"), 'PWA catch no debe emitir chunk duplicado de error');
  });

  await test('4. shared/app-core.js filtra mensajes isError del historial, resetea textarea y deshabilita Enviar al generar', () => {
    const core = read('shared/app-core.js');
    assert(core.includes('.filter(m => m && !m.isError && m.content)'), 'app-core.js debe excluir burbujas isError del historial enviado a la IA');
    assert(core.includes("chatTextarea.style.height = 'auto';") && core.includes("chatTextarea.style.overflowY = 'hidden';"), 'app-core.js debe resetear altura y scroll del textarea');
    assert(core.includes('chatSendBtn.disabled = true;'), 'app-core.js debe deshabilitar el botón Enviar durante la generación');
  });

  if (failed > 0) {
    console.error(`${failed} prueba(s) de auditoría del chat fallaron`);
    process.exit(1);
  }
  console.log('prod-chat-audit: OK');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
