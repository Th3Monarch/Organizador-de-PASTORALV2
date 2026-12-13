'use strict';

/**
 * tests/prod-desktop-perf.test.js
 * Pruebas unitarias de Fase 1:
 * - electron-updater y canales IPC de actualizaciones (Desktop + PWA)
 * - Bandeja del sistema (Tray) y minimizar al cerrar
 * - Carga diferida (lazy loading) de PDF.js sin bloquear el arranque
 */

const assert = require('assert');
const EventEmitter = require('events');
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

function loadMainForPhase1({ userDataDir, isPackaged = false, updaterMock = null }) {
  const handlers = {};
  const sentMessages = [];
  let trayCreated = null;
  let trayMenuTemplate = null;

  const origLoad = Module._load;
  Module._load = function (req, parent, isMain) {
    if (req === 'electron') {
      return {
        app: {
          isPackaged,
          getVersion: () => '2.8.0',
          getPath: () => userDataDir,
          whenReady: () => new Promise(() => {}),
          on: () => {},
          quit: () => {}
        },
        BrowserWindow: function MockBW() {
          this.isDestroyed = () => false;
          this.focus = () => {};
          this.show = () => {};
          this.hide = () => {};
          this.loadURL = () => {};
          this.on = () => {};
          this.webContents = {
            setWindowOpenHandler: () => {},
            on: () => {},
            send: (ch, payload) => sentMessages.push({ ch, payload })
          };
        },
        ipcMain: {
          handle: (ch, fn) => { handlers[ch] = fn; }
        },
        Tray: function MockTray(icon) {
          this.icon = icon;
          this.tooltip = '';
          this.listeners = {};
          this.setToolTip = (t) => { this.tooltip = t; };
          this.setContextMenu = (m) => { this.menu = m; };
          this.on = (ev, fn) => { this.listeners[ev] = fn; };
          this.destroy = () => { this.destroyed = true; };
          trayCreated = this;
        },
        nativeImage: {
          createFromPath: (p) => ({ path: p, isEmpty: () => false })
        },
        dialog: {},
        shell: { openExternal: async () => true, openPath: async () => '' },
        Notification: { isSupported: () => false },
        Menu: Object.assign(function () {}, {
          buildFromTemplate: (tpl) => {
            trayMenuTemplate = tpl;
            return { items: tpl };
          }
        }),
        MenuItem: function () {},
        safeStorage: {
          isEncryptionAvailable: () => true,
          encryptString: (s) => Buffer.from('SAFE:' + s, 'utf8'),
          decryptString: (b) => b.toString('utf8').replace(/^SAFE:/, '')
        }
      };
    }
    if (req === 'electron-updater' && updaterMock) {
      return { autoUpdater: updaterMock };
    }
    return origLoad.apply(this, arguments);
  };

  try {
    delete require.cache[require.resolve(path.join(ROOT, 'main.js'))];
    const mainMod = require(path.join(ROOT, 'main.js'));
    return {
      mainMod,
      handlers,
      sentMessages,
      getTray: () => trayCreated,
      getTrayMenuTemplate: () => trayMenuTemplate
    };
  } finally {
    Module._load = origLoad;
  }
}

