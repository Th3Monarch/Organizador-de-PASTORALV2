'use strict';

/**
 * tests/prod-projector-media.test.js
 * Pruebas unitarias de Fase 2:
 * - Recursos de ensayo del Cantoral (audioUrl, sheetUrl) con sanitización de URLs
 * - Pantalla receptora del Proyector (projector.html + projector-receiver.js) sin XSS ni inline JS
 * - Multipantalla Electron (screen.getAllDisplays, ventana en monitor externo, envío de estado)
 */

const assert = require('assert');
const fs = require('fs');
const Module = require('module');
const os = require('os');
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

function loadMainWithDisplays({ userDataDir, displays }) {
  const handlers = {};
  const appListeners = {};
  const createdWindows = [];
  const origLoad = Module._load;

  Module._load = function (req, parent, isMain) {
    if (req === 'electron') {
      return {
        app: {
          isPackaged: false,
          getVersion: () => '2.8.0',
          getPath: () => userDataDir,
          whenReady: () => new Promise(() => {}),
          on: (ev, fn) => { appListeners[ev] = fn; },
          quit: () => {}
        },
        screen: {
          getPrimaryDisplay: () => displays[0],
          getAllDisplays: () => displays
        },
        BrowserWindow: function MockBW(opts) {
          this.opts = opts;
          this.sent = [];
          this.closed = false;
          this.listeners = {};
          this.wcListeners = {};
          this.isDestroyed = () => this.closed;
          this.show = () => {};
          this.focus = () => {};
          this.close = () => {
            this.closed = true;
            if (this.listeners.closed) this.listeners.closed();
          };
          this.loadURL = (u) => { this.loadedUrl = u; };
          this.on = (ev, fn) => { this.listeners[ev] = fn; };
          this.webContents = {
            setWindowOpenHandler: (fn) => { this.windowOpenHandler = fn; },
            on: (ev, fn) => { this.wcListeners[ev] = fn; },
            send: (ch, payload) => { this.sent.push({ ch, payload }); }
          };
          createdWindows.push(this);
        },
        ipcMain: {
          handle: (ch, fn) => { handlers[ch] = fn; }
        },
        dialog: {},
        shell: { openExternal: async () => true, openPath: async () => '' },
        Notification: { isSupported: () => false },
        Menu: function () {},
        MenuItem: function () {},
        safeStorage: {
          isEncryptionAvailable: () => true,
          encryptString: (s) => Buffer.from('SAFE:' + s, 'utf8'),
          decryptString: (b) => b.toString('utf8').replace(/^SAFE:/, '')
        }
      };
    }
    return origLoad.apply(this, arguments);
  };

  try {
    delete require.cache[require.resolve(path.join(ROOT, 'main.js'))];
    const mainMod = require(path.join(ROOT, 'main.js'));
    return { mainMod, handlers, appListeners, createdWindows };
  } finally {
    Module._load = origLoad;
  }
}

