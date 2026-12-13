/**
 * main.js - Proceso Principal de Organizador Pastoral
 * Desarrollado para pastoral educativa católica (espiritualidad dominicana).
 * Incluye soporte nativo para Google Login OAuth 2.0 y Google Gemini Oficial.
 * Autor: Manuel Guia
 */

const { app, BrowserWindow, ipcMain, dialog, shell, Notification, Menu, MenuItem, safeStorage, Tray, nativeImage, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const pkgInfo = require('./package.json');
const cloudManager = require('./cloud-manager');
const saintManager = require('./saint-manager');
const readingManager = require('./reading-manager');
const songData = require('./song-data');
const liturgicalTemplates = require('./liturgical-templates');

// Estado de la ventana, proyector externo, bandeja, actualizaciones y servidor local
let mainWindow = null;
let projectorWindow = null;
let lastProjectorState = null;
let tray = null;
let isQuitting = false;
let minimizeToTrayEnabled = false;
let currentChatAbortController = null;
let localServer = null;
let localServerPort = null;
let autoUpdaterInstance = null;
let autoUpdaterWired = false;

function getCurrentAppVersion() {
  try {
    if (app && typeof app.getVersion === 'function') {
      const v = app.getVersion();
      if (v && typeof v === 'string') return v;
    }
  } catch (_) {}
  return pkgInfo.version || '2.8.0';
}

let updateState = {
  supported: false,
  platform: 'desktop',
  currentVersion: getCurrentAppVersion(),
  status: 'idle', // 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error' | 'unsupported'
  availableVersion: '',
  progress: 0,
  releaseNotes: '',
  message: '',
  error: '',
  checkedAt: null
};

// Mutex async en memoria para serializar operaciones read-modify-write en disco
let dataLockQueue = Promise.resolve();

function withDataLock(fn) {
  const run = dataLockQueue.then(() => fn());
  dataLockQueue = run.catch(() => {});
  return run;
}

const PREFERRED_LOCAL_PORTS = [45873, 45874, 45875, 45876, 45877, 45878, 45879, 45880];

function listenOnPreferredPorts(server, host = '127.0.0.1', preferredPorts = PREFERRED_LOCAL_PORTS) {
  const candidates = [...preferredPorts, 0];
  return new Promise((resolve, reject) => {
    let idx = 0;

    const tryNext = () => {
      if (idx >= candidates.length) {
        reject(new Error('No se pudo iniciar el servidor local en ningún puerto disponible.'));
        return;
      }
      const port = candidates[idx++];

      const onError = (err) => {
        server.removeListener('listening', onListening);
        if ((err.code === 'EADDRINUSE' || err.code === 'EACCES') && idx < candidates.length) {
          tryNext();
        } else {
          reject(err);
        }
      };

      const onListening = () => {
        server.removeListener('error', onError);
        const addr = server.address();
        resolve(addr && typeof addr === 'object' ? addr.port : port);
      };

      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    };

    tryNext();
  });
}

/**
 * Servidor HTTP loopback ultraligero para que Firebase Auth opere bajo http://localhost
 * en vez de file:// (lo que resuelve auth/operation-not-supported-in-this-environment).
 */
async function startLocalServer() {
  if (localServerPort) return localServerPort;

  const mimeTypes = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon'
  };

  const rendererRoot = path.resolve(__dirname, 'renderer');
  localServer = http.createServer((req, res) => {
      let cleanUrl = (req.url || '/').split('?')[0];
      try {
        cleanUrl = decodeURIComponent(cleanUrl);
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        res.end('Bad Request');
        return;
      }
      if (cleanUrl === '/' || cleanUrl === '') cleanUrl = '/index.html';
      const relPath = cleanUrl.replace(/^[/\\]+/, '');
      const filePath = path.resolve(rendererRoot, relPath);
      if (filePath !== rendererRoot && !filePath.startsWith(rendererRoot + path.sep)) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('Forbidden');
        return;
      }

      fs.readFile(filePath, (err, data) => {
        if (err) {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('Not Found');
          return;
        }
        const ext = path.extname(filePath).toLowerCase();
        const headers = {
          'Content-Type': mimeTypes[ext] || 'application/octet-stream',
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'DENY',
          'Referrer-Policy': 'strict-origin-when-cross-origin'
        };
        if (ext === '.html') {
          headers['Content-Security-Policy'] = "default-src 'self' data: blob: https:; img-src 'self' data: blob: https:; style-src 'self' 'unsafe-inline' https:; font-src 'self' data: https:; script-src 'self' https://www.gstatic.com https://apis.google.com https://*.firebaseapp.com https://*.googleapis.com https://accounts.google.com https://cdnjs.cloudflare.com; worker-src 'self' blob:; frame-src 'self' https: https://*.firebaseapp.com https://accounts.google.com; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; connect-src 'self' https: wss:;";
        }
        const origin = req.headers.origin;
        if (origin && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)) {
          headers['Access-Control-Allow-Origin'] = origin;
          headers['Vary'] = 'Origin';
        }
        res.writeHead(200, headers);
        res.end(data);
      });
    });

  const port = await listenOnPreferredPorts(localServer, '127.0.0.1', PREFERRED_LOCAL_PORTS);
  localServerPort = port;
  return port;
}

// Rutas de almacenamiento
const userDataPath = app.getPath('userData');
const dataFilePath = path.join(userDataPath, 'pastoral-data.json');
const backupsDir = path.join(userDataPath, 'backups');
const logsDir = path.join(userDataPath, 'logs');

// Estructura por defecto según la especificación
const DEFAULT_DATA = {
  deletedIds: {},
  notes: [],
  events: [],
  tasks: [],
  groups: [],
  persons: [],
  chat: [],
  songs: songData.DEFAULT_SONGS,
  liturgicalScripts: [],
  attendance: [],
  finance: [],
  saintOfTheDay: null,
  dailyReadings: null,
  settings: {
    pastorName: 'Agente Pastoral',
    schoolName: 'Colegio Católico',
    theme: 'light',
    colorPalette: 'amber', // 'amber' | 'emerald' | 'sky' | 'purple' | 'rose' | 'orange' | 'cyan' | 'custom'
    customColor: '#d97706',
    backgroundStyle: 'tinted', // 'tinted' | 'neutral'
    showWelcome: true,
    notifications: true,
    minimizeToTray: false,
    reminderDaysBefore: 3,
    workspace: {
      id: '',
      name: '',
      role: 'coordinador'
    },
    cloud: {
      provider: 'gemini', // 'gemini' | 'openrouter'
      apiKey: '',
      model: 'gemini-2.5-flash'
    }
  }
};

const DELETED_ID_TTL_MS = 90 * 24 * 60 * 60 * 1000;

let unrecoveredEncryptedApiKey = null;

function encryptSecret(plain) {
  if (!plain || typeof plain !== 'string') return '';
  if (plain.startsWith('enc:')) return plain;
  try {
    if (safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable()) {
      return 'enc:' + safeStorage.encryptString(plain).toString('base64');
    }
    console.warn('[main] safeStorage no disponible; no se guardará el secreto en texto plano.');
  } catch (err) {
    console.warn('[main] safeStorage.encryptString falló; se omite guardado en texto plano:', err.message);
  }
  return '';
}

function decryptSecretWithStatus(stored) {
  if (!stored || typeof stored !== 'string') {
    return { ok: true, value: '', wasEncrypted: false, rawEncrypted: null };
  }
  if (!stored.startsWith('enc:')) {
    return { ok: true, value: stored, wasEncrypted: false, rawEncrypted: null };
  }
  try {
    if (safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable()) {
      const value = safeStorage.decryptString(Buffer.from(stored.slice(4), 'base64'));
      return { ok: true, value, wasEncrypted: true, rawEncrypted: stored };
    }
    console.warn('[main] safeStorage no disponible para descifrar secreto; se preserva valor cifrado.');
  } catch (err) {
    console.warn('[main] No se pudo descifrar secreto guardado:', err.message);
  }
  return { ok: false, value: '', wasEncrypted: true, rawEncrypted: stored };
}

function decryptSecret(stored) {
  return decryptSecretWithStatus(stored).value;
}

function pruneDeletedIds(deletedIds, now = Date.now()) {
  if (!deletedIds || typeof deletedIds !== 'object' || Array.isArray(deletedIds)) return {};
  const pruned = {};
  for (const [id, ts] of Object.entries(deletedIds)) {
    const num = Number(ts);
    if (Number.isFinite(num) && num > 0 && (now - num) <= DELETED_ID_TTL_MS) {
      pruned[id] = num;
    }
  }
  return pruned;
}

function cloneDeep(value) {
  return JSON.parse(JSON.stringify(value));
}

function formatLocalDateYMD(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function normalizeYmdDate(rawDate) {
  if (!rawDate || typeof rawDate !== 'string') return rawDate;
  const trimmed = rawDate.trim();
  const match = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!match) return trimmed;
  return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
}

function resolveSafeChildPath(baseDir, filename) {
  if (!filename || typeof filename !== 'string') return null;
  const cleanName = path.basename(filename);
  if (cleanName !== filename || !cleanName.endsWith('.json')) return null;
  const root = path.resolve(baseDir);
  const resolved = path.resolve(root, cleanName);
  if (!resolved.startsWith(root + path.sep)) return null;
  return resolved;
}

function recordDeletedId(data, id) {
  if (!data || !id) return;
  if (!data.deletedIds || typeof data.deletedIds !== 'object' || Array.isArray(data.deletedIds)) {
    data.deletedIds = {};
  }
  data.deletedIds[id] = Date.now();
}

/**
 * Asegura la existencia de directorios necesarios.
 */
function ensureDirectories() {
  if (!fs.existsSync(backupsDir)) {
    fs.mkdirSync(backupsDir, { recursive: true });
  }
  if (!fs.existsSync(logsDir)) {
    fs.mkdirSync(logsDir, { recursive: true });
  }
}

/**
 * Logger rotativo de errores del proceso principal (5 archivos x 1 MB en userData/logs).
 */
function redactLogText(input) {
  let str = String(input === undefined || input === null ? '' : input);
  str = str.replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_API_KEY]');
  str = str.replace(/\bAQ\.[0-9A-Za-z_.-]{16,}/g, '[REDACTED_API_KEY]');
  str = str.replace(/\bsk-[0-9A-Za-z_-]{16,}/g, '[REDACTED_API_KEY]');
  str = str.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED_TOKEN]');
  str = str.replace(/((?:api[-_]?key|token|secret|password)\s*[:=]\s*["']?)([^"'\s&,}\]]{4,})(["']?)/gi, '$1[REDACTED]$3');
  str = str.replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[REDACTED_EMAIL]');
  return str;
}

function createRotatingFileLogger(targetDir, options = {}) {
  const maxFileBytes = Number(options.maxFileBytes) > 0 ? Number(options.maxFileBytes) : (1024 * 1024);
  const maxFiles = Number(options.maxFiles) > 0 ? Number(options.maxFiles) : 5;
  const baseName = options.baseName || 'main';
  const activePath = path.join(targetDir, `${baseName}.log`);

  const rotatedPath = (idx) => path.join(targetDir, `${baseName}.${idx}.log`);

  function rotateIfNeeded(incomingBytes) {
    if (!fs.existsSync(activePath)) return;
    const size = fs.statSync(activePath).size;
    if (size + incomingBytes <= maxFileBytes) return;

    const oldestIdx = maxFiles - 1;
    if (oldestIdx >= 1 && fs.existsSync(rotatedPath(oldestIdx))) {
      fs.unlinkSync(rotatedPath(oldestIdx));
    }
    for (let i = oldestIdx - 1; i >= 1; i--) {
      const src = rotatedPath(i);
      const dst = rotatedPath(i + 1);
      if (fs.existsSync(src)) {
        fs.renameSync(src, dst);
      }
    }
    if (maxFiles > 1) {
      fs.renameSync(activePath, rotatedPath(1));
    } else {
      fs.unlinkSync(activePath);
    }
  }

  function formatArg(arg) {
    if (arg instanceof Error) {
      return `${arg.name || 'Error'}: ${arg.message}\n${arg.stack || ''}`;
    }
    if (typeof arg === 'object' && arg !== null) {
      try {
        return JSON.stringify(arg);
      } catch (_) {
        return String(arg);
      }
    }
    return String(arg);
  }

  function write(level, ...args) {
    try {
      const parentDir = path.dirname(targetDir);
      if (!fs.existsSync(parentDir)) {
        return false;
      }
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      const message = redactLogText(args.map(formatArg).join(' '));
      const line = `[${new Date().toISOString()}] [${String(level || 'ERROR').toUpperCase()}] ${message}\n`;
      const bytes = Buffer.byteLength(line, 'utf8');
      rotateIfNeeded(bytes);
      fs.appendFileSync(activePath, line, 'utf8');
      return true;
    } catch (_) {
      return false;
    }
  }

  return {
    dir: targetDir,
    activePath,
    maxFileBytes,
    maxFiles,
    write,
    error: (...args) => write('ERROR', ...args),
    warn: (...args) => write('WARN', ...args),
    info: (...args) => write('INFO', ...args)
  };
}

const mainLogger = createRotatingFileLogger(logsDir, { maxFileBytes: 1024 * 1024, maxFiles: 5 });

(function attachMainErrorLogging() {
  if (!globalThis.__pastoralOrigConsoleError) {
    globalThis.__pastoralOrigConsoleError = console.error.bind(console);
  }
  const origConsoleError = globalThis.__pastoralOrigConsoleError;
  let writing = false;
  console.error = (...args) => {
    if (!writing && globalThis.__pastoralActiveMainLogger) {
      writing = true;
      try {
        globalThis.__pastoralActiveMainLogger.error(...args);
      } finally {
        writing = false;
      }
    }
    return origConsoleError(...args);
  };
  globalThis.__pastoralActiveMainLogger = mainLogger;

  if (globalThis.__pastoralMainUncaughtHandler) {
    process.removeListener('uncaughtException', globalThis.__pastoralMainUncaughtHandler);
  }
  if (globalThis.__pastoralMainRejectionHandler) {
    process.removeListener('unhandledRejection', globalThis.__pastoralMainRejectionHandler);
  }
  globalThis.__pastoralMainUncaughtHandler = (err) => {
    mainLogger.error('[uncaughtException]', err);
    origConsoleError('[main] uncaughtException:', err);
  };
  globalThis.__pastoralMainRejectionHandler = (reason) => {
    mainLogger.error('[unhandledRejection]', reason);
    origConsoleError('[main] unhandledRejection:', reason);
  };
  process.on('uncaughtException', globalThis.__pastoralMainUncaughtHandler);
  process.on('unhandledRejection', globalThis.__pastoralMainRejectionHandler);
})();