async function run() {
  await test('1. package.json configura electron-updater y publish en GitHub Releases', () => {
    const pkg = JSON.parse(read('package.json'));
    assert(pkg.dependencies && pkg.dependencies['electron-updater'], 'Falta dependencia electron-updater');
    assert(Array.isArray(pkg.build?.publish) && pkg.build.publish.length >= 1, 'Falta build.publish');
    const gh = pkg.build.publish[0];
    assert.strictEqual(gh.provider, 'github');
    assert.strictEqual(gh.owner, 'Th3Monarch');
    assert.strictEqual(gh.repo, 'Organizador-de-PASTORALV2');
  });

  await test('2. Tray se crea con menú rápido y handleWindowCloseToTray respeta settings.minimizeToTray', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pastoral-tray-'));
    try {
      const { mainMod, handlers, getTray, getTrayMenuTemplate } = loadMainForPhase1({ userDataDir: tmpDir });
      const tray = mainMod.createTray();
      assert(tray && getTray(), 'createTray debe crear instancia Tray');
      assert.strictEqual(tray.tooltip, 'Organizador Pastoral');
      const labels = (getTrayMenuTemplate() || []).map((i) => i.label).filter(Boolean);
      assert(labels.includes('Abrir Organizador Pastoral'), 'Menú Tray debe incluir Abrir');
      assert(labels.includes('Nuevo evento'), 'Menú Tray debe incluir Nuevo evento');
      assert(labels.includes('Salir'), 'Menú Tray debe incluir Salir');

      // Por defecto minimizeToTray es false -> no intercepta el cierre
      let prevented = false;
      let hidden = false;
      const fakeWin = { isDestroyed: () => false, hide: () => { hidden = true; } };
      const fakeEvent = { preventDefault: () => { prevented = true; } };
      const data = await handlers['pastoral:get-data']();
      assert.strictEqual(data.settings.minimizeToTray, false);
      assert.strictEqual(mainMod.handleWindowCloseToTray(fakeEvent, fakeWin), false);
      assert.strictEqual(prevented, false);

      // Al activar minimizeToTray -> oculta la ventana en lugar de cerrarla
      data.settings.minimizeToTray = true;
      await handlers['pastoral:save-data'](null, data);
      assert.strictEqual(mainMod.handleWindowCloseToTray(fakeEvent, fakeWin), true);
      assert.strictEqual(prevented, true);
      assert.strictEqual(hidden, true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('3. Auto-updater IPC responde unsupported en desarrollo y procesa eventos cuando está empaquetado', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pastoral-upd-'));
    try {
      // Caso A: no empaquetado (npm start)
      const devCtx = loadMainForPhase1({ userDataDir: tmpDir, isPackaged: false });
      const devCheck = await devCtx.handlers['pastoral:update-check'](null, { manual: true });
      assert.strictEqual(devCheck.status, 'unsupported');
      assert.strictEqual(devCheck.supported, false);

      // Caso B: empaquetado con autoUpdater mockeado
      const fakeUpdater = new EventEmitter();
      let downloadCalls = 0;
      let quitInstallCalls = 0;
      fakeUpdater.checkForUpdates = async () => {
        fakeUpdater.emit('checking-for-update');
        fakeUpdater.emit('update-available', { version: '2.9.0', releaseNotes: 'Mejoras pastorales' });
      };
      fakeUpdater.downloadUpdate = async () => {
        downloadCalls++;
        fakeUpdater.emit('download-progress', { percent: 64.4 });
        fakeUpdater.emit('update-downloaded', { version: '2.9.0' });
      };
      fakeUpdater.quitAndInstall = () => { quitInstallCalls++; };

      const prodCtx = loadMainForPhase1({ userDataDir: tmpDir, isPackaged: true, updaterMock: fakeUpdater });
      prodCtx.mainMod.setupAutoUpdater(fakeUpdater);

      const checkRes = await prodCtx.handlers['pastoral:update-check'](null, { manual: true });
      assert.strictEqual(checkRes.status, 'available');
      assert.strictEqual(checkRes.availableVersion, '2.9.0');

      const dlRes = await prodCtx.handlers['pastoral:update-download']();
      assert.strictEqual(downloadCalls, 1);
      assert.strictEqual(dlRes.status, 'downloaded');
      assert.strictEqual(dlRes.progress, 100);

      const installRes = await prodCtx.handlers['pastoral:update-install']();
      assert.strictEqual(installRes.success, true);
      assert.strictEqual(quitInstallCalls, 1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('4. PDF.js se carga bajo demanda (sin script bloqueante al arranque) y permanece cacheado en sw.js', () => {
    const deskHtml = read('renderer/index.html');
    const pwaHtml = read('web/app/index.html');
    const core = read('shared/app-core.js');
    const batch = read('renderer/pastoral-batch-import.js');
    const sw = read('web/app/sw.js');

    assert(!/<script\s+src="pdf\.min\.js/i.test(deskHtml), 'renderer/index.html no debe cargar pdf.min.js al arranque');
    assert(!/<script\s+src="pdf\.min\.js/i.test(pwaHtml), 'web/app/index.html no debe cargar pdf.min.js al arranque');
    assert(core.includes('function ensurePdfJsLoaded()'), 'shared/app-core.js debe definir ensurePdfJsLoaded()');
    assert(core.includes('await ensurePdfJsLoaded()'), 'shared/app-core.js debe cargar PDF.js bajo demanda al adjuntar PDF');
    assert(batch.includes('ensurePdfJsLoaded'), 'pastoral-batch-import.js debe soportar carga diferida de PDF.js');
    assert(sw.includes("'./pdf.min.js?v=2.8.0'") && sw.includes("'./pdf.worker.min.js?v=2.8.0'"), 'sw.js debe mantener PDF.js precacheado para modo offline');
  });

  if (failed > 0) {
    console.error(`${failed} prueba(s) de Fase 1 fallaron`);
    process.exit(1);
  }
  console.log('prod-desktop-perf: OK');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
