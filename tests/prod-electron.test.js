/**
 * tests/prod-electron.test.js
 * Pruebas unitarias autónomas para Electron Desktop (main.js, saint-manager.js, reading-manager.js).
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const Module = require('module');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function loadMainWithMocks({
  userDataDir,
  safeStorageMock,
  dialogMock = {},
  shellMock = {},
  notificationMock,
  cloudManagerMock,
  saintManagerMock,
  readingManagerMock
}) {
  const registeredHandlers = {};
  const appListeners = {};
  const webContentsListeners = {};
  let windowOpenHandler = null;
  let lastBrowserWindowOpts = null;

  const origLoad = Module._load;
  Module._load = function (req, parent, isMain) {
    if (req === 'electron') {
      return {
        app: {
          getPath: () => userDataDir,
          whenReady: () => new Promise(() => {}),
          on: (ev, fn) => { appListeners[ev] = fn; },
          quit: () => {}
        },
        BrowserWindow: function MockBrowserWindow(opts) {
          lastBrowserWindowOpts = opts;
          this.isDestroyed = () => false;
          this.focus = () => {};
          this.loadURL = () => {};
          this.on = () => {};
          this.webContents = {
            setWindowOpenHandler: (fn) => { windowOpenHandler = fn; },
            on: (ev, fn) => { webContentsListeners[ev] = fn; },
            send: () => {}
          };
        },
        ipcMain: {
          handle: (ch, fn) => { registeredHandlers[ch] = fn; }
        },
        dialog: dialogMock,
        shell: {
          openExternal: async () => true,
          openPath: async () => '',
          ...shellMock
        },
        Notification: notificationMock || { isSupported: () => false },
        Menu: function () {},
        MenuItem: function () {},
        safeStorage: safeStorageMock
      };
    }
    if (cloudManagerMock && req === './cloud-manager') return cloudManagerMock;
    if (saintManagerMock && req === './saint-manager') return saintManagerMock;
    if (readingManagerMock && req === './reading-manager') return readingManagerMock;
    return origLoad.apply(this, arguments);
  };

  try {
    delete require.cache[require.resolve(path.join(ROOT, 'main.js'))];
    const mainMod = require(path.join(ROOT, 'main.js'));
    return {
      mainMod,
      handlers: registeredHandlers,
      appListeners,
      getWindowOpenHandler: () => windowOpenHandler,
      getWebContentsListeners: () => webContentsListeners,
      getLastBrowserWindowOpts: () => lastBrowserWindowOpts
    };
  } finally {
    Module._load = origLoad;
  }
}

function createSafeStorageController(initialAvailable = true) {
  let available = initialAvailable;
  let throwOnEncrypt = false;
  let throwOnDecrypt = false;
  return {
    setAvailable(v) { available = v; },
    setThrowOnEncrypt(v) { throwOnEncrypt = v; },
    setThrowOnDecrypt(v) { throwOnDecrypt = v; },
    mock: {
      isEncryptionAvailable: () => available,
      encryptString: (str) => {
        if (throwOnEncrypt) throw new Error('Encrypt unavailable');
        return Buffer.from('SAFE:' + str, 'utf8');
      },
      decryptString: (buf) => {
        if (throwOnDecrypt) throw new Error('Decrypt unavailable');
        const s = buf.toString('utf8');
        if (!s.startsWith('SAFE:')) throw new Error('Bad cipher');
        return s.slice(5);
      }
    }
  };
}

async function runTests() {
  // 1. Recuperación de JSON corrupto en loadData() (respaldo .corrupt-<ts>.json + último backup válido)
  {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pastoral-corrupt-'));
    try {
      const backupsDir = path.join(tmpDir, 'backups');
      fs.mkdirSync(backupsDir, { recursive: true });

      const oldBackup = path.join(backupsDir, 'pastoral-2026-01-01.json');
      const goodBackup = path.join(backupsDir, 'pastoral-2026-01-02.json');
      const badNewerBackup = path.join(backupsDir, 'pastoral-2026-01-03.json');

      fs.writeFileSync(oldBackup, JSON.stringify({ notes: [{ id: 'old', title: 'Antiguo' }] }), 'utf8');
      fs.writeFileSync(goodBackup, JSON.stringify({ notes: [{ id: 'rec-1', title: 'Recuperado' }] }), 'utf8');
      fs.writeFileSync(badNewerBackup, '{corrupto', 'utf8');

      const nowSec = Date.now() / 1000;
      fs.utimesSync(oldBackup, nowSec - 300, nowSec - 300);
      fs.utimesSync(goodBackup, nowSec - 200, nowSec - 200);
      fs.utimesSync(badNewerBackup, nowSec - 100, nowSec - 100);

      fs.writeFileSync(path.join(tmpDir, 'pastoral-data.json'), '{ json corrupto !!!', 'utf8');

      const ss = createSafeStorageController(true);
      const { handlers } = loadMainWithMocks({ userDataDir: tmpDir, safeStorageMock: ss.mock });
      const recovered = await handlers['pastoral:get-data']();

      assert.strictEqual(recovered.notes.length, 1);
      assert.strictEqual(recovered.notes[0].id, 'rec-1', 'Debe recuperar el backup válido más reciente');

      const corruptFiles = fs.readdirSync(tmpDir).filter(f => /^pastoral-data\.corrupt-\d+\.json$/.test(f));
      assert.strictEqual(corruptFiles.length, 1, 'Debe crear archivo pastoral-data.corrupt-<ts>.json');
      assert.strictEqual(
        fs.readFileSync(path.join(tmpDir, corruptFiles[0]), 'utf8'),
        '{ json corrupto !!!',
        'El respaldo corrupto debe conservar el contenido dañado original'
      );

      const repairedDisk = JSON.parse(fs.readFileSync(path.join(tmpDir, 'pastoral-data.json'), 'utf8'));
      assert.strictEqual(repairedDisk.notes[0].id, 'rec-1', 'pastoral-data.json debe quedar reparado en disco');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // Sin backups válidos: respalda corrupto y cae en DEFAULT_DATA
    const tmpNoBackup = fs.mkdtempSync(path.join(os.tmpdir(), 'pastoral-nobk-'));
    try {
      fs.writeFileSync(path.join(tmpNoBackup, 'pastoral-data.json'), '[]', 'utf8');
      const ss = createSafeStorageController(true);
      const { handlers } = loadMainWithMocks({ userDataDir: tmpNoBackup, safeStorageMock: ss.mock });
      const fallbackData = await handlers['pastoral:get-data']();
      assert(Array.isArray(fallbackData.notes) && Array.isArray(fallbackData.songs) && fallbackData.songs.length === 25);
      const corruptFiles = fs.readdirSync(tmpNoBackup).filter(f => /^pastoral-data\.corrupt-\d+\.json$/.test(f));
      assert.strictEqual(corruptFiles.length, 1);
    } finally {
      fs.rmSync(tmpNoBackup, { recursive: true, force: true });
    }
  }

  // 2. Serialización del mutex withDataLock + no carrera entre santo y lecturas
  {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pastoral-lock-'));
    try {
      const ss = createSafeStorageController(true);
      const { mainMod, handlers } = loadMainWithMocks({
        userDataDir: tmpDir,
        safeStorageMock: ss.mock,
        saintManagerMock: {
          getSaintOfTheDay: async () => {
            await new Promise(r => setTimeout(r, 35));
            return { saint: { name: 'San Martín de Porres', dateKey: '2026-11-03' }, cached: false };
          }
        },
        readingManagerMock: {
          getDailyReadings: async () => {
            await new Promise(r => setTimeout(r, 10));
            return { readings: { dateKey: '2026-11-03', gospel: { title: 'Lc 14', text: 'Evangelio' } }, cached: false };
          },
          generateMorningPrayer: async () => ({ title: 'Oración' })
        }
      });

      // Serialización estricta de operaciones concurrentes en withDataLock
      let sharedCounter = 0;
      let activeInside = 0;
      let overlapDetected = false;
      await Promise.all(Array.from({ length: 6 }, () => mainMod.withDataLock(async () => {
        activeInside++;
        if (activeInside > 1) overlapDetected = true;
        const prev = sharedCounter;
        await new Promise(r => setTimeout(r, 5));
        sharedCounter = prev + 1;
        activeInside--;
      })));
      assert.strictEqual(overlapDetected, false, 'withDataLock no debe permitir ejecución simultánea');
      assert.strictEqual(sharedCounter, 6, 'withDataLock debe preservar todas las actualizaciones');

      // Concurrencia entre get-saint-of-the-day y get-daily-readings sin pisarse
      await Promise.all([
        handlers['pastoral:get-saint-of-the-day'](null, { force: true }),
        handlers['pastoral:get-daily-readings'](null, { force: true })
      ]);

      const stored = await handlers['pastoral:get-data']();
      assert.strictEqual(stored.saintOfTheDay?.name, 'San Martín de Porres', 'saintOfTheDay debe conservarse tras carrera concurrente');
      assert.strictEqual(stored.dailyReadings?.gospel?.title, 'Lc 14', 'dailyReadings debe conservarse tras carrera concurrente');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  // 3. Manejo seguro de safeStorage (sin borrar secreto en fallo recuperable ni exponer texto plano)
  {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pastoral-sec-'));
    try {
      const ss = createSafeStorageController(true);
      const { mainMod, handlers } = loadMainWithMocks({ userDataDir: tmpDir, safeStorageMock: ss.mock });

      const initial = await handlers['pastoral:get-data']();
      initial.settings.cloud.apiKey = 'AIzaSySecretKeyPersist';
      await handlers['pastoral:save-data'](null, initial);

      const diskEnc = JSON.parse(fs.readFileSync(path.join(tmpDir, 'pastoral-data.json'), 'utf8'));
      assert(diskEnc.settings.cloud.apiKey.startsWith('enc:'));

      // Fallo recuperable al descifrar (keyring bloqueado temporalmente)
      ss.setAvailable(false);
      const duringOutage = mainMod.loadData();
      assert.strictEqual(duringOutage.settings.cloud.apiKey, '', 'No debe exponer texto enc: crudo en memoria');

      duringOutage.notes.push({ id: 'n-outage', title: 'Nota durante fallo', body: 'ok', tags: [] });
      mainMod.saveDataAtomic(duringOutage);

      const diskAfterOutageSave = JSON.parse(fs.readFileSync(path.join(tmpDir, 'pastoral-data.json'), 'utf8'));
      assert.strictEqual(
        diskAfterOutageSave.settings.cloud.apiKey,
        diskEnc.settings.cloud.apiKey,
        'No debe borrar silenciosamente el secreto cifrado en disco tras fallo recuperable'
      );

      // Recuperación posterior cuando safeStorage vuelve a estar disponible
      ss.setAvailable(true);
      const recovered = mainMod.loadData();
      assert.strictEqual(recovered.settings.cloud.apiKey, 'AIzaSySecretKeyPersist', 'Debe recuperar el secreto original');

      // Fallo de cifrado nunca expone clave en texto plano
      ss.setAvailable(false);
      assert.strictEqual(mainMod.encryptSecret('AIzaNeverPlaintext'), '', 'encryptSecret no debe devolver texto plano');
      ss.setAvailable(true);
      ss.setThrowOnEncrypt(true);
      assert.strictEqual(mainMod.encryptSecret('AIzaNeverPlaintext'), '', 'encryptSecret no debe devolver texto plano si encryptString lanza');
      recovered.settings.cloud.apiKey = 'AIzaNeverPlaintext';
      mainMod.saveDataAtomic(recovered);
      const rawDisk = fs.readFileSync(path.join(tmpDir, 'pastoral-data.json'), 'utf8');
      assert(!rawDisk.includes('AIzaNeverPlaintext'), 'Nunca debe persistir apiKey en texto plano si falla el cifrado');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  // 4. Helper de puerto estable (45873..45880 con fallback 0)
  {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pastoral-port-'));
    const servers = [];
    try {
      const ss = createSafeStorageController(true);
      const { mainMod } = loadMainWithMocks({ userDataDir: tmpDir, safeStorageMock: ss.mock });

      assert.deepStrictEqual(
        mainMod.PREFERRED_LOCAL_PORTS,
        [45873, 45874, 45875, 45876, 45877, 45878, 45879, 45880]
      );

      const blocker1 = http.createServer();
      await new Promise(r => blocker1.listen(0, '127.0.0.1', r));
      servers.push(blocker1);
      const busyPort = blocker1.address().port;

      const probe = http.createServer();
      await new Promise(r => probe.listen(0, '127.0.0.1', r));
      const freePort = probe.address().port;
      await new Promise(r => probe.close(r));

      // Si el primer puerto preferido está ocupado, debe elegir el siguiente libre
      const srvNext = http.createServer();
      servers.push(srvNext);
      const chosenNext = await mainMod.listenOnPreferredPorts(srvNext, '127.0.0.1', [busyPort, freePort]);
      assert.strictEqual(chosenNext, freePort, 'Debe avanzar al siguiente puerto preferido si el primero está ocupado');

      // Si todos los preferidos están ocupados, debe caer en puerto efímero (0)
      const srvFallback = http.createServer();
      servers.push(srvFallback);
      const chosenFallback = await mainMod.listenOnPreferredPorts(srvFallback, '127.0.0.1', [busyPort, freePort]);
      assert(chosenFallback > 0 && chosenFallback !== busyPort && chosenFallback !== freePort, 'Debe hacer fallback a puerto 0');
    } finally {
      for (const s of servers) {
        await new Promise(r => {
          try { s.close(() => r()); } catch (_) { r(); }
        });
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  // 5. Validación setWindowOpenHandler, will-navigate y sandbox: true
  {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pastoral-win-'));
    const openedExternal = [];
    let appListeners = {};
    try {
      const ss = createSafeStorageController(true);
      const loaded = loadMainWithMocks({
        userDataDir: tmpDir,
        safeStorageMock: ss.mock,
        shellMock: {
          openExternal: async (url) => { openedExternal.push(url); return true; }
        }
      });
      appListeners = loaded.appListeners;

      await loaded.mainMod.createWindow();
      const winOpts = loaded.getLastBrowserWindowOpts();
      assert.strictEqual(winOpts.webPreferences.sandbox, true, 'BrowserWindow debe activar sandbox: true');
      assert.strictEqual(winOpts.webPreferences.contextIsolation, true);
      assert.strictEqual(winOpts.webPreferences.nodeIntegration, false);

      const openHandler = loaded.getWindowOpenHandler();
      assert.strictEqual(openHandler({ url: 'https://accounts.google.com/o/oauth2/v2/auth' }).action, 'allow');
      assert.strictEqual(
        openHandler({ url: 'https://mi-colegio.firebaseapp.com/__/auth/handler' }).overrideBrowserWindowOptions.webPreferences.sandbox,
        true
      );
      assert.strictEqual(openHandler({ url: 'https://accounts.google.com.evil.com/login' }).action, 'deny');
      assert.strictEqual(openHandler({ url: 'http://accounts.google.com/login' }).action, 'deny');

      assert.strictEqual(openHandler({ url: 'https://www.vatican.va/' }).action, 'deny');
      assert(openedExternal.includes('https://www.vatican.va/'), 'URL https válida debe abrirse en navegador externo');

      for (const badUrl of ['javascript:alert(1)', 'file:///C:/Windows/System32/cmd.exe', 'ms-msdt:/id', 'data:text/html,1']) {
        const res = openHandler({ url: badUrl });
        assert.strictEqual(res.action, 'deny', `URL peligrosa ${badUrl} debe denegarse`);
        assert(!openedExternal.includes(badUrl), `No debe invocar shell.openExternal para ${badUrl}`);
      }

      const listeners = loaded.getWebContentsListeners();
      assert.strictEqual(typeof listeners['will-navigate'], 'function');

      const localPort = await loaded.mainMod.startLocalServer();
      let preventedLocal = false;
      listeners['will-navigate']({ preventDefault: () => { preventedLocal = true; } }, `http://localhost:${localPort}/index.html`);
      assert.strictEqual(preventedLocal, false, 'Navegación dentro del origen local debe permitirse');

      for (const externalNav of [`http://localhost:${localPort + 1}/index.html`, 'https://evil.example/', 'file:///etc/passwd', 'javascript:alert(1)']) {
        let prevented = false;
        listeners['will-navigate']({ preventDefault: () => { prevented = true; } }, externalNav);
        assert.strictEqual(prevented, true, `will-navigate debe bloquear navegación a ${externalNav}`);
      }
    } finally {
      if (typeof appListeners['will-quit'] === 'function') {
        appListeners['will-quit']();
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  // 6. Fusión no destructiva de backups.import por ID
  {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pastoral-imp-'));
    let appListeners = {};
    try {
      const importFilePath = path.join(tmpDir, 'import-source.json');
      fs.writeFileSync(importFilePath, JSON.stringify({
        notes: [
          { id: 'n-keep', title: 'Versión Antigua del Respaldo', body: 'viejo' },
          { id: 'n-import', title: 'Nota Importada', body: 'nueva' }
        ],
        events: [{ id: 'ev-import', title: 'Misa Importada', date: '2026-10-12' }],
        settings: { pastorName: 'Otro Pastor', cloud: { provider: 'gemini', apiKey: '' } }
      }), 'utf8');

      const ss = createSafeStorageController(true);
      const loaded = loadMainWithMocks({
        userDataDir: tmpDir,
        safeStorageMock: ss.mock,
        dialogMock: {
          showOpenDialog: async () => ({ canceled: false, filePaths: [importFilePath] })
        }
      });
      appListeners = loaded.appListeners;
      await loaded.mainMod.createWindow();

      const local = await loaded.handlers['pastoral:get-data']();
      local.notes = [
        { id: 'n-keep', title: 'Nota Local Existente', body: 'actual' },
        { id: 'n-local-only', title: 'Solo Local', body: 'ok' }
      ];
      local.events = [{ id: 'ev-local', title: 'Evento Local', date: '2026-10-01' }];
      local.settings.pastorName = 'P. Local';
      local.settings.cloud.apiKey = 'AIzaKeepLocalSecret';
      await loaded.handlers['pastoral:save-data'](null, local);

      const impRes = await loaded.handlers['pastoral:backup-import']();
      assert.strictEqual(impRes.success, true);

      const after = await loaded.handlers['pastoral:get-data']();
      const kept = after.notes.find(n => n.id === 'n-keep');
      assert.strictEqual(kept?.title, 'Nota Local Existente', 'Debe conservar registro existente ante colisión de ID');
      assert(after.notes.some(n => n.id === 'n-local-only'), 'No debe borrar registros locales exclusivos');
      assert(after.notes.some(n => n.id === 'n-import'), 'Debe incorporar registros nuevos del respaldo');
      assert(after.events.some(e => e.id === 'ev-local') && after.events.some(e => e.id === 'ev-import'));
      assert.strictEqual(after.settings.cloud.apiKey, 'AIzaKeepLocalSecret', 'Debe preservar apiKey local');
    } finally {
      if (typeof appListeners['will-quit'] === 'function') {
        appListeners['will-quit']();
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  // 7. Sync de cantos semilla preserva cantos por defecto editados por el usuario
  {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pastoral-songs-'));
    try {
      const ss = createSafeStorageController(true);
      const { handlers } = loadMainWithMocks({ userDataDir: tmpDir, safeStorageMock: ss.mock });
      const data = await handlers['pastoral:get-data']();
      const song1 = data.songs.find(s => s.id === 'song-1');
      assert(song1, 'Debe existir canto semilla song-1');

      song1.title = 'Vienen con Alegría (Editado)';
      song1.key = 'G';
      song1.lyricsWithChords = 'Can[G]tando letra personalizada sin etiquetas';
      await handlers['pastoral:save-data'](null, data);

      const reloaded = await handlers['pastoral:get-data']();
      const reloadedSong1 = reloaded.songs.find(s => s.id === 'song-1');
      assert.strictEqual(reloadedSong1.title, 'Vienen con Alegría (Editado)');
      assert.strictEqual(reloadedSong1.key, 'G');
      assert.strictEqual(reloadedSong1.lyricsWithChords, 'Can[G]tando letra personalizada sin etiquetas');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  // 8. Parámetros por defecto = {} en handlers IPC con objeto de argumentos
  {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pastoral-ipc-'));
    try {
      const ss = createSafeStorageController(true);
      const { handlers } = loadMainWithMocks({
        userDataDir: tmpDir,
        safeStorageMock: ss.mock,
        cloudManagerMock: {
          testConnection: async () => ({ ok: false, error: 'missing' }),
          getAvailableModels: async () => [],
          analyzeImageForNote: async () => ({}),
          streamChat: async () => ''
        },
        saintManagerMock: {
          getSaintOfTheDay: async () => ({ saint: { name: 'Santo' }, cached: true })
        },
        readingManagerMock: {
          getDailyReadings: async () => ({ readings: { gospel: { text: 'ok' } }, cached: true }),
          generateMorningPrayer: async () => ({ title: 'Oración' })
        }
      });

      const channelsWithObjArg = [
        'pastoral:notify',
        'pastoral:get-saint-of-the-day',
        'pastoral:get-daily-readings',
        'pastoral:generate-morning-prayer',
        'pastoral:generate-event-announcement',
        'pastoral:transpose-chords',
        'pastoral:parse-song-lyrics',
        'pastoral:ai-test-connection',
        'pastoral:ai-get-models',
        'pastoral:ai-analyze-image',
        'pastoral:ai-chat-start'
      ];

      for (const ch of channelsWithObjArg) {
        assert.strictEqual(typeof handlers[ch], 'function', `Falta handler ${ch}`);
        await handlers[ch](null);
        await handlers[ch](null, null);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  // 9. Resolución limpia ('') de imágenes >2 MiB y timeouts con AbortController en saint-manager y reading-manager
  {
    const saintManager = require(path.join(ROOT, 'saint-manager.js'));
    const readingManager = require(path.join(ROOT, 'reading-manager.js'));

    let imgServer = null;
    const origFetch = global.fetch;
    try {
      imgServer = http.createServer((req, res) => {
        if (req.url === '/large-stream.jpg') {
          res.writeHead(200, { 'Content-Type': 'image/jpeg' });
          const chunk = Buffer.alloc(512 * 1024, 0x41);
          let sent = 0;
          const sendNext = () => {
            if (res.destroyed || sent >= 5) {
              if (!res.writableEnded) res.end();
              return;
            }
            sent++;
            res.write(chunk);
            setTimeout(sendNext, 2);
          };
          sendNext();
          return;
        }
        if (req.url === '/large-header.jpg') {
          res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': String(3 * 1024 * 1024) });
          res.end();
          return;
        }
        if (req.url === '/small.png') {
          const payload = Buffer.alloc(128, 0x42);
          res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': String(payload.length) });
          res.end(payload);
          return;
        }
        if (req.url === '/hang.jpg') {
          // Simula servidor colgado sin responder
          return;
        }
        res.writeHead(404);
        res.end();
      });

      await new Promise(r => imgServer.listen(0, '127.0.0.1', r));
      const port = imgServer.address().port;

      const tooBigStream = await saintManager.downloadImageAsDataUrl(`http://127.0.0.1:${port}/large-stream.jpg`, 0, 2000);
      assert.strictEqual(tooBigStream, '', 'Imagen >2 MiB en streaming debe resolver limpio con "" sin colgar');

      const tooBigHeader = await saintManager.downloadImageAsDataUrl(`http://127.0.0.1:${port}/large-header.jpg`, 0, 2000);
      assert.strictEqual(tooBigHeader, '', 'Imagen >2 MiB por Content-Length debe resolver limpio con ""');

      const hungImg = await saintManager.downloadImageAsDataUrl(`http://127.0.0.1:${port}/hang.jpg`, 0, 60);
      assert.strictEqual(hungImg, '', 'Imagen colgada debe abortar por timeout y resolver ""');

      const okImg = await saintManager.downloadImageAsDataUrl(`http://127.0.0.1:${port}/small.png`, 0, 2000);
      assert(okImg.startsWith('data:image/png;base64,'), 'Imagen válida <=2 MiB debe devolver Data URL');

      // Timeouts con AbortController en fetchSaintImage, fetchFromEvangelizo y fetchEvangelizoText
      const seenSignals = [];
      global.fetch = (_url, opts = {}) => new Promise((_resolve, reject) => {
        seenSignals.push(Boolean(opts && opts.signal));
        if (opts && opts.signal) {
          opts.signal.addEventListener('abort', () => reject(new Error('Aborted')), { once: true });
        }
      });

      const saintTimeoutRes = await saintManager.fetchFromEvangelizo(new Date(), 40);
      assert.strictEqual(saintTimeoutRes, null);
      const imgTimeoutRes = await saintManager.fetchSaintImage('San Lucas', 40);
      assert.strictEqual(imgTimeoutRes, null);
      const readingTimeoutRes = await readingManager.fetchEvangelizoText('date=20261015&lang=SP&type=reading&content=GSP', 40);
      assert.strictEqual(readingTimeoutRes, null);
      assert(seenSignals.length >= 3 && seenSignals.every(Boolean), 'Todos los fetch deben recibir AbortSignal');
    } finally {
      global.fetch = origFetch;
      if (imgServer) {
        await new Promise(r => imgServer.close(() => r()));
      }
    }
  }

  console.log('prod-electron.test.js: todas las aserciones pasaron.');
}

runTests().catch((err) => {
  console.error('FALLO en prod-electron.test.js:', err);
  process.exit(1);
});