/**
 * Migración por mezcla superficial (shallow merge sobre valores por defecto).
 */
function shallowMerge(defaults, target) {
  if (!target || typeof target !== 'object') return cloneDeep(defaults);
  const base = cloneDeep(defaults);
  const merged = { ...base, ...target };
  if (target.settings && typeof target.settings === 'object') {
    merged.settings = { ...base.settings, ...target.settings };
    if (target.settings.cloud && typeof target.settings.cloud === 'object') {
      merged.settings.cloud = { ...base.settings.cloud, ...target.settings.cloud };
    }
    if (target.settings.workspace && typeof target.settings.workspace === 'object') {
      merged.settings.workspace = { ...base.settings.workspace, ...target.settings.workspace };
    }
  }
  merged.deletedIds = pruneDeletedIds(merged.deletedIds);
  // Descifrar clave API en memoria y normalizar configuración IA
  let unrecoveredEncrypted = null;
  if (merged.settings && merged.settings.cloud) {
    const c = merged.settings.cloud;
    const dec = decryptSecretWithStatus(c.apiKey);
    c.apiKey = dec.value;
    if (!dec.ok && dec.rawEncrypted) {
      unrecoveredEncrypted = dec.rawEncrypted;
    }
    // Si tiene clave de Gemini (AQ. o AIza) pero el proveedor no estaba en gemini, ajustarlo
    if (c.apiKey && (c.apiKey.startsWith('AQ.') || c.apiKey.startsWith('AIza'))) {
      c.provider = 'gemini';
    }
    // Normalizar modelos de Gemini a gemini-2.5-flash si no es válido o es antiguo/hallucinado
    if (c.provider === 'gemini') {
      if (!c.model || c.model === 'gemini-3.8-flash' || c.model === 'gemini-flash-latest' || c.model.includes('llama') || c.model.includes('nemotron')) {
        c.model = 'gemini-2.5-flash';
      }
    }
  }
  ['notes', 'events', 'tasks', 'groups', 'persons', 'chat'].forEach(key => {
    if (!Array.isArray(merged[key])) merged[key] = [];
  });
  if (!Array.isArray(merged.songs) || merged.songs.length === 0) {
    merged.songs = cloneDeep(songData.DEFAULT_SONGS);
  } else {
    // Sincronización segura de cantos semilla: completar metadatos faltantes sin pisar cantos editados por el usuario
    const defaultMap = new Map(songData.DEFAULT_SONGS.map(s => [s.id, s]));
    merged.songs = merged.songs.filter(Boolean).map(s => {
      if (s && defaultMap.has(s.id)) {
        const def = defaultMap.get(s.id);
        const hasLyrics = Boolean(s.lyricsWithChords && String(s.lyricsWithChords).trim());
        return {
          ...def,
          ...s,
          lyricsWithChords: hasLyrics ? s.lyricsWithChords : def.lyricsWithChords,
          key: s.key || def.key,
          tempo: s.tempo !== undefined ? s.tempo : def.tempo
        };
      }
      return s;
    });
  }
  if (!Array.isArray(merged.liturgicalScripts)) {
    merged.liturgicalScripts = [];
  } else {
    // Las plantillas son un catálogo independiente y NO son misas registradas: filtrarlas si quedaron de versiones previas
    merged.liturgicalScripts = merged.liturgicalScripts.filter(s => s && s.id && !s.id.startsWith('template-'));
  }
  if (unrecoveredEncrypted && merged.settings?.cloud) {
    Object.defineProperty(merged.settings.cloud, '__unrecoveredEncryptedApiKey', {
      value: unrecoveredEncrypted,
      enumerable: false,
      configurable: true
    });
  }
  return merged;
}

/**
 * Respalda un archivo pastoral-data.json corrupto e intenta recuperar el backup válido más reciente.
 */
function backupCorruptDataFile() {
  if (!fs.existsSync(dataFilePath)) return null;
  let ts = Date.now();
  let corruptPath = path.join(userDataPath, `pastoral-data.corrupt-${ts}.json`);
  while (fs.existsSync(corruptPath)) {
    ts += 1;
    corruptPath = path.join(userDataPath, `pastoral-data.corrupt-${ts}.json`);
  }
  try {
    fs.copyFileSync(dataFilePath, corruptPath);
    return corruptPath;
  } catch (copyErr) {
    console.error('No se pudo respaldar archivo corrupto:', copyErr);
    return null;
  }
}

function recoverFromLatestValidBackup() {
  if (!fs.existsSync(backupsDir)) return null;
  const candidates = fs.readdirSync(backupsDir)
    .filter(f => f.startsWith('pastoral-') && f.endsWith('.json'))
    .map(f => {
      const full = path.join(backupsDir, f);
      return { name: f, path: full, time: fs.statSync(full).mtime.getTime() };
    })
    .sort((a, b) => (b.time - a.time) || b.name.localeCompare(a.name));

  for (const candidate of candidates) {
    try {
      const raw = fs.readFileSync(candidate.path, 'utf-8');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        continue;
      }
      const recovered = shallowMerge(DEFAULT_DATA, parsed);
      unrecoveredEncryptedApiKey = recovered?.settings?.cloud?.__unrecoveredEncryptedApiKey || null;
      saveDataAtomic(recovered);
      console.warn('[main] Recuperado pastoral-data.json desde respaldo válido:', candidate.name);
      return recovered;
    } catch (_) {
      // Continuar con el siguiente respaldo más reciente
    }
  }
  return null;
}

/**
 * Carga los datos de pastoral-data.json. Si está corrupto, respalda el archivo dañado
 * e intenta recuperar el backup válido más reciente antes de usar DEFAULT_DATA.
 */
function loadData() {
  ensureDirectories();
  if (fs.existsSync(dataFilePath)) {
    try {
      const raw = fs.readFileSync(dataFilePath, 'utf-8');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Estructura JSON raíz inválida en pastoral-data.json');
      }
      const merged = shallowMerge(DEFAULT_DATA, parsed);
      unrecoveredEncryptedApiKey = merged?.settings?.cloud?.__unrecoveredEncryptedApiKey || null;
      minimizeToTrayEnabled = Boolean(merged?.settings?.minimizeToTray);
      return merged;
    } catch (err) {
      console.error('Error al cargar pastoral-data.json:', err);
      backupCorruptDataFile();
      const recovered = recoverFromLatestValidBackup();
      if (recovered) {
        return recovered;
      }
    }
  }
  const initialData = cloneDeep(DEFAULT_DATA);
  unrecoveredEncryptedApiKey = null;
  minimizeToTrayEnabled = Boolean(initialData?.settings?.minimizeToTray);
  saveDataAtomic(initialData);
  return initialData;
}

/**
 * Guarda los datos de forma atómica (escribe a .tmp y renombra),
 * cifrando la clave API en reposo y purgando tombstones expirados (>90 días).
 */
function saveDataAtomic(data) {
  ensureDirectories();
  const payload = cloneDeep(data || DEFAULT_DATA);
  minimizeToTrayEnabled = Boolean(payload?.settings?.minimizeToTray);
  payload.deletedIds = pruneDeletedIds(payload.deletedIds);
  if (payload.settings && payload.settings.cloud && typeof payload.settings.cloud.apiKey === 'string') {
    const rawKey = payload.settings.cloud.apiKey;
    if (rawKey === '') {
      if (unrecoveredEncryptedApiKey) {
        payload.settings.cloud.apiKey = unrecoveredEncryptedApiKey;
      }
    } else {
      const encrypted = encryptSecret(rawKey);
      if (encrypted) {
        payload.settings.cloud.apiKey = encrypted;
        unrecoveredEncryptedApiKey = null;
      } else {
        // Nunca escribir la clave en texto plano si safeStorage falla
        payload.settings.cloud.apiKey = unrecoveredEncryptedApiKey || '';
      }
    }
  }
  const tmpPath = `${dataFilePath}.tmp`;
  const jsonContent = JSON.stringify(payload, null, 2);
  try {
    fs.writeFileSync(tmpPath, jsonContent, 'utf-8');
    fs.renameSync(tmpPath, dataFilePath);
    return { success: true };
  } catch (err) {
    console.error('Error en guardado atómico:', err);
    if (fs.existsSync(tmpPath)) {
      try { fs.unlinkSync(tmpPath); } catch (_) {}
    }
    throw err;
  }
}

/**
 * Fusión no destructiva por ID para importación de respaldos (conserva registros existentes).
 */
function mergeBackupData(existingLocal, importedRaw) {
  if (!importedRaw || typeof importedRaw !== 'object' || Array.isArray(importedRaw)) {
    throw new Error('El archivo de respaldo no contiene un objeto JSON válido.');
  }
  const baseLocal = existingLocal && typeof existingLocal === 'object' ? cloneDeep(existingLocal) : cloneDeep(DEFAULT_DATA);
  const incoming = cloneDeep(importedRaw);

  const mergeCollectionById = (existingArr, importedArr) => {
    const result = [];
    const seenIds = new Set();
    for (const item of (Array.isArray(existingArr) ? existingArr : [])) {
      if (!item || typeof item !== 'object') continue;
      if (item.id !== undefined && item.id !== null) {
        const idKey = String(item.id);
        if (seenIds.has(idKey)) continue;
        seenIds.add(idKey);
      }
      result.push(cloneDeep(item));
    }
    for (const item of (Array.isArray(importedArr) ? importedArr : [])) {
      if (!item || typeof item !== 'object') continue;
      if (item.id !== undefined && item.id !== null) {
        const idKey = String(item.id);
        if (seenIds.has(idKey)) continue;
        seenIds.add(idKey);
      }
      result.push(cloneDeep(item));
    }
    return result;
  };

  const mergeChat = (existingChat, importedChat) => {
    const result = [];
    const seen = new Set();
    const pushItem = (msg) => {
      if (!msg || typeof msg !== 'object') return;
      const key = msg.id !== undefined && msg.id !== null ? `id:${msg.id}` : `raw:${JSON.stringify(msg)}`;
      if (seen.has(key)) return;
      seen.add(key);
      result.push(cloneDeep(msg));
    };
    (Array.isArray(existingChat) ? existingChat : []).forEach(pushItem);
    (Array.isArray(importedChat) ? importedChat : []).forEach(pushItem);
    return result;
  };

  const merged = {
    ...baseLocal,
    notes: mergeCollectionById(baseLocal.notes, incoming.notes),
    events: mergeCollectionById(baseLocal.events, incoming.events),
    tasks: mergeCollectionById(baseLocal.tasks, incoming.tasks),
    groups: mergeCollectionById(baseLocal.groups, incoming.groups),
    persons: mergeCollectionById(baseLocal.persons || baseLocal.people, incoming.persons || incoming.people),
    songs: Array.isArray(incoming.songs) && incoming.songs.length > 0
      ? mergeCollectionById(baseLocal.songs, incoming.songs)
      : (Array.isArray(baseLocal.songs) ? baseLocal.songs : cloneDeep(songData.DEFAULT_SONGS)),
    liturgicalScripts: mergeCollectionById(baseLocal.liturgicalScripts, incoming.liturgicalScripts)
      .filter(s => s && s.id && !String(s.id).startsWith('template-')),
    attendance: mergeCollectionById(baseLocal.attendance, incoming.attendance),
    finance: mergeCollectionById(baseLocal.finance, incoming.finance),
    chat: mergeChat(baseLocal.chat, incoming.chat),
    saintOfTheDay: baseLocal.saintOfTheDay || incoming.saintOfTheDay || null,
    dailyReadings: baseLocal.dailyReadings || incoming.dailyReadings || null
  };

  const mergedDeleted = pruneDeletedIds({
    ...(incoming.deletedIds && typeof incoming.deletedIds === 'object' ? incoming.deletedIds : {}),
    ...(baseLocal.deletedIds && typeof baseLocal.deletedIds === 'object' ? baseLocal.deletedIds : {})
  });
  ['notes', 'events', 'tasks', 'groups', 'persons', 'songs', 'liturgicalScripts', 'attendance', 'finance'].forEach(col => {
    (merged[col] || []).forEach(item => {
      if (item && item.id) delete mergedDeleted[String(item.id)];
    });
  });
  merged.deletedIds = mergedDeleted;

  const localSettings = (baseLocal.settings && typeof baseLocal.settings === 'object') ? baseLocal.settings : {};
  const incomingSettings = (incoming.settings && typeof incoming.settings === 'object') ? incoming.settings : {};
  const decryptedIncomingKey = decryptSecret(incomingSettings?.cloud?.apiKey || '');
  const preservedApiKey = (localSettings.cloud && localSettings.cloud.apiKey) ? localSettings.cloud.apiKey : decryptedIncomingKey;

  merged.settings = {
    ...incomingSettings,
    ...localSettings,
    workspace: {
      ...(incomingSettings.workspace || {}),
      ...(localSettings.workspace || {})
    },
    cloud: {
      ...(incomingSettings.cloud || {}),
      ...(localSettings.cloud || {}),
      apiKey: preservedApiKey
    }
  };

  const normalized = shallowMerge(DEFAULT_DATA, merged);
  if (unrecoveredEncryptedApiKey && normalized.settings?.cloud && !normalized.settings.cloud.apiKey) {
    Object.defineProperty(normalized.settings.cloud, '__unrecoveredEncryptedApiKey', {
      value: unrecoveredEncryptedApiKey,
      enumerable: false,
      configurable: true
    });
  }
  return normalized;
}

/**
 * Realiza una copia de seguridad automática diaria y conserva las últimas 30.
 */