async function run() {
  await test('1. Cantoral expone campos audioUrl y sheetUrl en Desktop/PWA y sanitiza protocolos peligrosos', () => {
    const deskHtml = read('renderer/index.html');
    const pwaHtml = read('web/app/index.html');
    const core = read('shared/app-core.js');

    for (const id of ['song-input-audio-url', 'song-input-sheet-url']) {
      assert(deskHtml.includes(id), `renderer/index.html debe incluir #${id}`);
      assert(pwaHtml.includes(id), `web/app/index.html debe incluir #${id}`);
    }
    assert(core.includes('function sanitizeSongMediaUrl('), 'shared/app-core.js debe definir sanitizeSongMediaUrl');
    assert(core.includes('btn-open-song-audio') && core.includes('btn-open-song-sheet'), 'Visor debe ofrecer botones de audio y partitura');

    // Evaluar sanitizeSongMediaUrl en aislamiento
    const match = core.match(/function sanitizeSongMediaUrl\(rawUrl\) \{[\s\S]*?\n  \}/);
    assert(match, 'Debe poder extraerse sanitizeSongMediaUrl');
    const fn = new Function(`${match[0]}; return sanitizeSongMediaUrl;`)();
    assert.strictEqual(fn('https://www.youtube.com/watch?v=abc'), 'https://www.youtube.com/watch?v=abc');
    assert.strictEqual(fn('http://ejemplo.org/partitura.pdf'), 'http://ejemplo.org/partitura.pdf');
    assert.strictEqual(fn('javascript:alert(1)'), '');
    assert.strictEqual(fn('data:text/html,<script>alert(1)</script>'), '');
    assert.strictEqual(fn('file:///C:/Windows/win.ini'), '');
  });

  await test('2. PastoralProjector.buildExternalLines elimina acordes y clasifica secciones limpias', () => {
    const proj = require(path.join(ROOT, 'renderer/pastoral-projector.js'));
    const lines = proj.buildExternalLines('[CORO]\n[C] Tú has venido a la [G] orilla\n\n[ESTROFA 1]\n[Am] No has buscado ni a [F] sabios');
    assert.strictEqual(lines[0].type, 'section');
    assert.strictEqual(lines[0].text, 'CORO');
    assert.strictEqual(lines[1].type, 'line');
    assert(!lines[1].text.includes('[C]') && !lines[1].text.includes('[G]'), '2ª pantalla nunca debe mostrar acordes');
    assert(lines[1].text.includes('Tú has venido a la'), 'Debe conservar la letra limpia');
    assert.strictEqual(lines[2].type, 'empty');
    assert.strictEqual(lines[3].type, 'section');
    assert.strictEqual(lines[3].text, 'ESTROFA 1');
  });

  await test('3. projector.html sin JS inline y projector-receiver.js escapa XSS', () => {
    const html = read('shared/projector.html');
    assert(!/\son[a-z]+\s*=/i.test(html), 'projector.html no debe tener atributos inline on*=');
    assert(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), 'projector.html no debe tener bloques <script> inline');
    assert(html.includes('src="projector-receiver.js"'), 'projector.html debe cargar projector-receiver.js');

    const receiver = require(path.join(ROOT, 'shared/projector-receiver.js'));
    const rendered = receiver.renderPlainLyricsHtml([
      { type: 'section', text: '<img src=x onerror=alert(1)>' },
      { type: 'line', text: '<script>evil()</script> Aleluya' }
    ]);
    assert(!rendered.includes('<script>'), 'renderPlainLyricsHtml debe escapar etiquetas script');
    assert(!rendered.includes('<img'), 'renderPlainLyricsHtml debe escapar etiquetas img');
    assert(rendered.includes('&lt;script&gt;') && rendered.includes('Aleluya'));
  });

  await test('4. Electron detecta segunda pantalla, abre proyector fullscreen en ella y sincroniza estado', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pastoral-proj-'));
    try {
      const displays = [
        { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, label: 'Laptop' },
        { id: 2, bounds: { x: 1920, y: 0, width: 1280, height: 720 }, label: 'Proyector Capilla' }
      ];
      const { handlers, appListeners, createdWindows } = loadMainWithDisplays({ userDataDir: tmpDir, displays });

      try {
        const info = await handlers['pastoral:projector-get-displays']();
        assert.strictEqual(info.count, 2);
        assert.strictEqual(info.hasExternal, true);
        assert.strictEqual(info.externalDisplay.id, 2);

        const initialPayload = { active: true, seq: 1, title: 'Pescador de Hombres', role: 'Comunión', lines: [{ type: 'line', text: 'Señor, me has mirado a los ojos' }] };
        const openRes = await handlers['pastoral:projector-open'](null, initialPayload);
        assert.strictEqual(openRes.success, true);
        assert.strictEqual(openRes.hasExternal, true);
        assert.strictEqual(createdWindows.length, 1);

        const win = createdWindows[0];
        assert.strictEqual(win.opts.x, 1920);
        assert.strictEqual(win.opts.y, 0);
        assert.strictEqual(win.opts.fullscreen, true);
        assert.strictEqual(win.opts.webPreferences.contextIsolation, true);
        assert.strictEqual(win.opts.webPreferences.sandbox, true);
        assert(win.loadedUrl && win.loadedUrl.endsWith('/projector.html'), 'Debe cargar projector.html local');

        const sendRes = await handlers['pastoral:projector-send-state'](null, { active: true, seq: 2, blackout: true });
        assert.strictEqual(sendRes.open, true);
        assert(win.sent.some((m) => m.ch === 'pastoral:projector-state' && m.payload.blackout === true));

        await handlers['pastoral:projector-close']();
        assert.strictEqual(win.closed, true);
      } finally {
        if (typeof appListeners['will-quit'] === 'function') {
          appListeners['will-quit']();
        }
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  if (failed > 0) {
    console.error(`${failed} prueba(s) de Fase 2 fallaron`);
    process.exit(1);
  }
  console.log('prod-projector-media: OK');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