function checkDailyBackup() {
  ensureDirectories();
  const todayStr = formatLocalDateYMD(new Date());
  const todayBackupPath = path.join(backupsDir, `pastoral-${todayStr}.json`);

  if (!fs.existsSync(todayBackupPath) && fs.existsSync(dataFilePath)) {
    try {
      fs.copyFileSync(dataFilePath, todayBackupPath);
      cleanOldBackups();
    } catch (e) {
      console.error('Error creando copia de seguridad automática:', e);
    }
  }
}

/**
 * Conserva únicamente las últimas 30 copias de seguridad en backupsDir.
 */
function cleanOldBackups() {
  try {
    const files = fs.readdirSync(backupsDir)
      .filter(f => f.startsWith('pastoral-') && f.endsWith('.json'))
      .map(f => {
        const full = path.join(backupsDir, f);
        return { name: f, path: full, time: fs.statSync(full).mtime.getTime() };
      })
      .sort((a, b) => b.time - a.time);

    if (files.length > 30) {
      const toDelete = files.slice(30);
      toDelete.forEach(file => {
        try { fs.unlinkSync(file.path); } catch (_) {}
      });
    }
  } catch (e) {
    console.error('Error limpiando backups antiguos:', e);
  }
}

function isSafeHttpUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch (_) {
    return false;
  }
}

function isAllowedAuthPopupUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = (parsed.hostname || '').toLowerCase();
    return host === 'accounts.google.com' ||
      host === 'firebaseapp.com' ||
      host.endsWith('.firebaseapp.com');
  } catch (_) {
    return false;
  }
}

function isAllowedLocalNavigation(rawUrl, localPort) {
  if (!rawUrl || typeof rawUrl !== 'string' || !localPort) return false;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') &&
      parsed.port === String(localPort);
  } catch (_) {
    return false;
  }
}

function evaluateWindowOpen(url, openExternalFn) {
  if (isAllowedAuthPopupUrl(url)) {
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true
        }
      }
    };
  }
  if (isSafeHttpUrl(url) && typeof openExternalFn === 'function') {
    Promise.resolve(openExternalFn(url)).catch(() => {});
  }
  return { action: 'deny' };
}

/**
 * Crea la ventana principal de la aplicación.
 */
async function createWindow() {
  const port = await startLocalServer();

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 800,
    minHeight: 560,
    title: 'Organizador Pastoral',
    backgroundColor: '#0f172a',
    icon: path.join(__dirname, 'build', 'icon.ico'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.loadURL(`http://localhost:${port}/index.html`);

  // Permitir ventana emergente de autenticación de Google y Firebase; validar http/https para enlaces externos
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    return evaluateWindowOpen(url, (safeUrl) => shell.openExternal(safeUrl));
  });

  // Bloquear navegación de la ventana principal fuera del origen local
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedLocalNavigation(url, port)) {
      if (event && typeof event.preventDefault === 'function') {
        event.preventDefault();
      }
    }
  });

  // Menú contextual nativo para copiar/cortar/pegar en selecciones y campos editables
  mainWindow.webContents.on('context-menu', (event, params) => {
    const menu = new Menu();
    if (params.selectionText && params.selectionText.trim().length > 0) {
      menu.append(new MenuItem({ role: 'copy', label: 'Copiar' }));
      menu.append(new MenuItem({ role: 'selectAll', label: 'Seleccionar todo' }));
    } else if (params.isEditable) {
      menu.append(new MenuItem({ role: 'undo', label: 'Deshacer' }));
      menu.append(new MenuItem({ role: 'redo', label: 'Rehacer' }));
      menu.append(new MenuItem({ type: 'separator' }));
      menu.append(new MenuItem({ role: 'cut', label: 'Cortar' }));
      menu.append(new MenuItem({ role: 'copy', label: 'Copiar' }));
      menu.append(new MenuItem({ role: 'paste', label: 'Pegar' }));
      menu.append(new MenuItem({ type: 'separator' }));
      menu.append(new MenuItem({ role: 'selectAll', label: 'Seleccionar todo' }));
    }
    if (menu.items.length > 0) {
      menu.popup({ window: mainWindow });
    }
  });

  mainWindow.on('close', (event) => {
    handleWindowCloseToTray(event, mainWindow);
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    closeExternalProjectorWindow();
    if (currentChatAbortController) {
      currentChatAbortController.abort();
      currentChatAbortController = null;
    }
  });

  if (mainWindow.webContents && typeof mainWindow.webContents.on === 'function') {
    mainWindow.webContents.on('render-process-gone', (_event, details) => {
      mainLogger.error('[render-process-gone]', details);
    });
  }
}

function showAndFocusMainWindow() {
  if (!mainWindow || (typeof mainWindow.isDestroyed === 'function' && mainWindow.isDestroyed())) {
    createWindow();
    return;
  }
  try {
    if (typeof mainWindow.isMinimized === 'function' && mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    if (typeof mainWindow.show === 'function') {
      mainWindow.show();
    }
    if (typeof mainWindow.focus === 'function') {
      mainWindow.focus();
    }
  } catch (err) {
    mainLogger.warn('[tray] No se pudo enfocar mainWindow:', err.message);
  }
}

function dispatchAppAction(action, payload = {}) {
  showAndFocusMainWindow();
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents && typeof mainWindow.webContents.send === 'function') {
    mainWindow.webContents.send('pastoral:app-action', { action, ...payload });
  }
}

function handleWindowCloseToTray(event, win = mainWindow) {
  if (!isQuitting && minimizeToTrayEnabled && tray && win && (typeof win.isDestroyed !== 'function' || !win.isDestroyed())) {
    if (event && typeof event.preventDefault === 'function') {
      event.preventDefault();
    }
    if (typeof win.hide === 'function') {
      win.hide();
    }
    return true;
  }
  return false;
}

function createTray() {
  if (tray || typeof Tray !== 'function') return tray;
  try {
    const icoPath = path.join(__dirname, 'build', 'icon.ico');
    const pngPath = path.join(__dirname, 'build', 'icon.png');
    const chosenPath = fs.existsSync(icoPath) ? icoPath : (fs.existsSync(pngPath) ? pngPath : icoPath);
    let trayIcon = chosenPath;
    if (nativeImage && typeof nativeImage.createFromPath === 'function') {
      const img = nativeImage.createFromPath(chosenPath);
      if (img && (typeof img.isEmpty !== 'function' || !img.isEmpty())) {
        trayIcon = img;
      }
    }
    tray = new Tray(trayIcon);
    if (typeof tray.setToolTip === 'function') {
      tray.setToolTip('Organizador Pastoral');
    }
    if (Menu && typeof Menu.buildFromTemplate === 'function' && typeof tray.setContextMenu === 'function') {
      const contextMenu = Menu.buildFromTemplate([
        { label: 'Abrir Organizador Pastoral', click: () => showAndFocusMainWindow() },
        { type: 'separator' },
        { label: 'Nuevo evento', click: () => dispatchAppAction('new-event') },
        { label: 'Nueva nota', click: () => dispatchAppAction('new-note') },
        { type: 'separator' },
        {
          label: 'Comprobar actualizaciones',
          click: () => {
            showAndFocusMainWindow();
            checkForAppUpdates({ manual: true }).catch(() => {});
          }
        },
        { type: 'separator' },
        {
          label: 'Salir',
          click: () => {
            isQuitting = true;
            app.quit();
          }
        }
      ]);
      tray.setContextMenu(contextMenu);
    }
    if (typeof tray.on === 'function') {
      tray.on('click', () => showAndFocusMainWindow());
      tray.on('double-click', () => showAndFocusMainWindow());
    }
    return tray;
  } catch (err) {
    mainLogger.warn('[tray] No se pudo inicializar bandeja del sistema:', err.message);
    tray = null;
    return null;
  }
}

function emitUpdateStatus(patch = {}) {
  updateState = {
    ...updateState,
    ...patch,
    currentVersion: getCurrentAppVersion()
  };
  if (mainWindow && (typeof mainWindow.isDestroyed !== 'function' || !mainWindow.isDestroyed()) && mainWindow.webContents && typeof mainWindow.webContents.send === 'function') {
    mainWindow.webContents.send('pastoral:update-status', { ...updateState });
  }
  return { ...updateState };
}

function getUpdateState() {
  return {
    ...updateState,
    supported: Boolean(app && app.isPackaged && getAutoUpdater()),
    currentVersion: getCurrentAppVersion()
  };
}

function getAutoUpdater() {
  if (autoUpdaterInstance) return autoUpdaterInstance;
  try {
    const mod = require('electron-updater');
    if (mod && mod.autoUpdater) {
      autoUpdaterInstance = mod.autoUpdater;
      return autoUpdaterInstance;
    }
  } catch (err) {
    mainLogger.warn('[updater] electron-updater no disponible:', err.message);
  }
  return null;
}

function normalizeReleaseNotes(notes) {
  if (!notes) return '';
  if (typeof notes === 'string') return notes.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 600);
  if (Array.isArray(notes)) {
    return notes.map((n) => (typeof n === 'string' ? n : (n?.note || ''))).join(' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 600);
  }
  return '';
}

function setupAutoUpdater(injectedUpdater = null) {
  const updater = injectedUpdater || getAutoUpdater();
  if (!updater) return null;
  if (injectedUpdater) {
    autoUpdaterInstance = injectedUpdater;
    autoUpdaterWired = false;
  }
  if (autoUpdaterWired) return updater;

  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = true;

  if (typeof updater.on === 'function') {
    updater.on('checking-for-update', () => {
      emitUpdateStatus({
        supported: true,
        status: 'checking',
        message: 'Buscando nuevas versiones...',
        error: '',
        checkedAt: new Date().toISOString()
      });
    });

    updater.on('update-available', (info = {}) => {
      const version = String(info.version || '').trim();
      emitUpdateStatus({
        supported: true,
        status: 'available',
        availableVersion: version,
        progress: 0,
        releaseNotes: normalizeReleaseNotes(info.releaseNotes),
        message: version ? `Nueva versión v${version} disponible.` : 'Hay una nueva versión disponible.',
        error: '',
        checkedAt: new Date().toISOString()
      });
      if (Notification && typeof Notification.isSupported === 'function' && Notification.isSupported()) {
        try {
          new Notification({
            title: 'Actualización disponible — Organizador Pastoral',
            body: version ? `La versión v${version} está lista para descargarse desde Ajustes.` : 'Hay una actualización disponible.'
          }).show();
        } catch (_) {}
      }
    });

    updater.on('update-not-available', () => {
      emitUpdateStatus({
        supported: true,
        status: 'not-available',
        availableVersion: '',
        progress: 0,
        message: `Tienes la versión más reciente (v${getCurrentAppVersion()}).`,
        error: '',
        checkedAt: new Date().toISOString()
      });
    });

    updater.on('download-progress', (progressObj = {}) => {
      const pct = Math.max(0, Math.min(100, Math.round(Number(progressObj.percent) || 0)));
      emitUpdateStatus({
        supported: true,
        status: 'downloading',
        progress: pct,
        message: `Descargando actualización (${pct}%)...`,
        error: ''
      });
    });

    updater.on('update-downloaded', (info = {}) => {
      const version = String(info.version || updateState.availableVersion || '').trim();
      emitUpdateStatus({
        supported: true,
        status: 'downloaded',
        availableVersion: version,
        progress: 100,
        message: version ? `Versión v${version} descargada. Reinicia para instalar.` : 'Actualización descargada. Reinicia para instalar.',
        error: ''
      });
      if (Notification && typeof Notification.isSupported === 'function' && Notification.isSupported()) {
        try {
          new Notification({
            title: 'Actualización lista — Organizador Pastoral',
            body: version ? `v${version} se instaló en espera. Reinicia la app cuando gustes.` : 'Reinicia la app para aplicar la actualización.'
          }).show();
        } catch (_) {}
      }
    });

    updater.on('error', (err) => {
      const msg = err?.message ? String(err.message) : 'Error desconocido al comprobar actualizaciones.';
      mainLogger.warn('[updater] Error:', msg);
      emitUpdateStatus({
        supported: Boolean(app && app.isPackaged),
        status: 'error',
        message: 'No se pudo completar la comprobación de actualizaciones.',
        error: msg
      });
    });
  }

  autoUpdaterWired = true;
  return updater;
}

async function checkForAppUpdates({ manual = false } = {}) {
  const updater = setupAutoUpdater();
  if (!app || !app.isPackaged) {
    return emitUpdateStatus({
      supported: false,
      status: 'unsupported',
      message: manual
        ? 'Las actualizaciones automáticas solo están disponibles en el instalador oficial de Windows.'
        : '',
      error: '',
      checkedAt: new Date().toISOString()
    });
  }
  if (!updater || typeof updater.checkForUpdates !== 'function') {
    return emitUpdateStatus({
      supported: false,
      status: 'unsupported',
      message: 'El módulo de actualizaciones no está disponible en esta compilación.',
      error: ''
    });
  }
  try {
    await updater.checkForUpdates();
    return getUpdateState();
  } catch (err) {
    return emitUpdateStatus({
      supported: true,
      status: 'error',
      message: 'No se pudo conectar con GitHub Releases.',
      error: err?.message || String(err)
    });
  }
}

async function downloadAppUpdate() {
  const updater = setupAutoUpdater();
  if (!app || !app.isPackaged || !updater || typeof updater.downloadUpdate !== 'function') {
    return emitUpdateStatus({
      supported: false,
      status: 'unsupported',
      message: 'Descarga automática disponible solo en la versión instalada de Windows.'
    });
  }
  try {
    emitUpdateStatus({ supported: true, status: 'downloading', progress: 0, message: 'Iniciando descarga...', error: '' });
    await updater.downloadUpdate();
    return getUpdateState();
  } catch (err) {
    return emitUpdateStatus({
      supported: true,
      status: 'error',
      message: 'Error al descargar la actualización.',
      error: err?.message || String(err)
    });
  }
}

function installAppUpdate() {
  const updater = setupAutoUpdater();
  if (!app || !app.isPackaged || !updater || typeof updater.quitAndInstall !== 'function') {
    return { success: false, message: 'Instalación automática disponible solo en la versión instalada.' };
  }
  isQuitting = true;
  updater.quitAndInstall(false, true);
  return { success: true };
}

// Inicialización de la aplicación
app.whenReady().then(() => {
  ensureDirectories();
  loadData();
  checkDailyBackup();
  createTray();
  createWindow();

  if (app.isPackaged) {
    setTimeout(() => {
      checkForAppUpdates({ manual: false }).catch(() => {});
    }, 12000);
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    } else {
      showAndFocusMainWindow();
    }
  });
});

app.on('before-quit', () => {
  isQuitting = true;
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && (!minimizeToTrayEnabled || !tray || isQuitting)) {
    app.quit();
  }
});

app.on('will-quit', () => {
  closeExternalProjectorWindow();
  if (tray) {
    try { tray.destroy(); } catch (_) {}
    tray = null;
  }
  if (localServer) {
    try { localServer.close(); } catch (_) {}
    localServer = null;
  }
});

// ========================================================
// Proyector Multipantalla (Segunda Pantalla en Electron)
// ========================================================

function getProjectorDisplays() {
  try {
    if (screen && typeof screen.getAllDisplays === 'function') {
      const all = screen.getAllDisplays() || [];
      const primary = typeof screen.getPrimaryDisplay === 'function' ? screen.getPrimaryDisplay() : all[0];
      const primaryId = primary?.id;
      const mapped = all.map((d, idx) => ({
        id: d.id,
        index: idx,
        isPrimary: d.id === primaryId,
        bounds: d.bounds || { x: 0, y: 0, width: 1280, height: 720 },
        label: d.label || (d.id === primaryId ? 'Pantalla principal' : `Pantalla externa ${idx}`)
      }));
      const external = mapped.find((d) => !d.isPrimary) || null;
      return {
        count: mapped.length,
        hasExternal: Boolean(external),
        externalDisplay: external,
        displays: mapped
      };
    }
  } catch (err) {
    mainLogger.warn('[projector] Error leyendo pantallas:', err.message);
  }
  return { count: 1, hasExternal: false, externalDisplay: null, displays: [] };
}

function sendProjectorState(statePayload) {
  if (statePayload && typeof statePayload === 'object') {
    lastProjectorState = statePayload;
  }
  if (projectorWindow && (typeof projectorWindow.isDestroyed !== 'function' || !projectorWindow.isDestroyed())) {
    if (projectorWindow.webContents && typeof projectorWindow.webContents.send === 'function') {
      projectorWindow.webContents.send('pastoral:projector-state', lastProjectorState);
      return { success: true, open: true };
    }
  }
  return { success: true, open: false };
}

function closeExternalProjectorWindow() {
  if (projectorWindow && (typeof projectorWindow.isDestroyed !== 'function' || !projectorWindow.isDestroyed())) {
    try {
      projectorWindow.close();
    } catch (_) {}
  }
  projectorWindow = null;
  return { success: true };
}

async function openExternalProjectorWindow(initialState = null) {
  if (initialState && typeof initialState === 'object') {
    lastProjectorState = initialState;
  }
  const displaysInfo = getProjectorDisplays();

  if (projectorWindow && (typeof projectorWindow.isDestroyed !== 'function' || !projectorWindow.isDestroyed())) {
    if (typeof projectorWindow.show === 'function') projectorWindow.show();
    if (typeof projectorWindow.focus === 'function') projectorWindow.focus();
    if (lastProjectorState) sendProjectorState(lastProjectorState);
    return {
      success: true,
      reused: true,
      hasExternal: displaysInfo.hasExternal,
      displayCount: displaysInfo.count
    };
  }

  const port = await startLocalServer();
  const ext = displaysInfo.externalDisplay;
  const winOpts = {
    title: 'Proyector Asamblea — Organizador Pastoral',
    backgroundColor: '#05070b',
    icon: path.join(__dirname, 'build', 'icon.ico'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  };

  if (ext && ext.bounds) {
    winOpts.x = ext.bounds.x;
    winOpts.y = ext.bounds.y;
    winOpts.width = ext.bounds.width;
    winOpts.height = ext.bounds.height;
    winOpts.fullscreen = true;
  } else {
    winOpts.width = 1024;
    winOpts.height = 640;
  }

  projectorWindow = new BrowserWindow(winOpts);
  projectorWindow.loadURL(`http://localhost:${port}/projector.html`);

  if (projectorWindow.webContents && typeof projectorWindow.webContents.setWindowOpenHandler === 'function') {
    projectorWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  }
  if (projectorWindow.webContents && typeof projectorWindow.webContents.on === 'function') {
    projectorWindow.webContents.on('will-navigate', (event, url) => {
      if (!isAllowedLocalNavigation(url, port)) {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
      }
    });
    projectorWindow.webContents.on('did-finish-load', () => {
      if (lastProjectorState) {
        sendProjectorState(lastProjectorState);
      }
    });
  }

  projectorWindow.on('closed', () => {
    projectorWindow = null;
    if (mainWindow && (typeof mainWindow.isDestroyed !== 'function' || !mainWindow.isDestroyed()) && mainWindow.webContents && typeof mainWindow.webContents.send === 'function') {
      mainWindow.webContents.send('pastoral:projector-closed', { at: Date.now() });
    }
  });

  return {
    success: true,
    reused: false,
    hasExternal: displaysInfo.hasExternal,
    displayCount: displaysInfo.count
  };
}

// ========================================================
// IPC Handlers: Datos y Persistencia
// ========================================================

ipcMain.handle('pastoral:get-data', async () => {
  return withDataLock(() => loadData());
});

ipcMain.handle('pastoral:save-data', async (_event, newData = {}) => {
  if (!newData || typeof newData !== 'object' || Array.isArray(newData)) {
    return { success: false, error: 'Datos inválidos para guardar.' };
  }
  try {
    return await withDataLock(() => {
      saveDataAtomic(newData);
      return { success: true };
    });
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('pastoral:open-data-folder', async () => {
  try {
    await shell.openPath(userDataPath);
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

ipcMain.handle('pastoral:open-external', async (_event, url = '') => {
  if (isSafeHttpUrl(url)) {
    await shell.openExternal(url);
    return true;
  }
  return false;
});

// ========================================================
// IPC Handlers: Copias de Seguridad (Backups)
// ========================================================

ipcMain.handle('pastoral:backup-list', async () => {
  ensureDirectories();
  try {
    const files = fs.readdirSync(backupsDir)
      .filter(f => f.startsWith('pastoral-') && f.endsWith('.json'))
      .map(filename => {
        const full = path.join(backupsDir, filename);
        const stat = fs.statSync(full);
        const createdAt = (stat.birthtimeMs && stat.birthtimeMs > 0) ? stat.birthtime : stat.mtime;
        return {
          filename,
          sizeBytes: stat.size,
          createdAt
        };
      })
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    return { success: true, backups: files };
  } catch (err) {
    return { success: false, error: err.message, backups: [] };
  }
});

ipcMain.handle('pastoral:backup-create', async () => {
  return withDataLock(() => {
    ensureDirectories();
    try {
      const now = new Date();
      const datePart = formatLocalDateYMD(now);
      const timePart = `${now.getHours().toString().padStart(2, '0')}-${now.getMinutes().toString().padStart(2, '0')}-${now.getSeconds().toString().padStart(2, '0')}`;
      const filename = `pastoral-${datePart}_${timePart}.json`;
      const targetPath = path.join(backupsDir, filename);

      if (fs.existsSync(dataFilePath)) {
        fs.copyFileSync(dataFilePath, targetPath);
        cleanOldBackups();
        return { success: true, filename };
      } else {
        return { success: false, error: 'No existe archivo de datos para respaldar.' };
      }
    } catch (err) {
      return { success: false, error: err.message };
    }
  });
});

ipcMain.handle('pastoral:backup-restore', async (_event, filename = '') => {
  return withDataLock(() => {
    ensureDirectories();
    const sourcePath = resolveSafeChildPath(backupsDir, filename);
    if (!sourcePath) {
      return { success: false, error: 'Nombre de archivo de respaldo inválido.' };
    }
    if (!fs.existsSync(sourcePath)) {
      return { success: false, error: 'El archivo de copia de seguridad no existe.' };
    }

    try {
      const preRestoreDate = new Date().toISOString().replace(/[:.]/g, '-');
      const preRestorePath = path.join(backupsDir, `pastoral-pre-restore-${preRestoreDate}.json`);
      const existingLocal = loadData();
      if (fs.existsSync(dataFilePath)) {
        fs.copyFileSync(dataFilePath, preRestorePath);
      }

      const content = fs.readFileSync(sourcePath, 'utf-8');
      const parsed = JSON.parse(content);
      const merged = shallowMerge(DEFAULT_DATA, parsed);
      if (!merged.settings.cloud.apiKey && existingLocal?.settings?.cloud?.apiKey) {
        merged.settings.cloud.apiKey = existingLocal.settings.cloud.apiKey;
      }
      saveDataAtomic(merged);
      cleanOldBackups();
      return { success: true };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });
});

ipcMain.handle('pastoral:backup-delete', async (_event, filename = '') => {
  return withDataLock(() => {
    ensureDirectories();
    const targetPath = resolveSafeChildPath(backupsDir, filename);
    if (!targetPath) {
      return { success: false, error: 'Nombre de archivo inválido.' };
    }
    try {
      if (fs.existsSync(targetPath)) {
        fs.unlinkSync(targetPath);
        return { success: true };
      }
      return { success: false, error: 'Archivo no encontrado' };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });
});

ipcMain.handle('pastoral:backup-export', async () => {
  if (!mainWindow) return { success: false };
  const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
    title: 'Exportar respaldo de datos de Pastoral',
    defaultPath: `respaldo-pastoral-${formatLocalDateYMD(new Date())}.json`,
    filters: [{ name: 'Archivos JSON', extensions: ['json'] }]
  });

  if (canceled || !filePath) return { success: false, canceled: true };

  try {
    const currentData = await withDataLock(() => loadData());
    // Redactar apiKey privada antes de exportar JSON para evitar filtración accidental al compartir
    const safeExport = cloneDeep(currentData);
    if (safeExport.settings && safeExport.settings.cloud) {
      safeExport.settings.cloud.apiKey = '';
    }
    fs.writeFileSync(filePath, JSON.stringify(safeExport, null, 2), 'utf-8');
    return { success: true, filePath };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('pastoral:backup-import', async () => {
  if (!mainWindow) return { success: false };
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
    title: 'Importar respaldo de datos de Pastoral',
    filters: [{ name: 'Archivos JSON', extensions: ['json'] }],
    properties: ['openFile']
  });

  if (canceled || !filePaths || filePaths.length === 0) return { success: false, canceled: true };

  try {
    const content = fs.readFileSync(filePaths[0], 'utf-8');
    const parsed = JSON.parse(content);
    return await withDataLock(() => {
      const existingLocal = loadData();
      const merged = mergeBackupData(existingLocal, parsed);
      saveDataAtomic(merged);
      return { success: true, data: merged };
    });
  } catch (err) {
    return { success: false, error: 'Archivo de respaldo inválido o corrupto: ' + err.message };
  }
});

// ========================================================
// IPC Handlers: Notificaciones Nativas
// ========================================================

ipcMain.handle('pastoral:notify', async (_event, payload = {}) => {
  const { title, body } = (payload && typeof payload === 'object') ? payload : {};
  if (Notification.isSupported()) {
    new Notification({
      title: title || 'Organizador Pastoral',
      body: body || '',
      icon: path.join(__dirname, 'build', 'icon.png')
    }).show();
    return true;
  }
  return false;
});

ipcMain.handle('pastoral:refocus-window', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.focus();
  }
  return true;
});

// ========================================================
// IPC Handlers: Imprimir a PDF / Imprimir
// ========================================================

ipcMain.handle('pastoral:print-to-pdf', async (event, defaultName = 'reporte-pastoral.pdf') => {
  if (!mainWindow) return { success: false };
  const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
    title: 'Guardar como PDF',
    defaultPath: defaultName,
    filters: [{ name: 'Documento PDF', extensions: ['pdf'] }]
  });

  if (canceled || !filePath) return { success: false, canceled: true };

  try {
    let schoolName = 'Pastoral Escolar';
    try {
      const current = loadData();
      if (current?.settings?.schoolName && String(current.settings.schoolName).trim()) {
        schoolName = String(current.settings.schoolName).trim();
      }
    } catch (_) {}
    const escFooter = (s) => String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
    const todayStr = new Date().toLocaleDateString('es-ES');
    const footerTemplate = `
      <div style="width:100%; box-sizing:border-box; padding:0 16mm; font-family:'Segoe UI',system-ui,-apple-system,sans-serif; font-size:8.2px; color:#64748b;">
        <div style="border-top:0.75px solid #e2e8f0; padding-top:5px; display:flex; justify-content:space-between; align-items:center; width:100%;">
          <span>${escFooter(schoolName)} <span style="color:#c19a53; font-weight:700;">&middot;</span> Organizador Pastoral <span style="color:#c19a53; font-weight:700;">&middot;</span> ${escFooter(todayStr)}</span>
          <span>P&aacute;gina <span class="pageNumber"></span> de <span class="totalPages"></span></span>
        </div>
      </div>
    `;

    const pdfData = await mainWindow.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: true,
      pageSize: 'A4',
      margins: {
        marginType: 'custom',
        top: 0.63,
        bottom: 0.72,
        left: 0.63,
        right: 0.63
      },
      displayHeaderFooter: true,
      headerTemplate: '<div></div>',
      footerTemplate
    });
    fs.writeFileSync(filePath, pdfData);
    return { success: true, filePath };
  } catch (err) {
    if (err && (err.code === 'EBUSY' || err.code === 'EPERM')) {
      return {
        success: false,
        error: 'No se pudo sobrescribir el archivo porque está abierto en otro programa. Ciérralo o guárdalo con otro nombre.'
      };
    }
    return { success: false, error: err.message };
  }
});

// ========================================================
// IPC Handler: Santoral y Santo del Día (Estilo ePrex - 24 horas)
// ========================================================

ipcMain.handle('pastoral:get-saint-of-the-day', async (_event, options = {}) => {
  try {
    const { force = false, targetDate } = (options && typeof options === 'object') ? options : {};
    const snapshot = await withDataLock(() => loadData());
    const cloudSettings = snapshot.settings?.cloud;
    const currentCache = snapshot.saintOfTheDay;

    const res = await saintManager.getSaintOfTheDay({
      force,
      currentCache,
      cloudSettings,
      cloudManager,
      targetDate: targetDate ? new Date(targetDate) : new Date()
    });

    // Si no provino de la caché local, persistir la actualización en disco bajo el mutex
    if (!res.cached && res.saint) {
      await withDataLock(() => {
        const latest = loadData();
        latest.saintOfTheDay = res.saint;
        saveDataAtomic(latest);
      });
    }

    return { success: true, saint: res.saint, cached: res.cached };
  } catch (err) {
    console.error('[main] Error en pastoral:get-saint-of-the-day:', err);
    return { success: false, error: err.message };
  }
});

// ========================================================
// IPC Handler: Lecturas y Evangelio del Día (24 horas)
// ========================================================

ipcMain.handle('pastoral:get-daily-readings', async (_event, options = {}) => {
  try {
    const { force = false, targetDate } = (options && typeof options === 'object') ? options : {};
    const snapshot = await withDataLock(() => loadData());
    const currentCache = snapshot.dailyReadings;

    const res = await readingManager.getDailyReadings({
      targetDate: targetDate ? new Date(targetDate) : new Date(),
      force,
      currentCache
    });

    if (!res.cached && res.readings) {
      await withDataLock(() => {
        const latest = loadData();
        latest.dailyReadings = res.readings;
        saveDataAtomic(latest);
      });
    }

    return { success: true, readings: res.readings, cached: res.cached };
  } catch (err) {
    console.error('[main] Error en pastoral:get-daily-readings:', err);
    return { success: false, error: err.message };
  }
});

// ========================================================
// IPC Handler: Generar Oración de la Mañana Escolar
// ========================================================

ipcMain.handle('pastoral:generate-morning-prayer', async (_event, options = {}) => {
  try {
    const { audience = 'juvenil', gospel } = (options && typeof options === 'object') ? options : {};
    const data = await withDataLock(() => loadData());
    const cloudSettings = data.settings?.cloud;
    const schoolName = data.settings?.schoolName || 'Colegio Católico';
    const pastorName = data.settings?.pastorName || 'Agente Pastoral';

    const prayer = await readingManager.generateMorningPrayer({
      audience,
      gospel,
      schoolName,
      pastorName,
      cloudSettings,
      cloudManager
    });

    return { success: true, prayer };
  } catch (err) {
    console.error('[main] Error en pastoral:generate-morning-prayer:', err);
    return { success: false, error: err.message };
  }
});

// ========================================================
// IPC Handler: Generar Convocatoria / Circular Escolar con IA
// ========================================================

ipcMain.handle('pastoral:generate-event-announcement', async (_event, options = {}) => {
  try {
    const safeOpts = (options && typeof options === 'object') ? options : {};
    const eventData = (safeOpts.eventData && typeof safeOpts.eventData === 'object') ? safeOpts.eventData : {};
    const target = safeOpts.target || 'apoderados';
    const data = await withDataLock(() => loadData());
    const cloudSettings = data.settings?.cloud;
    const schoolName = data.settings?.schoolName || 'Colegio Católico';
    const pastorName = data.settings?.pastorName || 'Equipo Pastoral';

    const evTitle = eventData.title || 'Encuentro Pastoral';
    const evDate = eventData.date || '';
    const evTime = eventData.time || '';
    const evLoc = eventData.location || 'Colegio';
    const evCat = eventData.category || 'Celebración';
    const evDesc = eventData.description || '';
    const evAtt = eventData.attendees || '';

    // Si hay IA configurada, intentamos redactar con el modelo
    if (cloudSettings && cloudSettings.apiKey) {
      const audienceGuidelines = {
        apoderados: 'Formato circular escolar formal y cordial para padres y apoderados. Incluye saludo cristiano, propósito del encuentro, fecha, hora, lugar, recomendación de puntualidad y despedida fraterna en Cristo.',
        profesores: 'Formato memorándum o aviso interno para docentes y equipo directivo. Incluye instrucciones de coordinación, acompañamiento a los cursos, horarios y agradecimiento por el compromiso pastoral.',
        whatsapp: 'Formato mensaje ágil y cercano para difusión en grupos de WhatsApp o redes escolares. Usa emojis pastorales con moderación (✨, ⛪, 🙏, 📅, 📍), viñetas claras y llamado a participar.'
      };

      const systemPrompt = `Eres el Encargado de Pastoral del "${schoolName}".
Tu tarea es redactar una comunicación oficial para el siguiente evento pastoral:
- Título: ${evTitle}
- Categoría: ${evCat}
- Fecha: ${evDate}
- Hora: ${evTime || 'A confirmar'}
- Lugar: ${evLoc}
${evAtt ? '- Destinatarios: ' + evAtt : ''}
${evDesc ? '- Detalles adicionales: ' + evDesc : ''}

Destinatarios: ${target.toUpperCase()}
Pauta de redacción: ${audienceGuidelines[target] || audienceGuidelines.apoderados}

Requisitos:
- Tono respetuoso, evangélico, alegre y ordenado.
- Máximo 3 a 4 párrafos bien estructurados.
- Menciona que firma el "${pastorName}" y el "Equipo Pastoral - ${schoolName}".
- Responde DIRECTAMENTE con el texto de la circular, sin introducciones ni comentarios explicativos previos.`;

      try {
        const aiResponse = await cloudManager.generateChatResponse({
          messages: [{ role: 'user', content: systemPrompt }],
          cloudSettings,
          temperature: 0.65
        });

        if (aiResponse && aiResponse.content && aiResponse.content.trim()) {
          return { success: true, text: aiResponse.content.trim(), isAi: true };
        }
      } catch (aiErr) {
        console.warn('[main] Error generando circular con IA, usando plantilla de respaldo:', aiErr.message);
      }
    }

    // Fallback de alta calidad según destinatario
    let fallbackText = '';
    const dateFormatted = evDate ? evDate : 'Próxima fecha';
    const timeFormatted = evTime ? ` a las ${evTime} hrs.` : '';

    if (target === 'apoderados') {
      fallbackText = `CIRCULAR PASTORAL N° ${new Date().getFullYear()}

Estimadas Familias y Comunidad Escolar:

Junto con saludarles cordialmente y deseando que la paz de Cristo reine en sus hogares, nos dirigimos a ustedes para convocarles con alegría a nuestra próxima celebración pastoral:

📌 Actividad: ${evTitle}
📅 Fecha: ${dateFormatted}${timeFormatted}
📍 Lugar: ${evLoc}
👥 Convocados: ${evAtt || 'Comunidad educativa y familias'}

${evDesc ? `${evDesc}\n\n` : ''}Para nuestra comunidad es un momento de gracia compartir la fe y fortalecer los lazos de fraternidad que nos unen. Les invitamos a participar activamente y a acompañar a sus hijos en esta importante instancia formativa y litúrgica.

Agradeciendo de antemano su constante apoyo y compromiso cristiano, les saludamos en el Señor,

${pastorName}
Equipo de Pastoral
${schoolName}`;
    } else if (target === 'profesores') {
      fallbackText = `AVISO INTERNO - PASTORAL ESCOLAR

Estimados Colegas, Docentes y Asistentes de la Educación:

Paz y Bien. Les informamos las coordinaciones para el desarrollo de la siguiente actividad pastoral escolar:

• Actividad: ${evTitle} (${evCat})
• Fecha y Horario: ${dateFormatted}${timeFormatted}
• Lugar: ${evLoc}
• Cursos / Participantes: ${evAtt || 'Toda la comunidad escolar'}

${evDesc ? `Detalles organizativos: ${evDesc}\n\n` : ''}Indicaciones de coordinación:
1. Acompañar a los estudiantes con puntualidad hacia el lugar de encuentro.
2. Fomentar una actitud de silencio, respeto y participación activa durante los momentos de oración.
3. El equipo de pastoral estará coordinando la distribución de guiones y signos con anticipación.

Agradecemos profundamente su valioso testimonio y vocación educadora al servicio de la misión pastoral de nuestro colegio.

Fraternalmente en Santo Domingo y Jesús Maestro,

${pastorName}
Coordinación Pastoral - ${schoolName}`;
    } else {
      // WhatsApp / Redes
      fallbackText = `⛪ *PASTORAL ${schoolName.toUpperCase()}* ✨

Querida comunidad escolar:
Les hacemos una cordial invitación a participar en nuestro próximo encuentro de fe y comunión:

🌟 *${evTitle}*
📅 *Fecha:* ${dateFormatted}${timeFormatted}
📍 *Lugar:* ${evLoc}
👥 *Invita:* ${evAtt || 'Toda la comunidad educativa'}

${evDesc ? `💬 _${evDesc}_\n\n` : ''}¡Los esperamos con los brazos abiertos para vivir juntos este hermoso momento en comunidad! 🙏

_"La verdad nos hará libres"_
Equipo Pastoral - ${schoolName}`;
    }

    return { success: true, text: fallbackText, isAi: false };
  } catch (err) {
    console.error('[main] Error en pastoral:generate-event-announcement:', err);
    return { success: false, error: err.message };
  }
});

// ========================================================
// IPC Handler: Transponer acordes de cantos
// ========================================================

ipcMain.handle('pastoral:transpose-chords', async (_event, options = {}) => {
  try {
    const { text = '', semitones = 0 } = (options && typeof options === 'object') ? options : {};
    const transposed = songData.transposeText(text, semitones);
    const stripped = songData.stripChords(transposed);
    return { success: true, transposed, stripped };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('pastoral:parse-song-lyrics', async (_event, options = {}) => {
  try {
    const { text = '', semitones = 0, notation = 'latin' } = (options && typeof options === 'object') ? options : {};
    const parsed = songData.parseChordLyrics(text, semitones, notation);
    const stripped = songData.stripChords(songData.transposeText(text, semitones));
    return { success: true, ...parsed, stripped };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('pastoral:reset-default-songs', async () => {
  try {
    return await withDataLock(() => {
      const data = loadData();
      const defaultIds = new Set(songData.DEFAULT_SONGS.map(s => s.id));
      const customSongs = (data.songs || []).filter(s => s && !defaultIds.has(s.id));
      data.songs = [...cloneDeep(songData.DEFAULT_SONGS), ...customSongs];
      saveDataAtomic(data);
      return { success: true, songs: data.songs };
    });
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// ========================================================
// IPC Handler: Catálogo Independiente de Plantillas Litúrgicas
// ========================================================

ipcMain.handle('pastoral:get-liturgical-templates', async () => {
  try {
    return { success: true, templates: liturgicalTemplates.DEFAULT_LITURGICAL_TEMPLATES };
  } catch (err) {
    return { success: false, error: err.message, templates: [] };
  }
});

// ========================================================
// IPC Handlers: IA (Google Gemini Oficial y OpenRouter)
// ========================================================

ipcMain.handle('pastoral:ai-test-connection', async (_event, params = {}) => {
  try {
    const { provider, apiKey, model } = (params && typeof params === 'object') ? params : {};
    const res = await cloudManager.testConnection({ provider, apiKey, model });
    return res;
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('pastoral:ai-get-models', async (_event, params = {}) => {
  try {
    const { provider, apiKey } = (params && typeof params === 'object') ? params : {};
    const models = await cloudManager.getAvailableModels({ provider, apiKey });
    return { success: true, models };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('pastoral:ai-analyze-image', async (_event, params = {}) => {
  try {
    const { provider, apiKey, model, imageDataUrl, instructions } = (params && typeof params === 'object') ? params : {};
    const noteData = await cloudManager.analyzeImageForNote({
      provider,
      apiKey,
      model,
      imageDataUrl,
      instructions
    });
    return { success: true, note: noteData };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('pastoral:ai-chat-start', async (_event, params = {}) => {
  const { provider, apiKey, model, messages, appContext } = (params && typeof params === 'object') ? params : {};
  if (currentChatAbortController) {
    currentChatAbortController.abort();
  }

  currentChatAbortController = new AbortController();
  const signal = currentChatAbortController.signal;

  try {
    const response = await cloudManager.streamChat({
      provider,
      apiKey,
      model,
      messages,
      appContext,
      signal,
      onStatus: (statusText) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('pastoral:ai-stream-status', statusText);
        }
      },
      onChunk: (chunk) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('pastoral:ai-stream-chunk', chunk);
        }
      },
      onToolExecute: async (rawToolName, toolArgs = {}) => {
        const KNOWN_TOOLS = [
          'create_note', 'edit_note', 'delete_note',
          'batch_create_events', 'create_event', 'edit_event', 'delete_event',
          'toggle_event_checklist_item', 'generate_event_announcement',
          'reschedule_event', 'cancel_event',
          'create_task', 'edit_task', 'delete_task',
          'create_group', 'edit_group', 'delete_group',
          'create_person', 'edit_person', 'delete_person',
          'create_song', 'edit_song', 'delete_song',
          'create_liturgical_script', 'edit_liturgical_script', 'delete_liturgical_script',
          'get_daily_gospel_and_saint', 'search_records', 'preview_batch_events'
        ];
        const cleanRaw = (rawToolName || '').trim();
        let toolName = KNOWN_TOOLS.find(t => cleanRaw === t);
        if (!toolName) {
          const sortedByLen = [...KNOWN_TOOLS].sort((a, b) => b.length - a.length);
          toolName = sortedByLen.find(t => cleanRaw.startsWith(t) || cleanRaw.includes(t)) || cleanRaw;
        }
        if (toolName === 'reschedule_event') toolName = 'edit_event';
        if (toolName === 'cancel_event') toolName = 'delete_event';

        // --- LECTURAS Y SANTORAL DEL DÍA (consulta de red fuera del mutex) ---
        if (toolName === 'get_daily_gospel_and_saint') {
          const wantReadings = toolArgs?.includeReadings !== false;
          const wantSaint = toolArgs?.includeSaint !== false;
          let readingsRes = null;
          let saintRes = null;
          let readingsError = null;
          let saintError = null;

          if (wantReadings) {
            try {
              readingsRes = await readingManager.getDailyReadings({ force: false });
              if (readingsRes && readingsRes.success === false && !readingsRes.readings) {
                readingsError = new Error(readingsRes.error || 'Lecturas no disponibles');
              }
            } catch (rErr) {
              readingsError = rErr;
            }
          }

          if (wantSaint) {
            try {
              saintRes = await saintManager.getSaintOfTheDay({ force: false });
              if (saintRes && saintRes.success === false && !saintRes.saint) {
                saintError = new Error(saintRes.error || 'Santoral no disponible');
              }
            } catch (sErr) {
              saintError = sErr;
            }
          }

          let litFallback = null;
          if (!appContext?.liturgicalSeason || (!appContext?.celebration && !appContext?.todaySaint && !appContext?.upcomingFeast)) {
            try {
              const LiturgicalCalendar = require('./renderer/liturgical');
              if (LiturgicalCalendar && typeof LiturgicalCalendar.getLiturgicalInfo === 'function') {
                litFallback = LiturgicalCalendar.getLiturgicalInfo(new Date());
              }
            } catch (_) {}
          }

          const fallbackInfo = {
            liturgicalSeason: appContext?.liturgicalSeason || litFallback?.season || '',
            celebration: appContext?.celebration || appContext?.todaySaint || appContext?.upcomingFeast || litFallback?.celebration || '',
            verseOfTheDay: appContext?.verseOfTheDay || (litFallback?.verse ? `${litFallback.verse.text} (${litFallback.verse.ref})` : '')
          };

          return cloudManager.formatDailyGospelAndSaint({
            readingsRes,
            saintRes,
            readingsError,
            saintError,
            includeReadings: wantReadings,
            includeSaint: wantSaint,
            fallbackInfo
          });
        }

        return withDataLock(() => {
          const currentData = loadData();
          const id = 'id_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5);

        // Helper para buscar elementos por ID o por coincidencia tolerante a tildes y mayúsculas
        const findEntity = (list, targetId, searchKey, query) => cloudManager.findEntity(list, targetId, searchKey, query);

        // --- NOTAS ---
        if (toolName === 'create_note') {
          if (!Array.isArray(currentData.notes)) currentData.notes = [];
          const newNote = {
            id,
            title: toolArgs.title || 'Nueva Nota Pastoral',
            body: toolArgs.body ?? toolArgs.content ?? '',
            tags: Array.isArray(toolArgs.tags) ? toolArgs.tags : ['IA'],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          };
          currentData.notes.unshift(newNote);
          saveDataAtomic(currentData);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('pastoral:data-updated', { type: 'note', action: 'created', item: newNote });
          }
          return `Nota creada exitosamente con ID ${id} y título "${newNote.title}".`;
        }

        if (toolName === 'edit_note') {
          const { item } = findEntity(currentData.notes, toolArgs.id, 'title', toolArgs.search_title || toolArgs.title);
          if (!item) {
            return `No se encontró la nota "${toolArgs.search_title || toolArgs.id}". Por favor verifica el título o el ID.`;
          }
          if (toolArgs.title !== undefined) item.title = toolArgs.title;
          const nextBody = toolArgs.body !== undefined ? toolArgs.body : toolArgs.content;
          if (nextBody !== undefined) item.body = nextBody;
          if (Array.isArray(toolArgs.tags)) item.tags = toolArgs.tags;
          item.updatedAt = new Date().toISOString();
          saveDataAtomic(currentData);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('pastoral:data-updated', { type: 'note', action: 'updated', item });
          }
          return `Nota "${item.title}" actualizada exitosamente.`;
        }

        if (toolName === 'delete_note') {
          const { item, index } = findEntity(currentData.notes, toolArgs.id, 'title', toolArgs.search_title || toolArgs.title);
          if (!item) {
            return `No se encontró la nota "${toolArgs.search_title || toolArgs.id}" para eliminar.`;
          }
          const removedTitle = item.title;
          recordDeletedId(currentData, item.id);
          currentData.notes.splice(index, 1);
          saveDataAtomic(currentData);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('pastoral:data-updated', { type: 'note', action: 'deleted', id: item.id });
          }
          return `Nota "${removedTitle}" eliminada correctamente del Organizador.`;
        }

        // --- EVENTOS ---
        if (toolName === 'batch_create_events') {
          const list = Array.isArray(toolArgs.events) ? toolArgs.events : [];
          if (list.length === 0) {
            return 'No se recibieron eventos válidos para registrar.';
          }
          if (!Array.isArray(currentData.events)) currentData.events = [];
          const existingKeys = new Set(currentData.events.map(e =>
            `${normalizeYmdDate(e?.date || '')}|${(e?.title || '').trim().toLowerCase()}|${(e?.time || '').trim()}`
          ));
          let added = 0;
          let skippedDuplicates = 0;
          for (let i = 0; i < list.length; i++) {
            const ev = list[i];
            if (!ev || !ev.date || !ev.title) continue;
            const normDate = normalizeYmdDate(ev.date);
            const normTitle = String(ev.title).trim();
            const normTime = String(ev.time || '').trim();
            if (!normTitle || !normDate) continue;
            const dedupKey = `${normDate}|${normTitle.toLowerCase()}|${normTime}`;
            if (existingKeys.has(dedupKey)) {
              skippedDuplicates++;
              continue;
            }
            existingKeys.add(dedupKey);
            const eventId = 'ev_' + Date.now() + '_' + i + '_' + Math.random().toString(36).substr(2, 4);
            const newEv = {
              id: eventId,
              title: normTitle,
              date: normDate,
              time: normTime,
              location: ev.location || '',
              category: ev.category || 'Otro',
              repeat: 'none',
              repeatUntil: '',
              description: ev.description || '',
              attendees: '',
              scriptId: null,
              checklist: []
            };
            currentData.events.push(newEv);
            added++;
          }
          saveDataAtomic(currentData);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('pastoral:data-updated', { type: 'event', action: 'batch_created', count: added });
          }
          const dupNote = skippedDuplicates > 0 ? ` (${skippedDuplicates} duplicados omitidos)` : '';
          const partialNote = toolArgs._partialRecovered
            ? ' Nota: el JSON original se cortó por longitud, pero se rescataron estos eventos completos; si quedaron fechas pendientes, envíalas en un lote adicional más pequeño.'
            : '';
          return `Se registraron exitosamente ${added} eventos en el calendario pastoral${dupNote}.${partialNote}`;
        }

        if (toolName === 'create_event') {
          if (!toolArgs.date) {
            throw new Error('La fecha del evento es obligatoria.');
          }
          if (!Array.isArray(currentData.events)) currentData.events = [];
          let checklist = [];
          if (Array.isArray(toolArgs.checklist)) {
            checklist = toolArgs.checklist.map((item, idx) => {
              if (typeof item === 'string') {
                return { id: 'chk_' + Date.now() + '_' + idx, text: item, done: false };
              }
              return { id: item.id || ('chk_' + Date.now() + '_' + idx), text: item.text || '', done: Boolean(item.done) };
            }).filter(c => c.text);
          }
          const newEvent = {
            id,
            title: toolArgs.title || 'Nuevo Evento',
            date: normalizeYmdDate(toolArgs.date),
            time: toolArgs.time || '',
            location: toolArgs.location || '',
            category: toolArgs.category || 'Otro',
            repeat: toolArgs.repeat || 'none',
            repeatUntil: normalizeYmdDate(toolArgs.repeatUntil || ''),
            description: toolArgs.description || '',
            attendees: toolArgs.attendees || '',
            scriptId: toolArgs.scriptId || null,
            checklist
          };
          currentData.events.push(newEvent);
          saveDataAtomic(currentData);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('pastoral:data-updated', { type: 'event', action: 'created', item: newEvent });
          }
          return `Evento "${newEvent.title}" registrado con éxito para el ${newEvent.date}${checklist.length ? ` con ${checklist.length} preparativos en su checklist.` : '.'}`;
        }

        if (toolName === 'edit_event') {
          const { item } = findEntity(currentData.events, toolArgs.id, 'title', toolArgs.search_title || toolArgs.title);
          if (!item) {
            return `No se encontró el evento "${toolArgs.search_title || toolArgs.id}". Verifica el título o la fecha.`;
          }
          if (toolArgs.title !== undefined) item.title = toolArgs.title;
          if (toolArgs.date !== undefined) item.date = normalizeYmdDate(toolArgs.date);
          if (toolArgs.time !== undefined) item.time = toolArgs.time;
          if (toolArgs.location !== undefined) item.location = toolArgs.location;
          if (toolArgs.category !== undefined) item.category = toolArgs.category;
          if (toolArgs.description !== undefined) item.description = toolArgs.description;
          if (toolArgs.repeat !== undefined) item.repeat = toolArgs.repeat;
          if (toolArgs.repeatUntil !== undefined) item.repeatUntil = normalizeYmdDate(toolArgs.repeatUntil);
          if (toolArgs.attendees !== undefined) item.attendees = toolArgs.attendees;
          if (toolArgs.scriptId !== undefined) item.scriptId = toolArgs.scriptId || null;
          if (Array.isArray(toolArgs.checklist)) {
            item.checklist = toolArgs.checklist.map((c, idx) => ({
              id: c.id || ('chk_' + Date.now() + '_' + idx),
              text: typeof c === 'string' ? c : (c.text || ''),
              done: Boolean(c.done)
            })).filter(c => c.text);
          }
          saveDataAtomic(currentData);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('pastoral:data-updated', { type: 'event', action: 'updated', item });
          }
          return `Evento "${item.title}" actualizado correctamente (Fecha: ${item.date}${item.time ? ' ' + item.time : ''}).`;
        }

        if (toolName === 'toggle_event_checklist_item') {
          const { item } = findEntity(currentData.events, toolArgs.eventId, 'title', toolArgs.search_event);
          if (!item) {
            return `No se encontró el evento "${toolArgs.search_event || toolArgs.eventId}".`;
          }
          if (!Array.isArray(item.checklist)) item.checklist = [];
          const query = cloudManager.normalizeSearchText(toolArgs.task_text || '');
          if (!query) {
            return 'No se especificó la tarea del checklist para actualizar.';
          }
          let taskItem = item.checklist.find(c => {
            const txt = cloudManager.normalizeSearchText(c.text || '');
            return Boolean(txt) && (txt.includes(query) || query.includes(txt));
          });
          if (!taskItem) {
            taskItem = { id: 'chk_' + Date.now(), text: toolArgs.task_text.trim(), done: Boolean(toolArgs.done) };
            item.checklist.push(taskItem);
          } else {
            taskItem.done = Boolean(toolArgs.done);
          }
          saveDataAtomic(currentData);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('pastoral:data-updated', { type: 'event', action: 'updated', item });
          }
          return `Tarea "${taskItem.text}" del evento "${item.title}" marcada como ${taskItem.done ? 'COMPLETADA' : 'PENDIENTE'}.`;
        }

        if (toolName === 'generate_event_announcement') {
          const { item } = findEntity(currentData.events, toolArgs.eventId, 'title', toolArgs.search_event);
          const target = toolArgs.target || 'apoderados';
          const schoolName = currentData.settings?.schoolName || 'Colegio Católico';
          const pastorName = currentData.settings?.pastorName || 'Equipo Pastoral';

          const evTitle = item ? item.title : (toolArgs.search_event || 'Encuentro Pastoral');
          const evDate = item ? item.date : '';
          const evTime = item ? item.time : '';
          const evLoc = item ? (item.location || 'Colegio') : 'Colegio';
          const evCat = item ? (item.category || 'Celebración') : 'Celebración';
          const evDesc = item ? item.description : '';
          const evAtt = item ? item.attendees : '';

          let circularText = '';
          const dateFormatted = evDate ? evDate : 'Próxima fecha';
          const timeFormatted = evTime ? ` a las ${evTime} hrs.` : '';

          if (target === 'apoderados') {
            circularText = `CIRCULAR PASTORAL N° ${new Date().getFullYear()}\n\nEstimadas Familias y Comunidad Escolar:\n\nJunto con saludarles cordialmente y deseando que la paz de Cristo reine en sus hogares, nos dirigimos a ustedes para convocarles con alegría a nuestra próxima celebración pastoral:\n\n📌 Actividad: ${evTitle}\n📅 Fecha: ${dateFormatted}${timeFormatted}\n📍 Lugar: ${evLoc}\n👥 Convocados: ${evAtt || 'Comunidad educativa y familias'}\n\n${evDesc ? `${evDesc}\n\n` : ''}Para nuestra comunidad es un momento de gracia compartir la fe y fortalecer los lazos de fraternidad que nos unen. Les invitamos a participar activamente y a acompañar a sus hijos en esta importante instancia formativa y litúrgica.\n\nAgradeciendo de antemano su constante apoyo y compromiso cristiano, les saludamos en el Señor,\n\n${pastorName}\nEquipo de Pastoral\n${schoolName}`;
          } else if (target === 'profesores') {
            circularText = `AVISO INTERNO - PASTORAL ESCOLAR\n\nEstimados Colegas, Docentes y Asistentes de la Educación:\n\nPaz y Bien. Les informamos las coordinaciones para el desarrollo de la siguiente actividad pastoral escolar:\n\n• Actividad: ${evTitle} (${evCat})\n• Fecha y Horario: ${dateFormatted}${timeFormatted}\n• Lugar: ${evLoc}\n• Cursos / Participantes: ${evAtt || 'Toda la comunidad escolar'}\n\n${evDesc ? `Detalles organizativos: ${evDesc}\n\n` : ''}Indicaciones de coordinación:\n1. Acompañar a los estudiantes con puntualidad hacia el lugar de encuentro.\n2. Fomentar una actitud de silencio, respeto y participación activa durante los momentos de oración.\n3. El equipo de pastoral estará coordinando la distribución de guiones y signos con anticipación.\n\nAgradecemos profundamente su valioso testimonio y vocación educadora al servicio de la misión pastoral de nuestro colegio.\n\nFraternalmente en Santo Domingo y Jesús Maestro,\n\n${pastorName}\nCoordinación Pastoral - ${schoolName}`;
          } else {
            circularText = `⛪ *PASTORAL ${schoolName.toUpperCase()}* ✨\n\nQuerida comunidad escolar:\nLes hacemos una cordial invitación a participar en nuestro próximo encuentro de fe y comunión:\n\n🌟 *${evTitle}*\n📅 *Fecha:* ${dateFormatted}${timeFormatted}\n📍 *Lugar:* ${evLoc}\n👥 *Invita:* ${evAtt || 'Toda la comunidad educativa'}\n\n${evDesc ? `💬 _${evDesc}_\n\n` : ''}¡Los esperamos con los brazos abiertos para vivir juntos este hermoso momento en comunidad! 🙏\n\n_"La verdad nos hará libres"_\nEquipo Pastoral - ${schoolName}`;
          }

          return `Convocatoria oficial para ${target.toUpperCase()} generada con éxito:\n\n${circularText}`;
        }

        if (toolName === 'delete_event') {
          const { item, index } = findEntity(currentData.events, toolArgs.id, 'title', toolArgs.search_title || toolArgs.title);
          if (!item) {
            return `No se encontró el evento "${toolArgs.search_title || toolArgs.id}" para eliminar.`;
          }
          const removedTitle = item.title;
          recordDeletedId(currentData, item.id);
          currentData.events.splice(index, 1);
          saveDataAtomic(currentData);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('pastoral:data-updated', { type: 'event', action: 'deleted', id: item.id });
          }
          return `Evento "${removedTitle}" eliminado del calendario pastoral.`;
        }

        // --- TAREAS ---
        if (toolName === 'create_task') {
          if (!Array.isArray(currentData.tasks)) currentData.tasks = [];
          const newTask = {
            id,
            title: toolArgs.title || 'Nueva Tarea',
            due: normalizeYmdDate(toolArgs.due ?? toolArgs.dueDate ?? ''),
            priority: toolArgs.priority || 'media',
            notes: toolArgs.notes || '',
            done: false,
            createdAt: new Date().toISOString()
          };
          currentData.tasks.unshift(newTask);
          saveDataAtomic(currentData);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('pastoral:data-updated', { type: 'task', action: 'created', item: newTask });
          }
          return `Tarea "${newTask.title}" agregada a la lista de pendientes.`;
        }

        if (toolName === 'edit_task') {
          const { item } = findEntity(currentData.tasks, toolArgs.id, 'title', toolArgs.search_title || toolArgs.title);
          if (!item) {
            return `No se encontró la tarea "${toolArgs.search_title || toolArgs.id}". Verifica el nombre en tu lista.`;
          }
          if (toolArgs.title !== undefined) item.title = toolArgs.title;
          const nextDue = toolArgs.due !== undefined ? toolArgs.due : toolArgs.dueDate;
          if (nextDue !== undefined) item.due = normalizeYmdDate(nextDue);
          if (toolArgs.priority !== undefined) item.priority = toolArgs.priority;
          if (toolArgs.notes !== undefined) item.notes = toolArgs.notes;
          if (toolArgs.done !== undefined) item.done = Boolean(toolArgs.done);
          saveDataAtomic(currentData);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('pastoral:data-updated', { type: 'task', action: 'updated', item });
          }
          const statusText = item.done ? 'marcada como completada' : 'actualizada';
          return `Tarea "${item.title}" ${statusText} correctamente.`;
        }

        if (toolName === 'delete_task') {
          const { item, index } = findEntity(currentData.tasks, toolArgs.id, 'title', toolArgs.search_title || toolArgs.title);
          if (!item) {
            return `No se encontró la tarea "${toolArgs.search_title || toolArgs.id}" para eliminar.`;
          }
          const removedTitle = item.title;
          recordDeletedId(currentData, item.id);
          currentData.tasks.splice(index, 1);
          saveDataAtomic(currentData);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('pastoral:data-updated', { type: 'task', action: 'deleted', id: item.id });
          }
          return `Tarea "${removedTitle}" eliminada de la lista de deberes.`;
        }

        // --- GRUPOS ---
        if (toolName === 'create_group') {
          if (!Array.isArray(currentData.groups)) currentData.groups = [];
          const newGroup = {
            id,
            name: toolArgs.name || 'Nuevo Grupo',
            leader: toolArgs.leader || '',
            description: toolArgs.description || '',
            members: toolArgs.members || ''
          };
          currentData.groups.push(newGroup);
          saveDataAtomic(currentData);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('pastoral:data-updated', { type: 'group', action: 'created', item: newGroup });
          }
          return `Grupo pastoral "${newGroup.name}" creado correctamente.`;
        }

        if (toolName === 'edit_group') {
          const { item } = findEntity(currentData.groups, toolArgs.id, 'name', toolArgs.search_name || toolArgs.name);
          if (!item) {
            return `No se encontró el grupo "${toolArgs.search_name || toolArgs.id}".`;
          }
          if (toolArgs.name !== undefined) item.name = toolArgs.name;
          if (toolArgs.leader !== undefined) item.leader = toolArgs.leader;
          if (toolArgs.description !== undefined) item.description = toolArgs.description;
          if (toolArgs.members !== undefined) item.members = toolArgs.members;
          saveDataAtomic(currentData);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('pastoral:data-updated', { type: 'group', action: 'updated', item });
          }
          return `Grupo pastoral "${item.name}" actualizado correctamente.`;
        }

        if (toolName === 'delete_group') {
          const { item, index } = findEntity(currentData.groups, toolArgs.id, 'name', toolArgs.search_name || toolArgs.name);
          if (!item) {
            return `No se encontró el grupo "${toolArgs.search_name || toolArgs.id}" para eliminar.`;
          }
          const removedName = item.name;
          recordDeletedId(currentData, item.id);
          currentData.groups.splice(index, 1);
          saveDataAtomic(currentData);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('pastoral:data-updated', { type: 'group', action: 'deleted', id: item.id });
          }
          return `Grupo pastoral "${removedName}" eliminado de la comunidad.`;
        }

        // --- PERSONAS ---
        if (toolName === 'create_person') {
          if (!Array.isArray(currentData.persons)) currentData.persons = [];
          const newPerson = {
            id,
            name: toolArgs.name || 'Nueva Persona',
            role: toolArgs.role || '',
            group: toolArgs.group || '',
            contact: toolArgs.contact || '',
            notes: toolArgs.notes || '',
            sacraments: Array.isArray(toolArgs.sacraments) ? toolArgs.sacraments.map(s => String(s || '').trim()).filter(Boolean) : [],
            sacramentNotes: toolArgs.sacramentNotes ? String(toolArgs.sacramentNotes) : '',
            retreatAuthorization: Boolean(toolArgs.retreatAuthorization),
            emergencyContact: toolArgs.emergencyContact ? String(toolArgs.emergencyContact) : '',
            medicalNotes: toolArgs.medicalNotes ? String(toolArgs.medicalNotes) : ''
          };
          currentData.persons.push(newPerson);
          saveDataAtomic(currentData);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('pastoral:data-updated', { type: 'person', action: 'created', item: newPerson });
          }
          return `Persona "${newPerson.name}" agregada a la comunidad.`;
        }

        if (toolName === 'edit_person') {
          const { item } = findEntity(currentData.persons, toolArgs.id, 'name', toolArgs.search_name || toolArgs.name);
          if (!item) {
            return `No se encontró la persona "${toolArgs.search_name || toolArgs.id}".`;
          }
          if (toolArgs.name !== undefined) item.name = toolArgs.name;
          if (toolArgs.role !== undefined) item.role = toolArgs.role;
          if (toolArgs.group !== undefined) item.group = toolArgs.group;
          if (toolArgs.contact !== undefined) item.contact = toolArgs.contact;
          if (toolArgs.notes !== undefined) item.notes = toolArgs.notes;
          if (Array.isArray(toolArgs.sacraments)) item.sacraments = toolArgs.sacraments.map(s => String(s || '').trim()).filter(Boolean);
          if (toolArgs.sacramentNotes !== undefined) item.sacramentNotes = String(toolArgs.sacramentNotes || '');
          if (toolArgs.retreatAuthorization !== undefined) item.retreatAuthorization = Boolean(toolArgs.retreatAuthorization);
          if (toolArgs.emergencyContact !== undefined) item.emergencyContact = String(toolArgs.emergencyContact || '');
          if (toolArgs.medicalNotes !== undefined) item.medicalNotes = String(toolArgs.medicalNotes || '');
          saveDataAtomic(currentData);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('pastoral:data-updated', { type: 'person', action: 'updated', item });
          }
          return `Ficha de "${item.name}" actualizada correctamente en la comunidad.`;
        }

        if (toolName === 'delete_person') {
          const { item, index } = findEntity(currentData.persons, toolArgs.id, 'name', toolArgs.search_name || toolArgs.name);
          if (!item) {
            return `No se encontró a la persona "${toolArgs.search_name || toolArgs.id}" para eliminar.`;
          }
          const removedName = item.name;
          recordDeletedId(currentData, item.id);
          currentData.persons.splice(index, 1);
          saveDataAtomic(currentData);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('pastoral:data-updated', { type: 'person', action: 'deleted', id: item.id });
          }
          return `Persona "${removedName}" eliminada del directorio de la comunidad.`;
        }

        // --- CANTOS / CANCIONERO ---
        if (toolName === 'create_song') {
          const sanitizeMediaUrl = (raw) => {
            const s = String(raw || '').trim();
            return s && isSafeHttpUrl(s) ? s : '';
          };
          const rawCapo = parseInt(toolArgs.capo, 10);
          const safeCapo = Number.isFinite(rawCapo) ? Math.min(7, Math.max(0, rawCapo)) : 0;
          const newSong = {
            id,
            title: toolArgs.title || 'Nuevo Canto',
            author: toolArgs.author || '',
            category: toolArgs.category || 'Entrada',
            key: toolArgs.key || 'C',
            capo: safeCapo,
            tempo: toolArgs.tempo || '',
            audioUrl: sanitizeMediaUrl(toolArgs.audioUrl),
            sheetUrl: sanitizeMediaUrl(toolArgs.sheetUrl),
            lyricsWithChords: toolArgs.lyrics ?? toolArgs.lyricsWithChords ?? ''
          };
          if (!Array.isArray(currentData.songs)) currentData.songs = [];
          currentData.songs.unshift(newSong);
          saveDataAtomic(currentData);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('pastoral:data-updated', { type: 'song', action: 'created', item: newSong });
          }
          return `Canto "${newSong.title}" añadido al cancionero pastoral con tono ${newSong.key}.`;
        }

        if (toolName === 'edit_song') {
          const { item } = findEntity(currentData.songs, toolArgs.id, 'title', toolArgs.search_title || toolArgs.title);
          if (!item) {
            return `No se encontró el canto "${toolArgs.search_title || toolArgs.id}". Verifica el título en el cancionero.`;
          }
          if (toolArgs.title !== undefined) item.title = toolArgs.title;
          if (toolArgs.author !== undefined) item.author = toolArgs.author;
          if (toolArgs.category !== undefined) item.category = toolArgs.category;
          if (toolArgs.key !== undefined) item.key = toolArgs.key;
          if (toolArgs.capo !== undefined) {
            const c = parseInt(toolArgs.capo, 10);
            if (Number.isFinite(c)) item.capo = Math.min(7, Math.max(0, c));
          }
          if (toolArgs.tempo !== undefined) item.tempo = toolArgs.tempo;
          if (toolArgs.audioUrl !== undefined) {
            const u = String(toolArgs.audioUrl || '').trim();
            item.audioUrl = u && isSafeHttpUrl(u) ? u : '';
          }
          if (toolArgs.sheetUrl !== undefined) {
            const u = String(toolArgs.sheetUrl || '').trim();
            item.sheetUrl = u && isSafeHttpUrl(u) ? u : '';
          }
          const nextLyrics = toolArgs.lyrics !== undefined ? toolArgs.lyrics : toolArgs.lyricsWithChords;
          if (nextLyrics !== undefined) item.lyricsWithChords = nextLyrics;
          saveDataAtomic(currentData);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('pastoral:data-updated', { type: 'song', action: 'updated', item });
          }
          return `Canto "${item.title}" actualizado correctamente en el cancionero (Tono: ${item.key || 'C'}).`;
        }

        if (toolName === 'delete_song') {
          const { item, index } = findEntity(currentData.songs, toolArgs.id, 'title', toolArgs.search_title || toolArgs.title);
          if (!item) {
            return `No se encontró el canto "${toolArgs.search_title || toolArgs.id}" para eliminar.`;
          }
          const removedTitle = item.title;
          recordDeletedId(currentData, item.id);
          currentData.songs.splice(index, 1);
          saveDataAtomic(currentData);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('pastoral:data-updated', { type: 'song', action: 'deleted', id: item.id });
          }
          return `Canto "${removedTitle}" eliminado del cancionero pastoral.`;
        }

        // --- GUIONES LITÚRGICOS ---
        if (toolName === 'create_liturgical_script') {
          const newScript = cloudManager.buildLiturgicalScript(toolArgs, id);
          if (!Array.isArray(currentData.liturgicalScripts)) currentData.liturgicalScripts = [];
          currentData.liturgicalScripts.unshift(newScript);
          saveDataAtomic(currentData);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('pastoral:data-updated', { type: 'liturgicalScript', action: 'created', item: newScript });
          }
          return `Guión litúrgico "${newScript.title}" creado y guardado exitosamente.`;
        }

        if (toolName === 'edit_liturgical_script') {
          const { item } = findEntity(currentData.liturgicalScripts, toolArgs.id, 'title', toolArgs.search_title || toolArgs.title);
          if (!item) {
            return `No se encontró el guión litúrgico "${toolArgs.search_title || toolArgs.id}".`;
          }
          cloudManager.mergeLiturgicalScriptEdit(item, toolArgs);

          saveDataAtomic(currentData);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('pastoral:data-updated', { type: 'liturgicalScript', action: 'updated', item });
          }
          return `Guión litúrgico "${item.title}" actualizado correctamente.`;
        }

        if (toolName === 'delete_liturgical_script') {
          const { item, index } = findEntity(currentData.liturgicalScripts, toolArgs.id, 'title', toolArgs.search_title || toolArgs.title);
          if (!item) {
            return `No se encontró el guión litúrgico "${toolArgs.search_title || toolArgs.id}" para eliminar.`;
          }
          const removedTitle = item.title;
          recordDeletedId(currentData, item.id);
          currentData.liturgicalScripts.splice(index, 1);
          saveDataAtomic(currentData);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('pastoral:data-updated', { type: 'liturgicalScript', action: 'deleted', id: item.id });
          }
          return `Guión litúrgico "${removedTitle}" eliminado del registro.`;
        }

        // --- BÚSQUEDA Y VISTA PREVIA ---
        if (toolName === 'search_records') {
          const mod = toolArgs.module || 'all';
          const q = cloudManager.normalizeSearchText(toolArgs.query || '');
          const dateFrom = normalizeYmdDate(toolArgs.dateFrom || '');
          const dateTo = normalizeYmdDate(toolArgs.dateTo || '');
          const limit = Math.min(50, Math.max(1, parseInt(toolArgs.limit, 10) || 25));

          const targetMods = mod === 'all'
            ? ['events', 'notes', 'tasks', 'groups', 'persons', 'attendance', 'finance', 'songs', 'liturgicalScripts']
            : [mod];

          const matches = [];
          for (const m of targetMods) {
            const arr = Array.isArray(currentData[m]) ? currentData[m] : [];
            for (const rec of arr) {
              if (!rec) continue;
              const recDate = normalizeYmdDate(rec.date || rec.due || '');
              if (dateFrom && (!recDate || recDate < dateFrom)) continue;
              if (dateTo && (!recDate || recDate > dateTo)) continue;
              if (q) {
                const hay = cloudManager.normalizeSearchText(JSON.stringify(rec));
                if (!hay.includes(q)) continue;
              }
              matches.push({
                module: m,
                id: rec.id,
                title: rec.title || rec.name || rec.activity || rec.description || 'Sin título',
                date: recDate || undefined,
                category: rec.category || rec.type || rec.role || rec.groupName || undefined,
                amount: typeof rec.amount === 'number' ? rec.amount : undefined,
                sacraments: Array.isArray(rec.sacraments) ? rec.sacraments : undefined
              });
              if (matches.length >= limit) break;
            }
            if (matches.length >= limit) break;
          }

          if (matches.length === 0) {
            return `No se encontraron registros que coincidan con "${toolArgs.query || mod}".`;
          }
          return `Resultados encontrados (${matches.length}, límite ${limit}):\n` + JSON.stringify(matches, null, 2);
        }

        if (toolName === 'preview_batch_events') {
          const list = Array.isArray(toolArgs.events) ? toolArgs.events : [];
          if (list.length === 0) {
            return 'No se recibieron eventos para mostrar en la vista previa.';
          }
          const existingKeys = new Set((currentData.events || []).map(e =>
            `${normalizeYmdDate(e?.date || '')}|${(e?.title || '').trim().toLowerCase()}|${(e?.time || '').trim()}`
          ));
          const previewEvents = list
            .filter(ev => ev && ev.title && ev.date)
            .map((ev, idx) => {
              const date = normalizeYmdDate(ev.date);
              const title = String(ev.title).trim();
              const time = String(ev.time || '').trim();
              const dedupKey = `${date}|${title.toLowerCase()}|${time}`;
              return {
                tempId: `prev_${Date.now()}_${idx}`,
                title,
                date,
                time,
                location: ev.location || '',
                category: ev.category || 'Otro',
                description: ev.description || '',
                duplicate: existingKeys.has(dedupKey)
              };
            });

          const dupCount = previewEvents.filter(e => e.duplicate).length;
          const previewPayload = {
            type: 'event',
            action: 'batch_preview',
            previewId: 'preview_' + Date.now(),
            sourceLabel: toolArgs.sourceLabel || 'Cronograma detectado por IA',
            events: previewEvents
          };
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('pastoral:data-updated', previewPayload);
          }
          return `Vista previa interactiva abierta con ${previewEvents.length} evento(s) (${dupCount} duplicado(s) detectados). El usuario podrá editar fechas/títulos y confirmar el guardado desde la tabla.`;
        }

        // --- ASISTENCIA PASTORAL ---
        if (toolName === 'create_attendance_session') {
          if (!Array.isArray(currentData.attendance)) currentData.attendance = [];
          const nowIso = new Date().toISOString();
          const validStatuses = new Set(['present', 'late', 'absent', 'excused']);
          const persons = Array.isArray(currentData.persons) ? currentData.persons : [];
          const rawGroupName = String(toolArgs.groupName || 'General').trim();
          const matchedGroup = (currentData.groups || []).find(g =>
            g && cloudManager.normalizeSearchText(g.name) === cloudManager.normalizeSearchText(rawGroupName)
          );
          const records = Array.isArray(toolArgs.records)
            ? toolArgs.records
                .filter(r => r && r.name)
                .map(r => {
                  const cleanName = String(r.name).trim().slice(0, 140);
                  const matchedPerson = persons.find(p =>
                    p && cloudManager.normalizeSearchText(p.name) === cloudManager.normalizeSearchText(cleanName)
                  );
                  const rawStatus = String(r.status || 'present').trim().toLowerCase();
                  return {
                    personId: matchedPerson ? String(matchedPerson.id || '') : '',
                    name: cleanName,
                    status: validStatuses.has(rawStatus) ? rawStatus : 'present'
                  };
                })
            : [];
          const newSession = {
            id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            date: normalizeYmdDate(toolArgs.date || '') || nowIso.slice(0, 10),
            groupId: matchedGroup ? String(matchedGroup.id || '') : '',
            groupName: rawGroupName.slice(0, 140),
            title: String(toolArgs.title || 'Encuentro Pastoral').trim().slice(0, 180),
            notes: String(toolArgs.notes || '').trim().slice(0, 1000),
            records,
            createdAt: nowIso,
            updatedAt: nowIso
          };
          currentData.attendance.unshift(newSession);
          saveDataAtomic(currentData);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('pastoral:data-updated', { type: 'attendance', action: 'created', item: newSession });
          }
          return `Sesión de asistencia "${newSession.title}" (${newSession.groupName}, ${newSession.date}) registrada con ${records.length} participante(s).`;
        }

        if (toolName === 'delete_attendance_session') {
          const { item, index } = findEntity(currentData.attendance, toolArgs.id, 'title', toolArgs.search_title || toolArgs.title);
          if (!item) {
            return `No se encontró la sesión de asistencia "${toolArgs.search_title || toolArgs.id}" para eliminar.`;
          }
          const removedTitle = item.title;
          recordDeletedId(currentData, item.id);
          currentData.attendance.splice(index, 1);
          saveDataAtomic(currentData);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('pastoral:data-updated', { type: 'attendance', action: 'deleted', id: item.id });
          }
          return `Sesión de asistencia "${removedTitle}" eliminada correctamente.`;
        }

        // --- FINANZAS Y COLECTAS ---
        if (toolName === 'create_finance_entry') {
          if (!Array.isArray(currentData.finance)) currentData.finance = [];
          const nowIso = new Date().toISOString();
          const type = String(toolArgs.type || '').trim().toLowerCase() === 'expense' ? 'expense' : 'income';
          const numAmount = Number(typeof toolArgs.amount === 'string' ? toolArgs.amount.replace(/,/g, '.').trim() : toolArgs.amount);
          if (!Number.isFinite(numAmount) || numAmount < 0) {
            return 'Error: el monto del movimiento financiero debe ser un número válido mayor o igual a 0.';
          }
          const amount = Math.round(numAmount * 100) / 100;
          const newEntry = {
            id: `fin_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            date: normalizeYmdDate(toolArgs.date || '') || nowIso.slice(0, 10),
            type,
            category: String(toolArgs.category || 'Otro').trim().slice(0, 60) || 'Otro',
            activity: String(toolArgs.activity || '').trim().slice(0, 140),
            description: String(toolArgs.description || '').trim().slice(0, 300),
            amount,
            responsible: String(toolArgs.responsible || '').trim().slice(0, 120),
            createdAt: nowIso,
            updatedAt: nowIso
          };
          currentData.finance.unshift(newEntry);
          saveDataAtomic(currentData);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('pastoral:data-updated', { type: 'finance', action: 'created', item: newEntry });
          }
          return `${type === 'expense' ? 'Egreso' : 'Ingreso'} de ${amount} registrado en Finanzas (${newEntry.activity || newEntry.category}, ${newEntry.date}).`;
        }

        if (toolName === 'delete_finance_entry') {
          const list = Array.isArray(currentData.finance) ? currentData.finance : [];
          let found = findEntity(list, toolArgs.id, 'activity', toolArgs.search_query || toolArgs.activity);
          if (!found.item && toolArgs.search_query) {
            found = findEntity(list, null, 'description', toolArgs.search_query);
          }
          if (!found.item) {
            return `No se encontró el movimiento financiero "${toolArgs.search_query || toolArgs.id}" para eliminar.`;
          }
          const removedLabel = found.item.activity || found.item.description || found.item.category || found.item.id;
          recordDeletedId(currentData, found.item.id);
          currentData.finance.splice(found.index, 1);
          saveDataAtomic(currentData);
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('pastoral:data-updated', { type: 'finance', action: 'deleted', id: found.item.id });
          }
          return `Movimiento financiero "${removedLabel}" eliminado correctamente.`;
        }

        // --- PREFERENCIAS SEGURAS DE LA APP ---
        if (toolName === 'update_app_settings') {
          if (!currentData.settings || typeof currentData.settings !== 'object') {
            currentData.settings = {};
          }
          const ALLOWED_PALETTES = new Set(['amber', 'emerald', 'sky', 'purple', 'rose', 'orange', 'cyan']);
          const updatedKeys = [];
          if (typeof toolArgs.schoolName === 'string' && toolArgs.schoolName.trim()) {
            currentData.settings.schoolName = toolArgs.schoolName.trim().slice(0, 120);
            updatedKeys.push('schoolName');
          }
          if (typeof toolArgs.pastorName === 'string' && toolArgs.pastorName.trim()) {
            currentData.settings.pastorName = toolArgs.pastorName.trim().slice(0, 120);
            updatedKeys.push('pastorName');
          }
          if (toolArgs.theme === 'dark' || toolArgs.theme === 'light') {
            currentData.settings.theme = toolArgs.theme;
            updatedKeys.push('theme');
          }
          if (typeof toolArgs.colorPalette === 'string' && ALLOWED_PALETTES.has(toolArgs.colorPalette)) {
            currentData.settings.colorPalette = toolArgs.colorPalette;
            updatedKeys.push('colorPalette');
          }
          if (toolArgs.reminderDaysBefore !== undefined) {
            const days = parseInt(toolArgs.reminderDaysBefore, 10);
            if (Number.isFinite(days)) {
              currentData.settings.reminderDaysBefore = Math.min(14, Math.max(0, days));
              updatedKeys.push('reminderDaysBefore');
            }
          }
          if (typeof toolArgs.notifications === 'boolean') {
            currentData.settings.notifications = toolArgs.notifications;
            updatedKeys.push('notifications');
          }
          if (typeof toolArgs.minimizeToTray === 'boolean') {
            currentData.settings.minimizeToTray = toolArgs.minimizeToTray;
            updatedKeys.push('minimizeToTray');
          }
          if (updatedKeys.length === 0) {
            return 'No se aplicaron cambios porque no se recibieron preferencias seguras válidas (las claves API y credenciales no pueden modificarse por chat).';
          }
          saveDataAtomic(currentData);
          const safeSettingsSnapshot = {
            schoolName: currentData.settings.schoolName,
            pastorName: currentData.settings.pastorName,
            theme: currentData.settings.theme,
            colorPalette: currentData.settings.colorPalette,
            reminderDaysBefore: currentData.settings.reminderDaysBefore,
            notifications: currentData.settings.notifications,
            minimizeToTray: currentData.settings.minimizeToTray
          };
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('pastoral:data-updated', { type: 'settings', action: 'updated', item: safeSettingsSnapshot });
          }
          return `Preferencias actualizadas correctamente (${updatedKeys.join(', ')}).`;
        }

        console.warn(`[AI Tools] Herramienta desconocida solicitada: "${rawToolName}" -> "${toolName}"`);
        return `Error: La herramienta "${rawToolName}" no está implementada en el sistema.`;
        });
      }
    });

    currentChatAbortController = null;
    return { success: true, response };
  } catch (err) {
    currentChatAbortController = null;
    const isAborted = signal.aborted;
    return {
      success: false,
      aborted: isAborted,
      error: isAborted ? 'Generación detenida por el usuario.' : err.message
    };
  }
});

ipcMain.handle('pastoral:ai-chat-cancel', async () => {
  if (currentChatAbortController) {
    currentChatAbortController.abort();
    currentChatAbortController = null;
    return { success: true };
  }
  return { success: false, message: 'No hay generación activa.' };
});

// ========================================================
// IPC Handlers: Actualizaciones automáticas (electron-updater)
// ========================================================

ipcMain.handle('pastoral:update-get-state', async () => {
  return getUpdateState();
});

ipcMain.handle('pastoral:update-check', async (_event, options = {}) => {
  return checkForAppUpdates({ manual: options?.manual !== false });
});

ipcMain.handle('pastoral:update-download', async () => {
  return downloadAppUpdate();
});

ipcMain.handle('pastoral:update-install', async () => {
  return installAppUpdate();
});

// ========================================================
// IPC Handlers: Proyector Multipantalla
// ========================================================

ipcMain.handle('pastoral:projector-get-displays', async () => {
  return getProjectorDisplays();
});

ipcMain.handle('pastoral:projector-open', async (_event, initialState = null) => {
  return openExternalProjectorWindow(initialState);
});

ipcMain.handle('pastoral:projector-send-state', async (_event, statePayload = null) => {
  return sendProjectorState(statePayload);
});

ipcMain.handle('pastoral:projector-close', async () => {
  return closeExternalProjectorWindow();
});

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    createRotatingFileLogger,
    mainLogger,
    logsDir,
    redactLogText,
    withDataLock,
    loadData,
    saveDataAtomic,
    shallowMerge,
    mergeBackupData,
    encryptSecret,
    decryptSecret,
    PREFERRED_LOCAL_PORTS,
    listenOnPreferredPorts,
    startLocalServer,
    isSafeHttpUrl,
    isAllowedAuthPopupUrl,
    isAllowedLocalNavigation,
    evaluateWindowOpen,
    createWindow,
    createTray,
    handleWindowCloseToTray,
    setupAutoUpdater,
    getUpdateState,
    checkForAppUpdates,
    downloadAppUpdate,
    installAppUpdate,
    getProjectorDisplays,
    openExternalProjectorWindow,
    sendProjectorState,
    closeExternalProjectorWindow
  };
}
