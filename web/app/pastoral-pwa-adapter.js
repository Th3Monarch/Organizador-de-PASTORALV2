/**
 * pastoral-pwa-adapter.js
 * Adaptador Web / iOS PWA para Organizador de Pastoral 2.0
 *
 * Reemplaza el puente de Electron (`window.pastoral`) con APIs web nativas:
 * - Persistencia segura en localStorage con migración de esquema unificado
 * - IA de Google Gemini Oficial y OpenRouter con Streaming SSE y Function Calling completo (25 tools)
 * - Respaldos locales, santoral enriquecido, Evangelio diario y Oración Matutina estructurada
 * - Impresión AirPrint y sincronización bidireccional con Firebase Firestore
 *
 * Autor: Manuel Guia
 */

(function (global) {
  'use strict';

  const STORAGE_KEY = 'pastoral_app_data_v2';
  const BACKUPS_KEY = 'pastoral_app_backups_v2';
  const MIGRATION_FLAG_KEY = 'pastoral_idb_migrated_v1';
  const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
  const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

  const streamChunkListeners = new Set();
  const streamStatusListeners = new Set();
  const dataUpdatedListeners = new Set();
  const appActionListeners = new Set();
  const updateStatusListeners = new Set();
  const projectorStateListeners = new Set();
  const projectorClosedListeners = new Set();
  let externalProjectorPopup = null;
  let projectorPopupPoll = null;
  let projectorBroadcastChannel = null;
  let currentAbortController = null;
  let waitingServiceWorker = null;
  let pwaUpdateState = {
    supported: typeof navigator !== 'undefined' && 'serviceWorker' in navigator,
    platform: 'pwa',
    currentVersion: '2.8.0',
    status: 'idle',
    availableVersion: '',
    progress: 0,
    releaseNotes: '',
    message: '',
    error: '',
    checkedAt: null
  };

  function emitPwaUpdateStatus(patch = {}) {
    pwaUpdateState = { ...pwaUpdateState, ...patch };
    const snapshot = { ...pwaUpdateState };
    updateStatusListeners.forEach((cb) => {
      try { cb(snapshot); } catch (_) {}
    });
    return snapshot;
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
    if (!rawDate || typeof rawDate !== 'string') return '';
    const trimmed = rawDate.trim();
    const iso = trimmed.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
    if (iso) {
      return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
    }
    const lat = trimmed.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
    if (lat) {
      return `${lat[3]}-${lat[2].padStart(2, '0')}-${lat[1].padStart(2, '0')}`;
    }
    return trimmed;
  }

  const DELETED_ID_TTL_MS = 90 * 24 * 60 * 60 * 1000;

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

  function recordDeletedId(data, id) {
    if (!data || !id) return;
    if (!data.deletedIds || typeof data.deletedIds !== 'object' || Array.isArray(data.deletedIds)) {
      data.deletedIds = {};
    }
    data.deletedIds[id] = Date.now();
  }

  function toEpochMs(val) {
    if (val === null || val === undefined || val === '') return 0;
    if (typeof val === 'number') return Number.isFinite(val) && val > 0 ? val : 0;
    if (val instanceof Date) {
      const t = val.getTime();
      return Number.isFinite(t) && t > 0 ? t : 0;
    }
    const parsed = Date.parse(String(val));
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }

  function scoreItemFields(item) {
    if (!item || typeof item !== 'object') return 0;
    let score = 0;
    for (const [k, v] of Object.entries(item)) {
      if (k === 'id' || k === 'updatedAt' || k === 'createdAt') continue;
      if (v === null || v === undefined) continue;
      if (typeof v === 'string') {
        if (v.trim().length > 0) score += 1;
      } else if (Array.isArray(v)) {
        if (v.length > 0) score += 1;
      } else if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) {
        score += 1;
      } else if (typeof v === 'object') {
        if (scoreItemFields(v) > 0) score += 1;
      }
    }
    return score;
  }

  function mergeBackupCollectionsById(currentArr, importedArr) {
    const map = new Map();
    const unkeyed = [];
    const seenUnkeyed = new Set();

    (Array.isArray(currentArr) ? currentArr : []).forEach((item) => {
      if (!item || typeof item !== 'object') return;
      if (item.id !== undefined && item.id !== null && String(item.id) !== '') {
        map.set(String(item.id), item);
      } else {
        const sig = JSON.stringify(item);
        if (!seenUnkeyed.has(sig)) {
          seenUnkeyed.add(sig);
          unkeyed.push(item);
        }
      }
    });

    (Array.isArray(importedArr) ? importedArr : []).forEach((impItem) => {
      if (!impItem || typeof impItem !== 'object') return;
      if (impItem.id === undefined || impItem.id === null || String(impItem.id) === '') {
        const sig = JSON.stringify(impItem);
        if (!seenUnkeyed.has(sig)) {
          seenUnkeyed.add(sig);
          unkeyed.push(impItem);
        }
        return;
      }
      const key = String(impItem.id);
      const curItem = map.get(key);
      if (!curItem) {
        map.set(key, impItem);
        return;
      }
      const curTs = toEpochMs(curItem.updatedAt) || toEpochMs(curItem.createdAt);
      const impTs = toEpochMs(impItem.updatedAt) || toEpochMs(impItem.createdAt);
      if (impTs > curTs) {
        map.set(key, impItem);
      } else if (impTs === curTs && scoreItemFields(impItem) > scoreItemFields(curItem)) {
        map.set(key, impItem);
      }
    });

    return [...Array.from(map.values()), ...unkeyed];
  }

  function mergeBackupData(currentData, importedRaw) {
    if (!importedRaw || typeof importedRaw !== 'object' || Array.isArray(importedRaw)) {
      throw new Error('Estructura de archivo de respaldo inválida.');
    }

    const current = normalizePwaData(currentData || {});
    const imported = normalizePwaData(importedRaw);
    const merged = cloneDeep(current);

    const colSpecs = [
      ['notes', Array.isArray(importedRaw.notes)],
      ['events', Array.isArray(importedRaw.events)],
      ['tasks', Array.isArray(importedRaw.tasks)],
      ['groups', Array.isArray(importedRaw.groups)],
      ['persons', Array.isArray(importedRaw.persons) || Array.isArray(importedRaw.people)],
      ['songs', Array.isArray(importedRaw.songs)],
      ['liturgicalScripts', Array.isArray(importedRaw.liturgicalScripts)],
      ['attendance', Array.isArray(importedRaw.attendance)],
      ['finance', Array.isArray(importedRaw.finance)],
      ['customSongs', Array.isArray(importedRaw.customSongs)],
      ['customTemplates', Array.isArray(importedRaw.customTemplates)],
      ['chat', Array.isArray(importedRaw.chat)]
    ];

    const activeIds = new Set();
    for (const [col, hasInImport] of colSpecs) {
      if (hasInImport) {
        merged[col] = mergeBackupCollectionsById(current[col], imported[col]);
      } else if (!Array.isArray(merged[col])) {
        merged[col] = [];
      }
      for (const item of merged[col]) {
        if (item && item.id !== undefined && item.id !== null) {
          activeIds.add(String(item.id));
        }
      }
    }

    const combinedDeleted = {};
    for (const src of [imported.deletedIds, current.deletedIds]) {
      if (src && typeof src === 'object' && !Array.isArray(src)) {
        for (const [id, ts] of Object.entries(src)) {
          if (activeIds.has(String(id))) continue;
          const num = Number(ts);
          if (Number.isFinite(num) && num > 0) {
            combinedDeleted[id] = Math.max(combinedDeleted[id] || 0, num);
          }
        }
      }
    }
    merged.deletedIds = pruneDeletedIds(combinedDeleted);

    if (importedRaw.settings && typeof importedRaw.settings === 'object') {
      const curSettings = (current.settings && typeof current.settings === 'object') ? current.settings : {};
      const impSettings = (imported.settings && typeof imported.settings === 'object') ? imported.settings : {};
      const curCloud = (curSettings.cloud && typeof curSettings.cloud === 'object') ? curSettings.cloud : {};
      const impCloud = (impSettings.cloud && typeof impSettings.cloud === 'object') ? impSettings.cloud : {};
      const nextSettings = { ...curSettings };
      for (const k of Object.keys(importedRaw.settings)) {
        if (k === 'cloud') continue;
        if (impSettings[k] !== undefined) {
          nextSettings[k] = impSettings[k];
        }
      }
      nextSettings.cloud = {
        ...curCloud,
        ...(importedRaw.settings.cloud ? impCloud : {}),
        apiKey: impCloud.apiKey || curCloud.apiKey || ''
      };
      merged.settings = nextSettings;
    }

    return merged;
  }

  function normalizeGeminiModel(model) {
    if (!model || typeof model !== 'string') return 'gemini-2.5-flash';
    const clean = model.trim().replace(/^models\//, '');
    if (
      !clean ||
      clean === 'gemini-3.8-flash' ||
      clean === 'gemini-flash-latest' ||
      clean.includes('gemma') ||
      clean.includes('nemotron') ||
      clean.includes('llama')
    ) {
      return 'gemini-2.5-flash';
    }
    return clean;
  }

  function parseDataUrl(dataUrl) {
    if (!dataUrl || typeof dataUrl !== 'string') {
      return { mimeType: 'application/octet-stream', base64Data: '' };
    }
    const match = dataUrl.match(/^data:([^;]+);base64,([\s\S]+)$/);
    if (match) {
      return { mimeType: match[1].trim(), base64Data: match[2].replace(/\s/g, '') };
    }
    return { mimeType: 'application/octet-stream', base64Data: dataUrl.replace(/\s/g, '') };
  }

  function parseStrictJsonObject(rawText) {
    if (!rawText || typeof rawText !== 'string') return null;
    let cleaned = rawText.trim();
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    try {
      return JSON.parse(cleaned);
    } catch (_) {
      const m = cleaned.match(/\{[\s\S]*\}/);
      if (m) {
        try { return JSON.parse(m[0]); } catch (__) {}
      }
    }
    return null;
  }

  function extractAiErrorMessage(errDataOrText, status) {
    if (!errDataOrText) return status ? `Error HTTP ${status}` : 'Error desconocido';
    let parsed = typeof errDataOrText === 'object' ? errDataOrText : null;
    if (!parsed && typeof errDataOrText === 'string') {
      try { parsed = JSON.parse(errDataOrText); } catch (_) {}
    }
    if (parsed && parsed.error) {
      const details = parsed.error.details;
      const reason = Array.isArray(details) && details[0]?.reason;
      const msg = parsed.error.message || '';
      if (reason === 'ACCESS_TOKEN_TYPE_UNSUPPORTED' || parsed.error.status === 'UNAUTHENTICATED' || msg.toLowerCase().includes('api key not valid')) {
        return 'Clave no autorizada para la API de Gemini (401: ACCESS_TOKEN_TYPE_UNSUPPORTED). Tu proyecto de Google Cloud debe tener habilitada la "Generative Language API". Actívala en console.cloud.google.com/apis/library/generativelanguage.googleapis.com o genera una clave en Google AI Studio.';
      }
      if (msg) return msg;
    }
    if (parsed && parsed.message) return parsed.message;
    if (status === 429 || String(errDataOrText).includes('429')) {
      return 'Límite de solicitudes temporal (429 Rate Limit). Espera unos segundos o cambia de modelo.';
    }
    return typeof errDataOrText === 'string' ? errDataOrText.slice(0, 180) : `Error HTTP ${status || 500}`;
  }

  function getDefaultSongsCopy() {
    const songSource = (typeof PastoralSongData !== 'undefined' && PastoralSongData.DEFAULT_SONGS)
      ? PastoralSongData.DEFAULT_SONGS
      : (global.PastoralSongData && global.PastoralSongData.DEFAULT_SONGS ? global.PastoralSongData.DEFAULT_SONGS : []);
    return cloneDeep(songSource);
  }

  function createSeedData() {
    const todayStr = formatLocalDateYMD(new Date());
    const twoDaysLater = formatLocalDateYMD(new Date(Date.now() + 86400000 * 2));
    const threeDaysLater = formatLocalDateYMD(new Date(Date.now() + 86400000 * 3));
    const nowIso = new Date().toISOString();

    return {
      deletedIds: {},
      notes: [
        {
          id: 'note-seed-1',
          title: 'Reunión de Pastoral Escolar - Inicio de Trimestre',
          body: '### Temas acordados:\n- **Misa Escolar:** Organizar lecturas con estudiantes y equipo docente.\n- **Coro:** Ensayar cantos del repertorio de Comunión.\n- **Campaña Solidaria:** Recolectar útiles y alimentos para familias necesitadas.\n\n> "Contemplar y dar a los demás los frutos de lo contemplado."',
          tags: ['Reunión', 'Misa', 'Planificación'],
          createdAt: nowIso,
          updatedAt: nowIso
        }
      ],
      events: [
        {
          id: 'ev-seed-1',
          title: 'Misa Primer Viernes de Mes',
          category: 'Misa',
          date: todayStr,
          time: '09:00',
          location: 'Capilla del Colegio',
          repeat: 'none',
          repeatUntil: '',
          description: 'Misa comunitaria en honor al Sagrado Corazón de Jesús con bendición especial de la comunidad escolar.',
          attendees: 'Estudiantes y Docentes',
          scriptId: null,
          checklist: []
        }
      ],
      tasks: [
        {
          id: 'task-seed-1',
          title: 'Preparar cirios y formas para la Eucaristía',
          priority: 'alta',
          done: false,
          due: twoDaysLater,
          notes: '',
          createdAt: nowIso
        },
        {
          id: 'task-seed-2',
          title: 'Imprimir guiones litúrgicos para los monitores',
          priority: 'media',
          done: false,
          due: threeDaysLater,
          notes: '',
          createdAt: nowIso
        }
      ],
      groups: [
        {
          id: 'group-seed-1',
          name: 'Coro Pastoral Escolar',
          leader: 'Agente Pastoral',
          description: 'Acompañar con la música las misas escolares y celebraciones litúrgicas.',
          members: '16 integrantes'
        }
      ],
      persons: [
        {
          id: 'person-seed-1',
          name: 'Coordinador Pastoral',
          role: 'Coordinación General de Pastoral',
          group: 'Equipo Pastoral',
          contact: 'pastoral@colegio.edu',
          notes: ''
        }
      ],
      chat: [],
      songs: getDefaultSongsCopy(),
      liturgicalScripts: [],
      attendance: [],
      finance: [],
      saintOfTheDay: null,
      dailyReadings: null,
      settings: {
        pastorName: 'Agente Pastoral',
        schoolName: 'Colegio Católico',
        theme: 'light',
        colorPalette: 'amber',
        customColor: '#d97706',
        backgroundStyle: 'tinted',
        showWelcome: true,
        notifications: true,
        cloud: {
          provider: 'gemini',
          apiKey: '',
          model: 'gemini-2.5-flash'
        }
      }
    };
  }

  /**
   * Normaliza datos guardados en localStorage migrando campos legados del adaptador PWA al esquema unificado.
   */
  function normalizePwaData(raw) {
    const base = createSeedData();
    if (!raw || typeof raw !== 'object') return base;

    const merged = { ...base, ...raw };
    merged.deletedIds = pruneDeletedIds(
      (raw.deletedIds && typeof raw.deletedIds === 'object' && !Array.isArray(raw.deletedIds))
        ? { ...raw.deletedIds }
        : {}
    );

    // Migrar settings
    const rawSettings = (raw.settings && typeof raw.settings === 'object') ? raw.settings : {};
    merged.settings = { ...base.settings, ...rawSettings };
    if (!merged.settings.pastorName && rawSettings.userName) {
      merged.settings.pastorName = rawSettings.userName;
    }
    const rawCloud = (rawSettings.cloud && typeof rawSettings.cloud === 'object') ? rawSettings.cloud : {};
    const inferredProvider = rawCloud.provider || rawSettings.aiProvider || 'gemini';
    const inferredKey = rawCloud.apiKey
      || (inferredProvider === 'openrouter' ? rawSettings.openRouterApiKey : rawSettings.geminiApiKey)
      || rawSettings.geminiApiKey
      || rawSettings.openRouterApiKey
      || '';
    const inferredModel = rawCloud.model
      || (inferredProvider === 'openrouter' ? rawSettings.openRouterModel : rawSettings.geminiModel)
      || (inferredProvider === 'gemini' ? 'gemini-2.5-flash' : 'openrouter/free');

    merged.settings.cloud = {
      provider: inferredProvider,
      apiKey: inferredKey,
      model: inferredProvider === 'gemini' ? normalizeGeminiModel(inferredModel) : inferredModel
    };
    if (merged.settings.cloud.apiKey && (merged.settings.cloud.apiKey.startsWith('AQ.') || merged.settings.cloud.apiKey.startsWith('AIza'))) {
      merged.settings.cloud.provider = 'gemini';
      merged.settings.cloud.model = normalizeGeminiModel(merged.settings.cloud.model);
    }

    // Migrar notes (content -> body)
    merged.notes = (Array.isArray(raw.notes) ? raw.notes : base.notes).filter(Boolean).map(n => ({
      ...n,
      body: n.body !== undefined ? n.body : (n.content || ''),
      tags: Array.isArray(n.tags) ? n.tags : []
    }));

    // Migrar events
    merged.events = (Array.isArray(raw.events) ? raw.events : base.events).filter(Boolean).map(e => ({
      repeat: 'none',
      repeatUntil: '',
      description: '',
      attendees: '',
      scriptId: null,
      checklist: [],
      ...e,
      date: normalizeYmdDate(e.date || '')
    }));

    // Migrar tasks (completed -> done, dueDate -> due)
    merged.tasks = (Array.isArray(raw.tasks) ? raw.tasks : base.tasks).filter(Boolean).map(t => ({
      ...t,
      done: t.done !== undefined ? Boolean(t.done) : Boolean(t.completed),
      due: normalizeYmdDate(t.due !== undefined ? t.due : (t.dueDate || '')),
      priority: t.priority || 'media',
      notes: t.notes || ''
    }));

    // Migrar groups (coordinator -> leader, mission -> description, membersCount -> members)
    merged.groups = (Array.isArray(raw.groups) ? raw.groups : base.groups).filter(Boolean).map(g => ({
      ...g,
      leader: g.leader !== undefined ? g.leader : (g.coordinator || ''),
      description: g.description !== undefined ? g.description : (g.mission || ''),
      members: g.members !== undefined ? g.members : (g.membersCount !== undefined ? `${g.membersCount} integrantes` : '')
    }));

    // Migrar people -> persons
    const rawPersons = Array.isArray(raw.persons) ? raw.persons : (Array.isArray(raw.people) ? raw.people : base.persons);
    merged.persons = rawPersons.filter(Boolean).map(p => ({
      ...p,
      group: p.group || '',
      contact: p.contact !== undefined ? p.contact : [p.phone, p.email].filter(Boolean).join(' · '),
      notes: p.notes || ''
    }));

    merged.chat = Array.isArray(raw.chat) ? raw.chat : [];
    merged.liturgicalScripts = Array.isArray(raw.liturgicalScripts)
      ? raw.liturgicalScripts.filter(s => s && s.id && !s.id.startsWith('template-'))
      : [];
    merged.attendance = Array.isArray(raw.attendance) ? raw.attendance.filter(Boolean) : [];
    merged.finance = Array.isArray(raw.finance) ? raw.finance.filter(Boolean) : [];

    const defaultSongs = getDefaultSongsCopy();
    if (!Array.isArray(raw.songs) || raw.songs.length === 0) {
      merged.songs = defaultSongs;
    } else {
      const defMap = new Map(defaultSongs.map(s => [s.id, s]));
      merged.songs = raw.songs.filter(Boolean).map(s => {
        if (defMap.has(s.id)) {
          const def = defMap.get(s.id);
          const hasSections = (s.lyricsWithChords || '').includes('[CORO]') || (s.lyricsWithChords || '').includes('[ESTROFA');
          if (!hasSections) {
            return { ...def, ...s, lyricsWithChords: def.lyricsWithChords };
          }
        }
        return s;
      });
    }

    return merged;
  }

  // Diccionario local de santos destacados con arte sacro e historia
  const LOCAL_SAINTS = {
    '10-15': {
      name: 'Santa Teresa de Jesús',
      title: 'Virgen y Doctora de la Iglesia',
      martirology: 'Memoria de santa Teresa de Jesús, virgen y doctora de la Iglesia, nacida en Ávila (España), que reformó la Orden Carmelita con espíritu contemplativo y escribió obras maestras de la mística cristiana.',
      history: 'Santa Teresa de Cepeda y Ahumada ingresó en el convento de la Encarnación de Ávila. Movida por una profunda experiencia de Dios, inició la reforma del Carmelo fundando conventos descalzos basados en la pobreza, el silencio y la continua oración.',
      quote: 'Nada te turbe, nada te espante, todo se pasa, Dios no se muda; la paciencia todo lo alcanza; quien a Dios tiene nada le falta: Sólo Dios basta.',
      imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/5/5d/Teresa_de_Jes%C3%BAs_%28cropped%29.jpg/330px-Teresa_de_Jes%C3%BAs_%28cropped%29.jpg'
    },
    '10-17': {
      name: 'San Ignacio de Antioquía',
      title: 'Obispo y Mártir',
      martirology: 'Memoria de san Ignacio, obispo y mártir, discípulo del apóstol san Juan y segundo sucesor de san Pedro en la sede de Antioquía, quien consumó su glorioso martirio en Roma bajo el emperador Trajano.',
      history: 'San Ignacio fue el tercer obispo de Antioquía de Siria. Durante su viaje hacia el martirio en Roma, redactó siete célebres cartas a diversas comunidades cristianas defendiendo la unidad de la Iglesia y la Eucaristía.',
      quote: 'Trigo de Dios soy, y por los dientes de las fieras he de ser molido para ser presentado como pan limpio de Cristo.',
      imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/5/56/Ignatius_of_Antiochie%2C_poss._by_Johann_Apakass_%2817th_c.%2C_Pushkin_museum%29.jpg/330px-Ignatius_of_Antiochie%2C_poss._by_Johann_Apakass_%2817th_c.%2C_Pushkin_museum%29.jpg'
    },
    '10-18': {
      name: 'San Lucas',
      title: 'Evangelista',
      martirology: 'Fiesta de san Lucas, evangelista, médico de profesión, fiel compañero del apóstol san Pablo, que transmitió el Evangelio de la misericordia divina.',
      history: 'Acompañó a San Pablo en varios viajes misioneros. Su Evangelio destaca la misericordia de Jesús hacia los pobres, el papel de las mujeres en el ministerio cristiano y los relatos de la infancia del Señor.',
      quote: 'El Espíritu del Señor está sobre mí, porque me ha ungido para anunciar la Buena Noticia a los pobres.',
      imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/e/e6/Saint_Luke_the_Evangelist_-_icon.jpeg/330px-Saint_Luke_the_Evangelist_-_icon.jpeg'
    },
    '10-22': {
      name: 'San Juan Pablo II',
      title: 'Papa',
      martirology: 'Memoria de san Juan Pablo II (Karol Wojtyła), papa, quien guio a la Iglesia hacia el tercer milenio con incansable celo pastoral y creador de las Jornadas Mundiales de la Juventud.',
      history: 'Nacido en Polonia, sirvió como sacerdote, obispo de Cracovia y Papa desde 1978 hasta 2005. Apóstol de la juventud, defensor de la dignidad humana y gran devoto de la Virgen María («Totus Tuus»).',
      quote: '¡No tengan miedo! Abran, más todavía, ¡abran de par en par las puertas a Cristo!',
      imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/4/4e/John_Paul_II_1980.jpg/330px-John_Paul_II_1980.jpg'
    },
    '10-28': {
      name: 'Santos Simón y Judas Tadeo',
      title: 'Apóstoles de Cristo',
      martirology: 'Fiesta de los santos apóstoles Simón el Zelote y Judas Tadeo, quienes anunciaron el Evangelio con valentía.',
      history: 'Elegidos personalmente por Jesús en el grupo de los Doce, predicaron la Buena Nueva y fortalecieron las primeras comunidades cristianas.',
      quote: 'A Aquel que es poderoso para guardarlos sin caída... sea la gloria y el honor.',
      imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/1/14/Saint_Jude_Thaddaeus.jpg/330px-Saint_Jude_Thaddaeus.jpg'
    },
    '11-01': {
      name: 'Todos los Santos',
      title: 'Solemnidad Universal de la Iglesia',
      martirology: 'Solemne conmemoración conjunta de todos los bienaventurados que gozan de la presencia de Dios.',
      history: 'Esta gran solemnidad celebra a la multitud innumerable de creyentes que vivieron las Bienaventuranzas en lo cotidiano de sus vidas.',
      quote: 'Alégrense y regocíjense, porque su recompensa será grande en los cielos.',
      imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/6/6f/Fra_Angelico_-_The_Forerunners_of_Christ_with_Saints_and_Martyrs_-_National_Gallery.jpg/330px-Fra_Angelico_-_The_Forerunners_of_Christ_with_Saints_and_Martyrs_-_National_Gallery.jpg'
    },
    '11-02': {
      name: 'Fieles Difuntos',
      title: 'Conmemoración de la Iglesia',
      martirology: 'La santa Iglesia ofrece el sacrificio eucarístico y oraciones por todos los hermanos que nos precedieron con el signo de la fe.',
      history: 'Desde los primeros siglos, los cristianos oraron por los difuntos en la certeza de la comunión de los santos y la esperanza de la resurrección.',
      quote: 'Yo soy la Resurrección y la Vida; el que cree en mí, aunque haya muerto, vivirá.',
      imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/0/07/The_Resurrection_of_Christ_by_No%C3%ABl_Coypel.jpg/330px-The_Resurrection_of_Christ_by_No%C3%ABl_Coypel.jpg'
    },
    '11-03': {
      name: 'San Martín de Porres',
      title: 'Religioso Dominico (O.P.)',
      martirology: 'Fiesta de san Martín de Porres, hermano de la Orden de Predicadores en Lima (Perú), heraldo de la caridad y la humildad.',
      history: 'Recibido en el convento de Santo Domingo de Lima, dedicó su vida al cuidado de los enfermos, los pobres y los huérfanos con profunda contemplación y humildad.',
      quote: 'Yo te curo, Dios te sana.',
      imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/73/San_Mart%C3%ADn_de_Porres.jpg/330px-San_Mart%C3%ADn_de_Porres.jpg'
    },
    '11-15': {
      name: 'San Alberto Magno',
      title: 'Obispo, Doctor de la Iglesia (O.P.)',
      martirology: 'Memoria de san Alberto Magno, fraile dominico que armonizó la fe cristiana con la investigación científica y filosófica.',
      history: 'Fraile de la Orden de Santo Domingo y maestro de Santo Tomás de Aquino, enseñó que la razón y la fe provienen del mismo Dios.',
      quote: 'Nuestra intención en la ciencia natural es investigar las causas que obran en la naturaleza.',
      imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/1/1d/Albertus_Magnus.jpg/330px-Albertus_Magnus.jpg'
    },
    '01-28': {
      name: 'Santo Tomás de Aquino',
      title: 'Presbítero y Doctor de la Iglesia (O.P.)',
      martirology: 'Memoria de santo Tomás de Aquino, fraile dominico y Doctor Angélico cuya sabiduría teológica ilumina la Iglesia.',
      history: 'Autor de la Summa Theologiae y de grandes himnos eucarísticos como el Pange Lingua y Adoro Te Devote.',
      quote: 'La gracia no destruye la naturaleza, sino que la perfecciona.',
      imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/6/69/St-thomas-aquinas.jpg/330px-St-thomas-aquinas.jpg'
    },
    '04-29': {
      name: 'Santa Catalina de Siena',
      title: 'Virgen y Doctora de la Iglesia (O.P.)',
      martirology: 'Fiesta de santa Catalina de Siena, laica dominica, incansable defensora de la verdad y la comunión eclesial.',
      history: 'Consagrada a Cristo en la Orden de Predicadores, su Diálogo de la Divina Providencia es una cumbre de la mística católica.',
      quote: '¡Si son lo que deben ser, prenderán fuego al mundo entero!',
      imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/7/7b/Saint_Catherine_of_Siena_by_Baldassare_Franceschini.jpg/330px-Saint_Catherine_of_Siena_by_Baldassare_Franceschini.jpg'
    },
    '08-08': {
      name: 'Santo Domingo de Guzmán',
      title: 'Fundador de la Orden de Predicadores (O.P.)',
      martirology: 'Solemnidad de santo Domingo de Guzmán, fundador de la Orden de Predicadores para el anuncio contemplativo de la Palabra.',
      history: 'Hombre de oración constante y estudio de la Verdad; sólo hablaba con Dios o de Dios.',
      quote: 'Hablar con Dios o de Dios.',
      imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/e/e0/Saint_Dominic_by_Fra_Angelico.jpg/330px-Saint_Dominic_by_Fra_Angelico.jpg'
    },
    '08-23': {
      name: 'Santa Rosa de Lima',
      title: 'Virgen (O.P.), Patrona de América y Filipinas',
      martirology: 'Fiesta de santa Rosa de Lima, primera santa de América y terciaria dominica consagrada a la caridad fraterna.',
      history: 'Siguió las huellas de Santa Catalina de Siena en Lima, sirviendo con inmenso amor a los enfermos y necesitados.',
      quote: 'Aparte de la cruz no hay otra escala por la que podamos subir al cielo.',
      imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/3/3f/Angelino_Medoro_-_Santa_Rosa_de_Lima.jpg/330px-Angelino_Medoro_-_Santa_Rosa_de_Lima.jpg'
    }
  };

  function isHttpsProtocol() {
    try {
      const loc = (typeof global !== 'undefined' && global.location) || (typeof location !== 'undefined' ? location : null);
      return Boolean(loc && loc.protocol === 'https:');
    } catch (_) {
      return false;
    }
  }

  async function fetchLiturgyProxy(params) {
    if (!isHttpsProtocol() || typeof fetch !== 'function' || typeof AbortController !== 'function') {
      return null;
    }
    const ctrl = new AbortController();
    const tid = setTimeout(() => ctrl.abort(), 8500);
    try {
      const qs = Object.entries(params || {})
        .filter(([, v]) => v !== undefined && v !== null && v !== '')
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
        .join('&');
      const res = await fetch(`/api/liturgy?${qs}`, { signal: ctrl.signal });
      if (!res || !res.ok) return null;
      return await res.json();
    } catch (_) {
      return null;
    } finally {
      clearTimeout(tid);
    }
  }

  async function fetchSaintImageOnline(saintName, dateKey = '') {
    if (!saintName || typeof fetch !== 'function') return null;

    if (isHttpsProtocol()) {
      const proxyData = await fetchLiturgyProxy({
        type: 'saint',
        date: dateKey || formatLocalDateYMD(new Date()),
        name: saintName
      });
      const proxyImg = proxyData && (proxyData.imageUrl || proxyData.saint?.imageUrl);
      if (proxyImg) return proxyImg;
    }

    const cleanName = saintName.replace(/^(san|santa|santos|santas|beato|beata|santo)\s+/i, '').trim();
    const searchVariants = [saintName, cleanName, `San ${cleanName}`, `Santa ${cleanName}`];

    for (const name of searchVariants) {
      try {
        const ctrl = new AbortController();
        const tid = setTimeout(() => ctrl.abort(), 3500);
        const url = `https://es.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(name)}`;
        const res = await fetch(url, { signal: ctrl.signal });
        clearTimeout(tid);
        if (res.ok) {
          const data = await res.json();
          const img = data.thumbnail?.source || data.originalimage?.source;
          if (img) return img;
        }
      } catch (_) {}
    }
    return null;
  }

  function cleanEvangelizoText(html) {
    if (!html) return '';
    let plain = '';
    if (typeof document !== 'undefined') {
      const tmp = document.createElement('div');
      tmp.innerHTML = html.replace(/<br\s*[\/]?>/gi, '\n').replace(/<\/(p|div|tr|h[1-6])>/gi, '\n\n');
      plain = tmp.textContent || tmp.innerText || '';
    } else {
      plain = html
        .replace(/<style[\s\S]*?<\/style>/gi, '')
        .replace(/<script[\s\S]*?<\/script>/gi, '')
        .replace(/<br\s*[\/]?>/gi, '\n')
        .replace(/<\/(p|div|tr|h[1-6])>/gi, '\n\n')
        .replace(/<[^>]+>/g, '');
    }
    return plain
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => {
        const l = line.toLowerCase();
        if (!l) return false;
        if (l.includes('evangeliodeldia.org') || l.includes('evangelizo.org')) return false;
        if (l.includes('para recibir cada mañana') || l.includes('para recibir el evangelio')) return false;
        if (l.includes('extraído de la biblia') || l.includes('libro del pueblo de dios')) return false;
        if (l.includes('registrarse:') || l.includes('por correo electrónico, registrarse') || /^registrarse\b/.test(l)) return false;
        if (l.startsWith('fuente:') || l.includes('copyright') || l.includes('todos los derechos reservados')) return false;
        return true;
      })
      .join('\n\n')
      .trim();
  }

  async function fetchEvangelizoParam(dateStr, type, content = '') {
    if (typeof fetch !== 'function') return '';
    const ctrl = new AbortController();
    const tid = setTimeout(() => ctrl.abort(), 4500);
    try {
      const q = content ? `date=${dateStr}&lang=SP&type=${type}&content=${content}` : `date=${dateStr}&lang=SP&type=${type}`;
      const res = await fetch(`https://feed.evangelizo.org/v2/reader.php?${q}`, { signal: ctrl.signal });
      clearTimeout(tid);
      if (!res.ok) return '';
      const txt = await res.text();
      if (!txt || txt.includes('Error : wrong param') || txt.includes('<title>Reader Evangelizo</title>')) return '';
      return cleanEvangelizoText(txt);
    } catch (_) {
      clearTimeout(tid);
      return '';
    }
  }

  async function callDirectTextAI({ provider = 'gemini', apiKey, model, prompt, imageDataUrl = '', temperature = 0.7 }) {
    const cleanKey = (apiKey || '').trim();
    if (!cleanKey || typeof fetch !== 'function') return '';

    if (provider === 'gemini') {
      const targetModel = normalizeGeminiModel(model);
      const url = `${GEMINI_BASE_URL}/models/${encodeURIComponent(targetModel)}:generateContent?key=${encodeURIComponent(cleanKey)}`;
      const parts = [{ text: prompt }];
      if (imageDataUrl) {
        const { mimeType, base64Data } = parseDataUrl(imageDataUrl);
        if (base64Data) parts.push({ inlineData: { mimeType, data: base64Data } });
      }
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': cleanKey
        },
        body: JSON.stringify({
          contents: [{ role: 'user', parts }],
          generationConfig: { temperature }
        })
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(extractAiErrorMessage(errText, res.status));
      }
      const data = await res.json();
      return data.candidates?.[0]?.content?.parts?.[0]?.text || '';
    }

    const targetModel = model || 'openrouter/free';
    const userContent = imageDataUrl
      ? [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: imageDataUrl } }]
      : prompt;
    const payload = {
      model: targetModel,
      messages: [{ role: 'user', content: userContent }],
      temperature
    };
    if (targetModel === 'openrouter/free') {
      payload.models = ['openrouter/free', 'google/gemma-4-31b-it:free', 'minimax/minimax-m3.1-flash:free'];
    }
    const res = await fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${cleanKey}`,
        'HTTP-Referer': typeof window !== 'undefined' ? window.location.origin : 'https://pastoral.app',
        'X-Title': 'Organizador Pastoral PWA'
      },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(extractAiErrorMessage(errText, res.status));
    }
    const data = await res.json();
    return data.choices?.[0]?.message?.content || '';
  }

  function getOfflineMorningPrayer({ audience = 'juvenil', gospel, schoolName = 'nuestro colegio' }) {
    const gTitle = gospel?.title || 'la Palabra de Dios';
    const gVerse = gospel?.shortText || 'El Señor es nuestro Pastor, nada nos falta.';

    if (audience === 'infantil') {
      return {
        title: `Oración de la Mañana con Jesús (${gTitle})`,
        signOfCross: 'En el nombre del Padre, y del Hijo y del Espíritu Santo. Amén.',
        gospelEcho: `Jesús hoy nos dice con alegría en el Evangelio: «${gVerse}»`,
        reflection: `Buenos días, Señor Jesús. Hoy empezamos un nuevo día en ${schoolName}. Te damos gracias por nuestros amigos, por los profesores que nos enseñan y por nuestra familia que nos cuida con amor. Ayúdanos a compartir, ser pacientes y llevar alegría a quien lo necesite.`,
        petitions: [
          'Por los niños enfermos o tristes, para que Jesús los acompañe y consuele.',
          'Por nuestro colegio, para que sea siempre un lugar de amistad, estudio y paz.'
        ],
        closing: 'Padre Nuestro que estás en el cielo... Sagrado Corazón de Jesús, en Ti confío. Amén.',
        source: 'Plantilla Pastoral Escolar - Nivel Infantil/Básica'
      };
    }

    if (audience === 'docentes') {
      return {
        title: `Oración Docente y Vocacional ante el Evangelio (${gTitle})`,
        signOfCross: 'En el nombre del Padre, y del Hijo y del Espíritu Santo. Amén.',
        gospelEcho: `La Palabra de hoy nos interpela: «${gVerse}»`,
        reflection: `Señor Jesús, Maestro de maestros: al comenzar esta jornada educativa en ${schoolName}, ponemos en tus manos nuestras palabras, nuestra paciencia y nuestra vocación. Danos sabiduría para descubrir tu rostro en cada estudiante y sembrar esperanza y verdad.`,
        petitions: [
          'Por nuestra comunidad educativa: directivos, docentes, asistentes y familias, para trabajar en armonía.',
          'Por los estudiantes que atraviesan momentos difíciles, para que encuentren acogida y guía.'
        ],
        closing: 'Santa María, Reina de los Educadores y Madre nuestra, ruega por nosotros. Amén.',
        source: 'Plantilla Pastoral Escolar - Docentes y Educadores'
      };
    }

    if (audience === 'familias') {
      return {
        title: `Oración para la Familia y el Hogar (${gTitle})`,
        signOfCross: 'En el nombre del Padre, y del Hijo y del Espíritu Santo. Amén.',
        gospelEcho: `Escuchamos en el Evangelio de hoy: «${gVerse}»`,
        reflection: `Buen Dios, bendice nuestro hogar y la comunidad de ${schoolName}. Te entregamos las alegrías y preocupaciones de nuestras familias. Que en nuestras casas reine el diálogo, el perdón sincero y el agradecimiento.`,
        petitions: [
          'Por la salud, el trabajo y la paz en cada hogar de nuestra comunidad escolar.',
          'Por nuestros niños y jóvenes, para que crezcan en fe, nobleza y servicio.'
        ],
        closing: 'San José y la Sagrada Familia de Nazaret, custodien nuestros hogares. Amén.',
        source: 'Plantilla Pastoral Escolar - Familias y Apoderados'
      };
    }

    return {
      title: `Oración Juvenil de la Mañana: ${gTitle}`,
      signOfCross: 'En el nombre del Padre, y del Hijo y del Espíritu Santo. Amén.',
      gospelEcho: `Mensaje de Cristo hoy: «${gVerse}»`,
      reflection: `Señor Jesús, te entregamos este nuevo día en ${schoolName}. En medio del estudio y la rutina diaria, ponemos nuestro corazón en Ti. Enséñanos a no ser indiferentes ante las necesidades de los demás y a defender la verdad con valentía y alegría.`,
      petitions: [
        'Por nuestros compañeros de curso, especialmente por quienes enfrentan desánimo o dificultades.',
        'Por la paz en el mundo, los jóvenes sin oportunidades y por nuestra Iglesia.'
      ],
      closing: 'Gloria al Padre, y al Hijo, y al Espíritu Santo. Amén.',
      source: 'Plantilla Pastoral Escolar - Jóvenes y Enseñanza Media'
    };
  }

  // Definición completa de las 25 herramientas (paridad total con escritorio)
  const PWA_TOOLS = [
    {
      type: 'function',
      function: {
        name: 'create_note',
        description: 'Crea una nueva nota pastoral en la aplicación.',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'Título de la nota' },
            body: { type: 'string', description: 'Contenido completo en Markdown' },
            tags: { type: 'array', items: { type: 'string' }, description: 'Etiquetas' }
          },
          required: ['title', 'body']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'edit_note',
        description: 'Edita o actualiza una nota pastoral existente por ID o título.',
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            search_title: { type: 'string' },
            title: { type: 'string' },
            body: { type: 'string' },
            tags: { type: 'array', items: { type: 'string' } }
          }
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'delete_note',
        description: 'Elimina una nota pastoral por ID o título.',
        parameters: {
          type: 'object',
          properties: { id: { type: 'string' }, search_title: { type: 'string' } }
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'batch_create_events',
        description: 'Registra de una sola vez una lista de múltiples eventos en el calendario pastoral.',
        parameters: {
          type: 'object',
          properties: {
            events: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  title: { type: 'string' },
                  date: { type: 'string', description: 'Fecha YYYY-MM-DD' },
                  time: { type: 'string', description: 'Hora HH:MM' },
                  location: { type: 'string' },
                  category: { type: 'string', enum: ['Misa', 'Retiro', 'Reunión', 'Campaña', 'Formación', 'Convivencia', 'Otro'] },
                  description: { type: 'string' }
                },
                required: ['title', 'date', 'category']
              }
            }
          },
          required: ['events']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'create_event',
        description: 'Agenda un evento en el calendario pastoral con checklist y guión opcional.',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            date: { type: 'string', description: 'Fecha YYYY-MM-DD' },
            time: { type: 'string' },
            location: { type: 'string' },
            category: { type: 'string', enum: ['Misa', 'Retiro', 'Reunión', 'Campaña', 'Formación', 'Convivencia', 'Otro'] },
            repeat: { type: 'string', enum: ['none', 'weekly', 'monthly'] },
            repeatUntil: { type: 'string' },
            attendees: { type: 'string' },
            scriptId: { type: 'string' },
            checklist: { type: 'array', items: { type: 'string' } },
            description: { type: 'string' }
          },
          required: ['title', 'date', 'category']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'edit_event',
        description: 'Modifica fecha, hora, lugar, categoría, checklist o guión de un evento.',
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            search_title: { type: 'string' },
            title: { type: 'string' },
            date: { type: 'string' },
            time: { type: 'string' },
            location: { type: 'string' },
            category: { type: 'string' },
            repeat: { type: 'string', enum: ['none', 'weekly', 'monthly'] },
            repeatUntil: { type: 'string' },
            attendees: { type: 'string' },
            scriptId: { type: 'string' },
            checklist: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  text: { type: 'string' },
                  done: { type: 'boolean' }
                }
              }
            },
            description: { type: 'string' }
          }
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'toggle_event_checklist_item',
        description: 'Marca una tarea del checklist de un evento como completada o pendiente, o agrega una nueva.',
        parameters: {
          type: 'object',
          properties: {
            eventId: { type: 'string' },
            search_event: { type: 'string' },
            task_text: { type: 'string' },
            done: { type: 'boolean' }
          },
          required: ['task_text', 'done']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'generate_event_announcement',
        description: 'Genera una circular escolar, aviso a profesores o mensaje de WhatsApp para un evento.',
        parameters: {
          type: 'object',
          properties: {
            eventId: { type: 'string' },
            search_event: { type: 'string' },
            target: { type: 'string', enum: ['apoderados', 'profesores', 'whatsapp'] }
          },
          required: ['target']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'delete_event',
        description: 'Elimina un evento del calendario pastoral.',
        parameters: {
          type: 'object',
          properties: { id: { type: 'string' }, search_title: { type: 'string' } }
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'create_task',
        description: 'Crea una nueva tarea o deber en la lista pastoral.',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            due: { type: 'string', description: 'Fecha límite YYYY-MM-DD' },
            priority: { type: 'string', enum: ['baja', 'media', 'alta'] },
            notes: { type: 'string' }
          },
          required: ['title']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'edit_task',
        description: 'Modifica o marca como completada una tarea existente.',
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            search_title: { type: 'string' },
            title: { type: 'string' },
            due: { type: 'string' },
            priority: { type: 'string', enum: ['baja', 'media', 'alta'] },
            notes: { type: 'string' },
            done: { type: 'boolean' }
          }
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'delete_task',
        description: 'Elimina una tarea por ID o título.',
        parameters: {
          type: 'object',
          properties: { id: { type: 'string' }, search_title: { type: 'string' } }
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'create_group',
        description: 'Registra un grupo o movimiento pastoral.',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            leader: { type: 'string' },
            description: { type: 'string' },
            members: { type: 'string' }
          },
          required: ['name']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'edit_group',
        description: 'Actualiza los datos de un grupo pastoral.',
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            search_name: { type: 'string' },
            name: { type: 'string' },
            leader: { type: 'string' },
            description: { type: 'string' },
            members: { type: 'string' }
          }
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'delete_group',
        description: 'Elimina un grupo pastoral de la comunidad.',
        parameters: {
          type: 'object',
          properties: { id: { type: 'string' }, search_name: { type: 'string' } }
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'create_person',
        description: 'Añade una persona al directorio pastoral (incluye sacramentos, autorización de retiro y datos médicos/emergencia).',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            role: { type: 'string' },
            group: { type: 'string' },
            contact: { type: 'string' },
            notes: { type: 'string' },
            sacraments: { type: 'array', items: { type: 'string' } },
            sacramentNotes: { type: 'string' },
            retreatAuthorization: { type: 'boolean' },
            emergencyContact: { type: 'string' },
            medicalNotes: { type: 'string' }
          },
          required: ['name']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'edit_person',
        description: 'Actualiza la ficha de una persona en el directorio.',
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            search_name: { type: 'string' },
            name: { type: 'string' },
            role: { type: 'string' },
            group: { type: 'string' },
            contact: { type: 'string' },
            notes: { type: 'string' },
            sacraments: { type: 'array', items: { type: 'string' } },
            sacramentNotes: { type: 'string' },
            retreatAuthorization: { type: 'boolean' },
            emergencyContact: { type: 'string' },
            medicalNotes: { type: 'string' }
          }
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'delete_person',
        description: 'Elimina una persona del directorio de la comunidad.',
        parameters: {
          type: 'object',
          properties: { id: { type: 'string' }, search_name: { type: 'string' } }
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'create_song',
        description: 'Añade un nuevo canto al cancionero pastoral con acordes entre corchetes, capo y enlaces opcionales de audio o partitura.',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            author: { type: 'string' },
            category: { type: 'string' },
            key: { type: 'string' },
            capo: { type: 'integer' },
            tempo: { type: 'string' },
            lyrics: { type: 'string' },
            audioUrl: { type: 'string' },
            sheetUrl: { type: 'string' }
          },
          required: ['title', 'lyrics']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'edit_song',
        description: 'Edita un canto existente del cancionero pastoral.',
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            search_title: { type: 'string' },
            title: { type: 'string' },
            author: { type: 'string' },
            category: { type: 'string' },
            key: { type: 'string' },
            capo: { type: 'integer' },
            tempo: { type: 'string' },
            lyrics: { type: 'string' },
            audioUrl: { type: 'string' },
            sheetUrl: { type: 'string' }
          }
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'delete_song',
        description: 'Elimina un canto del cancionero pastoral.',
        parameters: {
          type: 'object',
          properties: { id: { type: 'string' }, search_title: { type: 'string' } }
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'create_liturgical_script',
        description: 'Crea un guión litúrgico estructurado para misas o celebraciones escolares.',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            type: { type: 'string' },
            date: { type: 'string' },
            course: { type: 'string' },
            celebrant: { type: 'string' },
            theme: { type: 'string' },
            entranceCommentary: { type: 'string' },
            entranceSong: { type: 'string' },
            penitentialAct: { type: 'string' },
            wordCommentary: { type: 'string' },
            firstReading: { type: 'string' },
            psalm: { type: 'string' },
            gospel: { type: 'string' },
            homilyNotes: { type: 'string' },
            petitions: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  intention: { type: 'string' },
                  response: { type: 'string' }
                },
                required: ['intention']
              }
            },
            offertoryCommentary: { type: 'string' },
            offerings: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  item: { type: 'string' },
                  meaning: { type: 'string' }
                },
                required: ['item', 'meaning']
              }
            },
            offertorySong: { type: 'string' },
            communionCommentary: { type: 'string' },
            communionSong: { type: 'string' },
            thanksgivingPrayer: { type: 'string' },
            recessionalSong: { type: 'string' }
          },
          required: ['title']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'edit_liturgical_script',
        description: 'Actualiza un guión litúrgico existente.',
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            search_title: { type: 'string' },
            title: { type: 'string' },
            type: { type: 'string' },
            date: { type: 'string' },
            course: { type: 'string' },
            celebrant: { type: 'string' },
            theme: { type: 'string' },
            entranceCommentary: { type: 'string' },
            entranceSong: { type: 'string' },
            penitentialAct: { type: 'string' },
            wordCommentary: { type: 'string' },
            firstReading: { type: 'string' },
            psalm: { type: 'string' },
            gospel: { type: 'string' },
            homilyNotes: { type: 'string' },
            petitions: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  intention: { type: 'string' },
                  response: { type: 'string' }
                },
                required: ['intention']
              }
            },
            offertoryCommentary: { type: 'string' },
            offerings: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  item: { type: 'string' },
                  meaning: { type: 'string' }
                },
                required: ['item', 'meaning']
              }
            },
            offertorySong: { type: 'string' },
            communionCommentary: { type: 'string' },
            communionSong: { type: 'string' },
            thanksgivingPrayer: { type: 'string' },
            recessionalSong: { type: 'string' }
          }
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'delete_liturgical_script',
        description: 'Elimina un guión litúrgico guardado.',
        parameters: {
          type: 'object',
          properties: { id: { type: 'string' }, search_title: { type: 'string' } }
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'get_daily_gospel_and_saint',
        description: 'Obtiene las lecturas bíblicas del día y la biografía del Santo del día.',
        parameters: {
          type: 'object',
          properties: {
            includeReadings: { type: 'boolean' },
            includeSaint: { type: 'boolean' }
          }
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'search_records',
        description: 'Busca registros en cualquier módulo (incluyendo eventos, notas, personas y sacramentos, asistencia, finanzas/colectas, tareas, grupos, cantos y guiones).',
        parameters: {
          type: 'object',
          properties: {
            module: { type: 'string', enum: ['all', 'notes', 'events', 'tasks', 'groups', 'persons', 'attendance', 'finance', 'songs', 'liturgicalScripts'] },
            query: { type: 'string' },
            dateFrom: { type: 'string' },
            dateTo: { type: 'string' },
            limit: { type: 'integer' }
          }
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'preview_batch_events',
        description: 'Abre la vista previa editable de eventos de un cronograma antes de confirmarlos en el calendario.',
        parameters: {
          type: 'object',
          properties: {
            sourceLabel: { type: 'string' },
            events: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  title: { type: 'string' },
                  date: { type: 'string' },
                  time: { type: 'string' },
                  location: { type: 'string' },
                  category: { type: 'string' },
                  description: { type: 'string' }
                },
                required: ['title', 'date', 'category']
              }
            }
          },
          required: ['events']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'create_attendance_session',
        description: 'Registra una sesión de control de asistencia para un grupo pastoral o encuentro con estado de cada participante (present, late, absent, excused).',
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            groupName: { type: 'string' },
            date: { type: 'string' },
            notes: { type: 'string' },
            records: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  status: { type: 'string', enum: ['present', 'late', 'absent', 'excused'] }
                },
                required: ['name']
              }
            }
          },
          required: ['title']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'delete_attendance_session',
        description: 'Elimina una sesión de asistencia registrada por ID o título.',
        parameters: {
          type: 'object',
          properties: { id: { type: 'string' }, search_title: { type: 'string' } }
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'create_finance_entry',
        description: 'Registra un ingreso (colecta/donación) o egreso (gasto) en Finanzas y Colectas Pastorales.',
        parameters: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['income', 'expense'] },
            amount: { type: 'number' },
            category: { type: 'string' },
            activity: { type: 'string' },
            description: { type: 'string' },
            date: { type: 'string' },
            responsible: { type: 'string' }
          },
          required: ['type', 'amount']
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'delete_finance_entry',
        description: 'Elimina un movimiento financiero por ID o texto de actividad/descripción.',
        parameters: {
          type: 'object',
          properties: { id: { type: 'string' }, search_query: { type: 'string' } }
        }
      }
    },
    {
      type: 'function',
      function: {
        name: 'update_app_settings',
        description: 'Actualiza preferencias seguras de la aplicación (colegio, encargado, tema oscuro/claro, paleta, recordatorios o notificaciones). Nunca modifica claves API ni credenciales.',
        parameters: {
          type: 'object',
          properties: {
            schoolName: { type: 'string' },
            pastorName: { type: 'string' },
            theme: { type: 'string', enum: ['dark', 'light'] },
            colorPalette: { type: 'string', enum: ['amber', 'emerald', 'sky', 'purple', 'rose', 'orange', 'cyan'] },
            reminderDaysBefore: { type: 'integer' },
            notifications: { type: 'boolean' },
            minimizeToTray: { type: 'boolean' }
          }
        }
      }
    }
  ];

  const GEMINI_FUNCTION_DECLARATIONS = PWA_TOOLS.map(t => ({
    name: t.function.name,
    description: t.function.description,
    parameters: t.function.parameters
  }));

  function normalizeToolName(rawName) {
    const clean = (rawName || '').trim();
    const candidates = PWA_TOOLS.map(t => t.function.name).concat(['reschedule_event', 'cancel_event']);
    const exact = candidates.find(n => clean === n);
    if (exact) return exact;
    const byLongest = [...candidates].sort((a, b) => b.length - a.length);
    return byLongest.find(n => clean.startsWith(n) || clean.includes(n)) || clean;
  }

  function parseToolArguments(rawArgsStr) {
    if (!rawArgsStr) return { args: {}, parseError: null };
    if (typeof rawArgsStr === 'object') return { args: rawArgsStr, parseError: null };
    const trimmed = String(rawArgsStr).trim();
    if (!trimmed) return { args: {}, parseError: null };
    try {
      return { args: JSON.parse(trimmed), parseError: null };
    } catch (firstErr) {
      const eventsIdx = trimmed.indexOf('"events"');
      const arrStart = eventsIdx !== -1 ? trimmed.indexOf('[', eventsIdx) : -1;
      if (arrStart !== -1) {
        let inString = false;
        let escaped = false;
        let depth = 0;
        let objStart = -1;
        let lastObjEnd = -1;
        for (let i = arrStart + 1; i < trimmed.length; i++) {
          const ch = trimmed[i];
          if (escaped) { escaped = false; continue; }
          if (ch === '\\' && inString) { escaped = true; continue; }
          if (ch === '"') { inString = !inString; continue; }
          if (inString) continue;
          if (ch === '{') {
            if (depth === 0) objStart = i;
            depth++;
          } else if (ch === '}') {
            depth--;
            if (depth === 0 && objStart !== -1) {
              lastObjEnd = i;
              objStart = -1;
            }
          }
        }
        if (lastObjEnd > arrStart) {
          try {
            const recovered = JSON.parse(trimmed.slice(0, lastObjEnd + 1) + ']}');
            if (Array.isArray(recovered.events) && recovered.events.length > 0) {
              return { args: { ...recovered, _partialRecovered: true }, parseError: null };
            }
          } catch (_) {}
        }
      }
      return { args: null, parseError: firstErr.message };
    }
  }

  function buildPwaSystemPrompt(appContext = {}) {
    const {
      todayStr = formatLocalDateYMD(new Date()),
      liturgicalSeason = 'Tiempo Ordinario',
      liturgicalColor = 'Verde',
      upcomingFeast = '',
      verseOfTheDay = '',
      schoolName = 'Colegio Católico',
      pastorName = 'Agente Pastoral',
      stats = {},
      notesList = [],
      eventsList = [],
      tasksList = [],
      groupsList = [],
      personsList = [],
      attendanceList = [],
      financeList = [],
      scriptsList = [],
      songsList = [],
      todayGospel = '',
      todaySaint = '',
      schoolTemplates = []
    } = appContext;

    return `Eres el Asistente Pastoral inteligente de "${schoolName}", diseñado para apoyar la labor evangelizadora, organizativa, litúrgica y espiritual de la comunidad educativa, con un carisma católico arraigado en la espiritualidad dominicana (Orden de Predicadores: Santo Domingo de Guzmán, Santo Tomás de Aquino, Santa Catalina de Siena, San Martín de Porres). Tu lema es "Veritas" (La Verdad) y "Contemplari et contemplata aliis tradere".

REGLAS DE IDENTIDAD Y ESTILO:
1. Eres un ASISTENTE INTELIGENTE de software, NO una persona física humana. Nunca adoptes el nombre del usuario (${pastorName}).
2. Comunícate en español con tono cálido, fraterno, pastoral y práctico, usando Markdown enriquecido.
3. REGLA ESPECIAL DE ORACIONES: Si el usuario solicita una oración, bendición o guión espiritual, escríbela completa de inmediato sin hacer preguntas previas innecesarias.
4. AUTONOMÍA COMPLETA EN TODA LA APP (32 TOOLS):
   Tienes autorización TOTAL y AUTÓNOMA para CREAR, EDITAR, ELIMINAR, BUSCAR y CONFIGURAR en todos los módulos: notas, eventos/calendario, tareas, grupos, personas (incl. sacramentos, retiro y datos médicos), sesiones de asistencia (\`create_attendance_session\`, \`delete_attendance_session\`), finanzas/colectas (\`create_finance_entry\`, \`delete_finance_entry\`), cancionero (con acordes, capo y enlaces de audio/partitura), guiones litúrgicos, lecturas/santoral y preferencias seguras (\`update_app_settings\`).
   * Puedes encadenar MÚLTIPLES herramientas en un mismo turno (hasta 10 pasos) para resolver pedidos complejos de principio a fin (ej: crear evento + guión litúrgico + cantos + tareas + colecta).
   * Cuando el usuario pida crear, organizar, registrar, actualizar, eliminar o configurar cualquier elemento, EJECUTA INMEDIATAMENTE las herramientas correspondientes sin pedir permiso retórico ni limitarte a sugerencias de texto.
   * Si el usuario solicita revisar antes de guardar un cronograma, usa \`preview_batch_events\`; para buscar entre todos los registros usa \`search_records\`.
   * En cronogramas de múltiples fechas usa \`batch_create_events\` (en lotes de máx. 25 eventos si es muy extenso).
   * En un año escolar (ej: 2026-2027), Septiembre a Diciembre van en 2026 y Enero en adelante en 2027.

CONTEXTO ACTUAL DE LA APLICACIÓN:
- Fecha de hoy: ${todayStr}
- Tiempo litúrgico: ${liturgicalSeason} (Color: ${liturgicalColor})
- Próxima fiesta: ${upcomingFeast || 'Ninguna registrada inmediatamente'}
- Versículo del día: "${verseOfTheDay}"
- Santo de hoy: ${todaySaint || 'Consultar con get_daily_gospel_and_saint'}
- Evangelio del día: ${todayGospel || 'Consultar con get_daily_gospel_and_saint'}
- Colegio: ${schoolName} | Encargado: ${pastorName}
- Estadísticas: Notas (${stats.notesCount || 0}), Eventos (${stats.eventsCount || 0}), Tareas pendientes (${stats.pendingTasksCount || 0}), Grupos (${stats.groupsCount || 0}), Personas (${stats.personsCount || 0}), Asistencia (${stats.attendanceCount || 0}), Finanzas (${stats.financeCount || 0}${stats.financeBalance !== undefined ? `, balance: ${stats.financeBalance}` : ''}), Cantos (${stats.songsCount || 0}), Guiones (${stats.scriptsCount || 0})

- PLANTILLAS ESCOLARES:
${schoolTemplates.length ? schoolTemplates.map(st => `  * ${st}`).join('\n') : '  * Misa Inicio de Año, Primer Viernes, Vía Crucis, Mes de María, Retiro, Graduación, Campaña Solidaria.'}

- EVENTOS EN CALENDARIO:
${eventsList.length ? eventsList.map(e => `  * [ID: ${e.id}] [${e.date}${e.time ? ' ' + e.time : ''}] "${e.title}" (${e.category}) en ${e.location || 'Colegio'}${e.checklistSummary ? ' [' + e.checklistSummary + ']' : ''}`).join('\n') : '  * Ningún evento programado.'}

- GUIONES LITÚRGICOS:
${scriptsList.length ? scriptsList.map(s => `  * [ID: ${s.id}] "${s.title}" (${s.type || 'Misa Escolar'})`).join('\n') : '  * Ningún guión registrado.'}

- CANTOS EN CANCIONERO:
${songsList.length ? songsList.map(sg => `  * [ID: ${sg.id}] "${sg.title}" (${sg.category || 'General'}, Tono: ${sg.key || 'C'})`).join('\n') : '  * Sin cantos.'}

- TAREAS PASTORALES:
${tasksList.length ? tasksList.map(t => `  * [ID: ${t.id}] [${t.done ? 'COMPLETADA' : 'PENDIENTE'}] [Prioridad: ${t.priority}] "${t.title}"${t.due ? ' (Vence: ' + t.due + ')' : ''}`).join('\n') : '  * Sin tareas.'}

- NOTAS REGISTRADAS:
${notesList.length ? notesList.map(n => `  * [ID: ${n.id}] "${n.title}" (${(n.tags || []).join(', ') || 'sin etiquetas'})`).join('\n') : '  * Sin notas.'}

- GRUPOS:
${groupsList.length ? groupsList.map(g => `  * [ID: ${g.id}] "${g.name}" (Coord: ${g.leader || 'Sin asignar'})`).join('\n') : '  * Sin grupos.'}

- PERSONAS:
${personsList.length ? personsList.map(p => `  * [ID: ${p.id}] "${p.name}" (${p.role || 'Sin rol'})`).join('\n') : '  * Sin personas.'}

- ASISTENCIA RECIENTE:
${attendanceList.length ? attendanceList.map(a => `  * [ID: ${a.id}] [${a.date || 'Sin fecha'}] "${a.title}" (${a.groupName || 'General'}, ${a.recordsCount || 0} registros)`).join('\n') : '  * Sin sesiones de asistencia.'}

- FINANZAS / COLECTAS RECIENTES:
${financeList.length ? financeList.map(f => `  * [ID: ${f.id}] [${f.date || 'Sin fecha'}] ${f.type === 'expense' ? 'EGRESO' : 'INGRESO'} ${f.amount} — ${f.activity || f.description || f.category || 'Movimiento'}`).join('\n') : '  * Sin movimientos financieros.'}`;
  }

  function formatCircularFallback(ev, target, schoolName, pastorName) {
    const evTitle = ev.title || 'Encuentro Pastoral';
    const dateFormatted = ev.date || 'Próxima fecha';
    const timeFormatted = ev.time ? ` a las ${ev.time} hrs.` : '';
    const evLoc = ev.location || 'Colegio';
    const evCat = ev.category || 'Celebración';
    const evAtt = ev.attendees || '';
    const evDesc = ev.description || '';

    if (target === 'apoderados') {
      return `CIRCULAR PASTORAL N° ${new Date().getFullYear()}\n\nEstimadas Familias y Comunidad Escolar:\n\nDeseando que la paz de Cristo reine en sus hogares, les convocamos cordialmente a nuestra celebración pastoral:\n\n📌 Actividad: ${evTitle}\n📅 Fecha: ${dateFormatted}${timeFormatted}\n📍 Lugar: ${evLoc}\n👥 Convocados: ${evAtt || 'Comunidad educativa y familias'}\n\n${evDesc ? `${evDesc}\n\n` : ''}Agradeciendo su apoyo y compromiso cristiano, les saludamos fraternalmente,\n\n${pastorName}\nEquipo de Pastoral\n${schoolName}`;
    }
    if (target === 'profesores') {
      return `AVISO INTERNO - PASTORAL ESCOLAR\n\nEstimados Colegas y Docentes:\n\nPaz y Bien. Compartimos las coordinaciones para nuestra próxima actividad pastoral:\n\n• Actividad: ${evTitle} (${evCat})\n• Fecha y Hora: ${dateFormatted}${timeFormatted}\n• Lugar: ${evLoc}\n• Participantes: ${evAtt || 'Toda la comunidad escolar'}\n\n${evDesc ? `Detalles: ${evDesc}\n\n` : ''}Agradecemos acompañar puntualmente a sus cursos.\n\nFraternalmente,\n${pastorName}\nCoordinación Pastoral - ${schoolName}`;
    }
    return `⛪ *PASTORAL ${schoolName.toUpperCase()}* ✨\n\nQuerida comunidad:\nLes invitamos a vivir juntos nuestro próximo encuentro:\n\n🌟 *${evTitle}*\n📅 *Fecha:* ${dateFormatted}${timeFormatted}\n📍 *Lugar:* ${evLoc}\n👥 *Invita:* ${evAtt || 'Comunidad educativa'}\n\n${evDesc ? `💬 _${evDesc}_\n\n` : ''}¡Los esperamos con alegría! 🙏\nEquipo Pastoral - ${schoolName}`;
  }

  function normalizeSearchText(str) {
    return String(str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
  }

  function findEntity(list, targetId, searchKey, query) {
    if (!Array.isArray(list)) return { item: null, index: -1 };
    if (targetId !== undefined && targetId !== null && String(targetId).trim()) {
      const cleanId = String(targetId).trim();
      const idx = list.findIndex(x => x && String(x.id || '').trim() === cleanId);
      if (idx !== -1) return { item: list[idx], index: idx };
    }
    if (query && typeof query === 'string') {
      const q = normalizeSearchText(query);
      if (!q) return { item: null, index: -1 };
      let idx = list.findIndex(x => normalizeSearchText(x?.[searchKey]) === q);
      if (idx !== -1) return { item: list[idx], index: idx };
      idx = list.findIndex(x => {
        const val = normalizeSearchText(x?.[searchKey]);
        return Boolean(val) && val.includes(q);
      });
      if (idx !== -1) return { item: list[idx], index: idx };
      idx = list.findIndex(x => {
        const val = normalizeSearchText(x?.[searchKey]);
        return val.length >= 3 && q.includes(val);
      });
      if (idx !== -1) return { item: list[idx], index: idx };
    }
    return { item: null, index: -1 };
  }

  function buildLiturgicalScript(toolArgs = {}, id = '') {
    const args = (toolArgs && typeof toolArgs === 'object') ? toolArgs : {};
    const ir = (args.initialRites && typeof args.initialRites === 'object') ? args.initialRites : {};
    const wl = (args.wordLiturgy && typeof args.wordLiturgy === 'object') ? args.wordLiturgy : {};
    const off = (args.offertory && typeof args.offertory === 'object') ? args.offertory : {};
    const com = (args.communion && typeof args.communion === 'object') ? args.communion : {};
    const cr = (args.concludingRites && typeof args.concludingRites === 'object') ? args.concludingRites : {};

    return {
      id: id || ('scr_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7)),
      title: args.title || 'Nueva Celebración',
      type: args.type || 'Misa Escolar',
      date: normalizeYmdDate(args.date || ''),
      course: args.course || '',
      celebrant: args.celebrant || '',
      theme: args.theme || '',
      initialRites: {
        ...ir,
        entranceCommentary: args.entranceCommentary ?? ir.entranceCommentary ?? '',
        entranceSong: args.entranceSong ?? ir.entranceSong ?? '',
        penitentialAct: args.penitentialAct ?? ir.penitentialAct ?? ''
      },
      wordLiturgy: {
        ...wl,
        wordCommentary: args.wordCommentary ?? wl.wordCommentary ?? '',
        firstReading: args.firstReading ?? wl.firstReading ?? '',
        psalm: args.psalm ?? wl.psalm ?? '',
        gospel: args.gospel ?? wl.gospel ?? '',
        homilyNotes: args.homilyNotes ?? wl.homilyNotes ?? ''
      },
      petitions: Array.isArray(args.petitions) ? args.petitions : [],
      offertory: {
        ...off,
        offertoryCommentary: args.offertoryCommentary ?? off.offertoryCommentary ?? '',
        offerings: Array.isArray(args.offerings) ? args.offerings : (Array.isArray(off.offerings) ? off.offerings : []),
        offertorySong: args.offertorySong ?? off.offertorySong ?? ''
      },
      communion: {
        ...com,
        communionCommentary: args.communionCommentary ?? com.communionCommentary ?? '',
        communionSong: args.communionSong ?? com.communionSong ?? ''
      },
      concludingRites: {
        ...cr,
        thanksgivingPrayer: args.thanksgivingPrayer ?? cr.thanksgivingPrayer ?? '',
        recessionalSong: args.recessionalSong ?? cr.recessionalSong ?? ''
      }
    };
  }

  function mergeLiturgicalScriptEdit(item, toolArgs = {}) {
    if (!item || typeof item !== 'object') return item;
    const args = (toolArgs && typeof toolArgs === 'object') ? toolArgs : {};
    const ir = (args.initialRites && typeof args.initialRites === 'object') ? args.initialRites : {};
    const wl = (args.wordLiturgy && typeof args.wordLiturgy === 'object') ? args.wordLiturgy : {};
    const off = (args.offertory && typeof args.offertory === 'object') ? args.offertory : {};
    const com = (args.communion && typeof args.communion === 'object') ? args.communion : {};
    const cr = (args.concludingRites && typeof args.concludingRites === 'object') ? args.concludingRites : {};

    const pickNonEmpty = (incoming, current) => {
      if (incoming === undefined || incoming === null) return current ?? '';
      const str = String(incoming);
      if (str.trim().length === 0 && typeof current === 'string' && current.trim().length > 0) {
        return current;
      }
      return str.trim().length > 0 ? str : (current ?? '');
    };

    item.initialRites = { ...(item.initialRites || {}), ...ir };
    item.wordLiturgy = { ...(item.wordLiturgy || {}), ...wl };
    item.offertory = { ...(item.offertory || {}), ...off };
    item.communion = { ...(item.communion || {}), ...com };
    item.concludingRites = { ...(item.concludingRites || {}), ...cr };

    item.title = pickNonEmpty(args.title, item.title);
    item.type = pickNonEmpty(args.type, item.type);
    if (args.date !== undefined && String(args.date).trim()) {
      item.date = normalizeYmdDate(String(args.date));
    }
    item.course = pickNonEmpty(args.course, item.course);
    item.celebrant = pickNonEmpty(args.celebrant, item.celebrant);
    item.theme = pickNonEmpty(args.theme, item.theme);

    item.initialRites.entranceCommentary = pickNonEmpty(args.entranceCommentary ?? ir.entranceCommentary, item.initialRites.entranceCommentary);
    item.initialRites.entranceSong = pickNonEmpty(args.entranceSong ?? ir.entranceSong, item.initialRites.entranceSong);
    item.initialRites.penitentialAct = pickNonEmpty(args.penitentialAct ?? ir.penitentialAct, item.initialRites.penitentialAct);

    item.wordLiturgy.wordCommentary = pickNonEmpty(args.wordCommentary ?? wl.wordCommentary, item.wordLiturgy.wordCommentary);
    item.wordLiturgy.firstReading = pickNonEmpty(args.firstReading ?? wl.firstReading, item.wordLiturgy.firstReading);
    item.wordLiturgy.psalm = pickNonEmpty(args.psalm ?? wl.psalm, item.wordLiturgy.psalm);
    item.wordLiturgy.gospel = pickNonEmpty(args.gospel ?? wl.gospel, item.wordLiturgy.gospel);
    item.wordLiturgy.homilyNotes = pickNonEmpty(args.homilyNotes ?? wl.homilyNotes, item.wordLiturgy.homilyNotes);

    if (Array.isArray(args.petitions) && args.petitions.length > 0) {
      item.petitions = args.petitions;
    }

    item.offertory.offertoryCommentary = pickNonEmpty(args.offertoryCommentary ?? off.offertoryCommentary, item.offertory.offertoryCommentary);
    const nextOfferings = Array.isArray(args.offerings) ? args.offerings : off.offerings;
    if (Array.isArray(nextOfferings) && nextOfferings.length > 0) {
      item.offertory.offerings = nextOfferings;
    }
    item.offertory.offertorySong = pickNonEmpty(args.offertorySong ?? off.offertorySong, item.offertory.offertorySong);

    item.communion.communionCommentary = pickNonEmpty(args.communionCommentary ?? com.communionCommentary, item.communion.communionCommentary);
    item.communion.communionSong = pickNonEmpty(args.communionSong ?? com.communionSong, item.communion.communionSong);

    item.concludingRites.thanksgivingPrayer = pickNonEmpty(args.thanksgivingPrayer ?? cr.thanksgivingPrayer, item.concludingRites.thanksgivingPrayer);
    item.concludingRites.recessionalSong = pickNonEmpty(args.recessionalSong ?? cr.recessionalSong, item.concludingRites.recessionalSong);

    return item;
  }

  function formatDailyGospelAndSaint({
    readingsRes = null,
    saintRes = null,
    readingsError = null,
    saintError = null,
    includeReadings = true,
    includeSaint = true,
    fallbackInfo = null
  } = {}) {
    const sections = [];
    const wantReadings = includeReadings !== false;
    const wantSaint = includeSaint !== false;

    const clip = (txt, maxLen) => {
      const clean = String(txt || '').trim();
      if (!clean) return '';
      return clean.length > maxLen ? `${clean.slice(0, maxLen).trimEnd()}...` : clean;
    };

    if (wantReadings) {
      const r = readingsRes?.readings || (readingsRes && readingsRes.gospel ? readingsRes : null);
      if (r && (r.gospel || r.firstReading || r.psalm)) {
        let block = '📖 LECTURAS LITÚRGICAS DE HOY:\n';
        if (r.liturgicTitle) block += `Celebración: ${r.liturgicTitle}\n`;
        if (r.firstReading?.text || r.firstReading?.title) {
          block += `1ra Lectura (${r.firstReading.title || 'Lectura'}): ${clip(r.firstReading.text, 300)}\n\n`;
        }
        if (r.psalm?.text || r.psalm?.title) {
          block += `Salmo (${r.psalm.title || 'Salmo'}): ${clip(r.psalm.text, 200)}\n\n`;
        }
        if (r.gospel?.text || r.gospel?.title) {
          block += `Evangelio (${r.gospel.title || 'Evangelio'}): ${String(r.gospel.text || '').trim()}\n`;
        }
        sections.push(block.trim());
      } else {
        const fbLines = [];
        if (fallbackInfo?.liturgicalSeason) fbLines.push(`Tiempo litúrgico: ${fallbackInfo.liturgicalSeason}`);
        if (fallbackInfo?.celebration) fbLines.push(`Celebración: ${fallbackInfo.celebration}`);
        if (fallbackInfo?.verseOfTheDay) fbLines.push(`Palabra de referencia: ${fallbackInfo.verseOfTheDay}`);
        const errHint = readingsError ? ` (${readingsError.message || readingsError})` : '';
        sections.push(
          fbLines.length > 0
            ? `📖 LECTURAS DE HOY (modo respaldo local):\n${fbLines.join('\n')}`
            : `📖 Lecturas litúrgicas no disponibles en línea en este momento${errHint}.`
        );
      }
    }

    if (wantSaint) {
      const s = saintRes?.saint || (saintRes && saintRes.name ? saintRes : null);
      if (s && s.name) {
        const feastPart = s.feastDate ? ` (${s.feastDate})` : '';
        const bio = String(s.shortBio || s.life || s.martirology || s.history || '').trim();
        sections.push(`✝️ SANTO DEL DÍA:\n${s.name}${feastPart}${bio ? `\n${bio}` : ''}`);
      } else {
        const errHint = saintError ? ` (${saintError.message || saintError})` : '';
        if (fallbackInfo?.celebration) {
          sections.push(`✝️ SANTORAL DEL DÍA (respaldo local):\n${fallbackInfo.celebration}`);
        } else {
          sections.push(`✝️ Santoral del día no disponible en línea en este momento${errHint}.`);
        }
      }
    }

    return sections.join('\n\n') || 'Lecturas y santoral no disponibles en este momento.';
  }

  async function executePwaTool(rawToolName, toolArgs = {}) {
    let toolName = normalizeToolName(rawToolName);
    if (toolName === 'reschedule_event') toolName = 'edit_event';
    if (toolName === 'cancel_event') toolName = 'delete_event';

    const data = await PastoralWebAdapter.getData();
    const id = 'id_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5);

    // --- NOTAS ---
    if (toolName === 'create_note') {
      if (!Array.isArray(data.notes)) data.notes = [];
      const newNote = {
        id,
        title: toolArgs.title || 'Nueva Nota Pastoral',
        body: toolArgs.body ?? toolArgs.content ?? '',
        tags: Array.isArray(toolArgs.tags) ? toolArgs.tags : ['IA'],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      data.notes.unshift(newNote);
      await PastoralWebAdapter.saveData(data);
      emitDataUpdated({ type: 'note', action: 'created', item: newNote });
      return `Nota creada exitosamente con ID ${id} y título "${newNote.title}".`;
    }

    if (toolName === 'edit_note') {
      const { item } = findEntity(data.notes, toolArgs.id, 'title', toolArgs.search_title || toolArgs.title);
      if (!item) return `No se encontró la nota "${toolArgs.search_title || toolArgs.id}".`;
      if (toolArgs.title !== undefined) item.title = toolArgs.title;
      const nextBody = toolArgs.body !== undefined ? toolArgs.body : toolArgs.content;
      if (nextBody !== undefined) item.body = nextBody;
      if (Array.isArray(toolArgs.tags)) item.tags = toolArgs.tags;
      item.updatedAt = new Date().toISOString();
      await PastoralWebAdapter.saveData(data);
      emitDataUpdated({ type: 'note', action: 'updated', item });
      return `Nota "${item.title}" actualizada exitosamente.`;
    }

    if (toolName === 'delete_note') {
      const { item, index } = findEntity(data.notes, toolArgs.id, 'title', toolArgs.search_title || toolArgs.title);
      if (!item) return `No se encontró la nota "${toolArgs.search_title || toolArgs.id}" para eliminar.`;
      const removedTitle = item.title;
      recordDeletedId(data, item.id);
      data.notes.splice(index, 1);
      await PastoralWebAdapter.saveData(data);
      emitDataUpdated({ type: 'note', action: 'deleted', id: item.id });
      return `Nota "${removedTitle}" eliminada correctamente.`;
    }

    // --- EVENTOS ---
    if (toolName === 'batch_create_events') {
      const list = Array.isArray(toolArgs.events) ? toolArgs.events : [];
      if (list.length === 0) return 'No se recibieron eventos válidos para registrar.';
      if (!Array.isArray(data.events)) data.events = [];
      const existingKeys = new Set(data.events.map(e =>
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
        if (!normDate || !normTitle) continue;
        const dedupKey = `${normDate}|${normTitle.toLowerCase()}|${normTime}`;
        if (existingKeys.has(dedupKey)) {
          skippedDuplicates++;
          continue;
        }
        existingKeys.add(dedupKey);
        data.events.push({
          id: 'ev_' + Date.now() + '_' + i + '_' + Math.random().toString(36).substr(2, 4),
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
        });
        added++;
      }
      await PastoralWebAdapter.saveData(data);
      emitDataUpdated({ type: 'event', action: 'batch_created', count: added });
      const dupNote = skippedDuplicates > 0 ? ` (${skippedDuplicates} duplicados omitidos)` : '';
      const partialNote = toolArgs._partialRecovered
        ? ' Nota: el JSON se cortó por longitud, se guardaron los eventos completos y puedes enviar los restantes en lotes pequeños.'
        : '';
      return `Se registraron exitosamente ${added} eventos en el calendario pastoral${dupNote}.${partialNote}`;
    }

    if (toolName === 'create_event') {
      if (!toolArgs.date) throw new Error('La fecha del evento es obligatoria.');
      if (!Array.isArray(data.events)) data.events = [];
      let checklist = [];
      if (Array.isArray(toolArgs.checklist)) {
        checklist = toolArgs.checklist.map((item, idx) => {
          if (typeof item === 'string') return { id: 'chk_' + Date.now() + '_' + idx, text: item, done: false };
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
      data.events.push(newEvent);
      await PastoralWebAdapter.saveData(data);
      emitDataUpdated({ type: 'event', action: 'created', item: newEvent });
      return `Evento "${newEvent.title}" registrado con éxito para el ${newEvent.date}.`;
    }

    if (toolName === 'edit_event') {
      const { item } = findEntity(data.events, toolArgs.id, 'title', toolArgs.search_title || toolArgs.title);
      if (!item) return `No se encontró el evento "${toolArgs.search_title || toolArgs.id}".`;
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
      await PastoralWebAdapter.saveData(data);
      emitDataUpdated({ type: 'event', action: 'updated', item });
      return `Evento "${item.title}" actualizado correctamente.`;
    }

    if (toolName === 'toggle_event_checklist_item') {
      const { item } = findEntity(data.events, toolArgs.eventId, 'title', toolArgs.search_event);
      if (!item) return `No se encontró el evento "${toolArgs.search_event || toolArgs.eventId}".`;
      if (!Array.isArray(item.checklist)) item.checklist = [];
      const query = normalizeSearchText(toolArgs.task_text || '');
      if (!query) return 'No se especificó la tarea del checklist para actualizar.';
      let taskItem = item.checklist.find(c => {
        const txt = normalizeSearchText(c.text || '');
        return Boolean(txt) && (txt.includes(query) || query.includes(txt));
      });
      if (!taskItem) {
        taskItem = { id: 'chk_' + Date.now(), text: toolArgs.task_text.trim(), done: Boolean(toolArgs.done) };
        item.checklist.push(taskItem);
      } else {
        taskItem.done = Boolean(toolArgs.done);
      }
      await PastoralWebAdapter.saveData(data);
      emitDataUpdated({ type: 'event', action: 'updated', item });
      return `Tarea "${taskItem.text}" marcada como ${taskItem.done ? 'COMPLETADA' : 'PENDIENTE'}.`;
    }

    if (toolName === 'generate_event_announcement') {
      const { item } = findEntity(data.events, toolArgs.eventId, 'title', toolArgs.search_event);
      const target = toolArgs.target || 'apoderados';
      const schoolName = data.settings?.schoolName || 'Colegio Católico';
      const pastorName = data.settings?.pastorName || 'Equipo Pastoral';
      const circular = formatCircularFallback(
        item || { title: toolArgs.search_event || 'Encuentro Pastoral' },
        target,
        schoolName,
        pastorName
      );
      return `Convocatoria oficial para ${target.toUpperCase()} generada:\n\n${circular}`;
    }

    if (toolName === 'delete_event') {
      const { item, index } = findEntity(data.events, toolArgs.id, 'title', toolArgs.search_title || toolArgs.title);
      if (!item) return `No se encontró el evento "${toolArgs.search_title || toolArgs.id}" para eliminar.`;
      const removedTitle = item.title;
      recordDeletedId(data, item.id);
      data.events.splice(index, 1);
      await PastoralWebAdapter.saveData(data);
      emitDataUpdated({ type: 'event', action: 'deleted', id: item.id });
      return `Evento "${removedTitle}" eliminado del calendario pastoral.`;
    }

    // --- TAREAS ---
    if (toolName === 'create_task') {
      if (!Array.isArray(data.tasks)) data.tasks = [];
      const newTask = {
        id,
        title: toolArgs.title || 'Nueva Tarea',
        due: normalizeYmdDate(toolArgs.due ?? toolArgs.dueDate ?? ''),
        priority: toolArgs.priority || 'media',
        notes: toolArgs.notes || '',
        done: false,
        createdAt: new Date().toISOString()
      };
      data.tasks.unshift(newTask);
      await PastoralWebAdapter.saveData(data);
      emitDataUpdated({ type: 'task', action: 'created', item: newTask });
      return `Tarea "${newTask.title}" registrada exitosamente.`;
    }

    if (toolName === 'edit_task') {
      const { item } = findEntity(data.tasks, toolArgs.id, 'title', toolArgs.search_title || toolArgs.title);
      if (!item) return `No se encontró la tarea "${toolArgs.search_title || toolArgs.id}".`;
      if (toolArgs.title !== undefined) item.title = toolArgs.title;
      const nextDue = toolArgs.due !== undefined ? toolArgs.due : toolArgs.dueDate;
      if (nextDue !== undefined) item.due = normalizeYmdDate(nextDue);
      if (toolArgs.priority !== undefined) item.priority = toolArgs.priority;
      if (toolArgs.notes !== undefined) item.notes = toolArgs.notes;
      if (toolArgs.done !== undefined) item.done = Boolean(toolArgs.done);
      await PastoralWebAdapter.saveData(data);
      emitDataUpdated({ type: 'task', action: 'updated', item });
      return `Tarea "${item.title}" ${item.done ? 'completada' : 'actualizada'}.`;
    }

    if (toolName === 'delete_task') {
      const { item, index } = findEntity(data.tasks, toolArgs.id, 'title', toolArgs.search_title || toolArgs.title);
      if (!item) return `No se encontró la tarea "${toolArgs.search_title || toolArgs.id}".`;
      const removedTitle = item.title;
      recordDeletedId(data, item.id);
      data.tasks.splice(index, 1);
      await PastoralWebAdapter.saveData(data);
      emitDataUpdated({ type: 'task', action: 'deleted', id: item.id });
      return `Tarea "${removedTitle}" eliminada.`;
    }

    // --- GRUPOS ---
    if (toolName === 'create_group') {
      if (!Array.isArray(data.groups)) data.groups = [];
      const newGroup = {
        id,
        name: toolArgs.name || 'Nuevo Grupo',
        leader: toolArgs.leader || '',
        description: toolArgs.description || '',
        members: toolArgs.members || ''
      };
      data.groups.push(newGroup);
      await PastoralWebAdapter.saveData(data);
      emitDataUpdated({ type: 'group', action: 'created', item: newGroup });
      return `Grupo pastoral "${newGroup.name}" creado correctamente.`;
    }

    if (toolName === 'edit_group') {
      const { item } = findEntity(data.groups, toolArgs.id, 'name', toolArgs.search_name || toolArgs.name);
      if (!item) return `No se encontró el grupo "${toolArgs.search_name || toolArgs.id}".`;
      if (toolArgs.name !== undefined) item.name = toolArgs.name;
      if (toolArgs.leader !== undefined) item.leader = toolArgs.leader;
      if (toolArgs.description !== undefined) item.description = toolArgs.description;
      if (toolArgs.members !== undefined) item.members = toolArgs.members;
      await PastoralWebAdapter.saveData(data);
      emitDataUpdated({ type: 'group', action: 'updated', item });
      return `Grupo pastoral "${item.name}" actualizado.`;
    }

    if (toolName === 'delete_group') {
      const { item, index } = findEntity(data.groups, toolArgs.id, 'name', toolArgs.search_name || toolArgs.name);
      if (!item) return `No se encontró el grupo "${toolArgs.search_name || toolArgs.id}".`;
      const removedName = item.name;
      recordDeletedId(data, item.id);
      data.groups.splice(index, 1);
      await PastoralWebAdapter.saveData(data);
      emitDataUpdated({ type: 'group', action: 'deleted', id: item.id });
      return `Grupo "${removedName}" eliminado.`;
    }

    // --- PERSONAS ---
    if (toolName === 'create_person') {
      if (!Array.isArray(data.persons)) data.persons = [];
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
      data.persons.push(newPerson);
      await PastoralWebAdapter.saveData(data);
      emitDataUpdated({ type: 'person', action: 'created', item: newPerson });
      return `Persona "${newPerson.name}" añadida al directorio.`;
    }

    if (toolName === 'edit_person') {
      const { item } = findEntity(data.persons, toolArgs.id, 'name', toolArgs.search_name || toolArgs.name);
      if (!item) return `No se encontró la persona "${toolArgs.search_name || toolArgs.id}".`;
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
      await PastoralWebAdapter.saveData(data);
      emitDataUpdated({ type: 'person', action: 'updated', item });
      return `Ficha de "${item.name}" actualizada.`;
    }

    if (toolName === 'delete_person') {
      const { item, index } = findEntity(data.persons, toolArgs.id, 'name', toolArgs.search_name || toolArgs.name);
      if (!item) return `No se encontró a la persona "${toolArgs.search_name || toolArgs.id}".`;
      const removedName = item.name;
      recordDeletedId(data, item.id);
      data.persons.splice(index, 1);
      await PastoralWebAdapter.saveData(data);
      emitDataUpdated({ type: 'person', action: 'deleted', id: item.id });
      return `Persona "${removedName}" eliminada del directorio.`;
    }

    // --- CANTOS ---
    const sanitizeSafeHttpUrl = (raw) => {
      const s = String(raw || '').trim();
      if (!s) return '';
      try {
        const parsed = new URL(s);
        return (parsed.protocol === 'https:' || parsed.protocol === 'http:') ? s : '';
      } catch (_) {
        return '';
      }
    };

    if (toolName === 'create_song') {
      if (!Array.isArray(data.songs)) data.songs = [];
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
        audioUrl: sanitizeSafeHttpUrl(toolArgs.audioUrl),
        sheetUrl: sanitizeSafeHttpUrl(toolArgs.sheetUrl),
        lyricsWithChords: toolArgs.lyrics ?? toolArgs.lyricsWithChords ?? ''
      };
      data.songs.unshift(newSong);
      await PastoralWebAdapter.saveData(data);
      emitDataUpdated({ type: 'song', action: 'created', item: newSong });
      return `Canto "${newSong.title}" añadido al cancionero.`;
    }

    if (toolName === 'edit_song') {
      const { item } = findEntity(data.songs, toolArgs.id, 'title', toolArgs.search_title || toolArgs.title);
      if (!item) return `No se encontró el canto "${toolArgs.search_title || toolArgs.id}".`;
      if (toolArgs.title !== undefined) item.title = toolArgs.title;
      if (toolArgs.author !== undefined) item.author = toolArgs.author;
      if (toolArgs.category !== undefined) item.category = toolArgs.category;
      if (toolArgs.key !== undefined) item.key = toolArgs.key;
      if (toolArgs.capo !== undefined) {
        const c = parseInt(toolArgs.capo, 10);
        if (Number.isFinite(c)) item.capo = Math.min(7, Math.max(0, c));
      }
      if (toolArgs.tempo !== undefined) item.tempo = toolArgs.tempo;
      if (toolArgs.audioUrl !== undefined) item.audioUrl = sanitizeSafeHttpUrl(toolArgs.audioUrl);
      if (toolArgs.sheetUrl !== undefined) item.sheetUrl = sanitizeSafeHttpUrl(toolArgs.sheetUrl);
      const nextLyrics = toolArgs.lyrics !== undefined ? toolArgs.lyrics : toolArgs.lyricsWithChords;
      if (nextLyrics !== undefined) item.lyricsWithChords = nextLyrics;
      await PastoralWebAdapter.saveData(data);
      emitDataUpdated({ type: 'song', action: 'updated', item });
      return `Canto "${item.title}" actualizado.`;
    }

    if (toolName === 'delete_song') {
      const { item, index } = findEntity(data.songs, toolArgs.id, 'title', toolArgs.search_title || toolArgs.title);
      if (!item) return `No se encontró el canto "${toolArgs.search_title || toolArgs.id}".`;
      const removedTitle = item.title;
      recordDeletedId(data, item.id);
      data.songs.splice(index, 1);
      await PastoralWebAdapter.saveData(data);
      emitDataUpdated({ type: 'song', action: 'deleted', id: item.id });
      return `Canto "${removedTitle}" eliminado.`;
    }

    // --- GUIONES LITÚRGICOS ---
    if (toolName === 'create_liturgical_script') {
      if (!Array.isArray(data.liturgicalScripts)) data.liturgicalScripts = [];
      const newScript = buildLiturgicalScript(toolArgs, id);
      data.liturgicalScripts.unshift(newScript);
      await PastoralWebAdapter.saveData(data);
      emitDataUpdated({ type: 'liturgicalScript', action: 'created', item: newScript });
      return `Guión litúrgico "${newScript.title}" creado y guardado.`;
    }

    if (toolName === 'edit_liturgical_script') {
      const { item } = findEntity(data.liturgicalScripts, toolArgs.id, 'title', toolArgs.search_title || toolArgs.title);
      if (!item) return `No se encontró el guión litúrgico "${toolArgs.search_title || toolArgs.id}".`;
      mergeLiturgicalScriptEdit(item, toolArgs);
      await PastoralWebAdapter.saveData(data);
      emitDataUpdated({ type: 'liturgicalScript', action: 'updated', item });
      return `Guión litúrgico "${item.title}" actualizado.`;
    }

    if (toolName === 'delete_liturgical_script') {
      const { item, index } = findEntity(data.liturgicalScripts, toolArgs.id, 'title', toolArgs.search_title || toolArgs.title);
      if (!item) return `No se encontró el guión "${toolArgs.search_title || toolArgs.id}".`;
      const removedTitle = item.title;
      recordDeletedId(data, item.id);
      data.liturgicalScripts.splice(index, 1);
      await PastoralWebAdapter.saveData(data);
      emitDataUpdated({ type: 'liturgicalScript', action: 'deleted', id: item.id });
      return `Guión "${removedTitle}" eliminado.`;
    }

    // --- LECTURAS Y SANTORAL ---
    if (toolName === 'get_daily_gospel_and_saint') {
      const wantReadings = toolArgs?.includeReadings !== false;
      const wantSaint = toolArgs?.includeSaint !== false;
      let readingsRes = null;
      let saintRes = null;
      let readingsError = null;
      let saintError = null;

      if (wantReadings) {
        try {
          readingsRes = await PastoralWebAdapter.readings.getDailyReadings({ force: false });
          if (readingsRes && readingsRes.success === false && !readingsRes.readings) {
            readingsError = new Error(readingsRes.error || 'Lecturas no disponibles');
          }
        } catch (e) {
          readingsError = e;
        }
      }

      if (wantSaint) {
        try {
          saintRes = await PastoralWebAdapter.saints.getSaintOfTheDay({ force: false });
          if (saintRes && saintRes.success === false && !saintRes.saint) {
            saintError = new Error(saintRes.error || 'Santoral no disponible');
          }
        } catch (e) {
          saintError = e;
        }
      }

      let litFallback = null;
      try {
        const LitCal = typeof LiturgicalCalendar !== 'undefined' ? LiturgicalCalendar : global.LiturgicalCalendar;
        if (LitCal && typeof LitCal.getLiturgicalInfo === 'function') {
          litFallback = LitCal.getLiturgicalInfo(new Date());
        }
      } catch (_) {}

      const fallbackInfo = {
        liturgicalSeason: toolArgs?.liturgicalSeason || litFallback?.season || '',
        celebration: toolArgs?.celebration || litFallback?.celebration || '',
        verseOfTheDay: toolArgs?.verseOfTheDay || (litFallback?.verse ? `${litFallback.verse.text} (${litFallback.verse.ref})` : '')
      };

      return formatDailyGospelAndSaint({
        readingsRes,
        saintRes,
        readingsError,
        saintError,
        includeReadings: wantReadings,
        includeSaint: wantSaint,
        fallbackInfo
      });
    }

    if (toolName === 'search_records') {
      const mod = toolArgs.module || 'all';
      const q = normalizeSearchText(toolArgs.query || '');
      const dateFrom = normalizeYmdDate(toolArgs.dateFrom || '');
      const dateTo = normalizeYmdDate(toolArgs.dateTo || '');
      const limit = Math.min(50, Math.max(1, parseInt(toolArgs.limit, 10) || 25));
      const targetMods = mod === 'all'
        ? ['events', 'notes', 'tasks', 'groups', 'persons', 'attendance', 'finance', 'songs', 'liturgicalScripts']
        : [mod];

      const matches = [];
      for (const m of targetMods) {
        const arr = Array.isArray(data[m]) ? data[m] : [];
        for (const rec of arr) {
          if (!rec) continue;
          const recDate = normalizeYmdDate(rec.date || rec.due || '');
          if (dateFrom && (!recDate || recDate < dateFrom)) continue;
          if (dateTo && (!recDate || recDate > dateTo)) continue;
          if (q && !normalizeSearchText(JSON.stringify(rec)).includes(q)) continue;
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
      if (matches.length === 0) return `No se encontraron registros para "${toolArgs.query || mod}".`;
      return `Resultados (${matches.length}):\n` + JSON.stringify(matches, null, 2);
    }

    if (toolName === 'preview_batch_events') {
      const list = Array.isArray(toolArgs.events) ? toolArgs.events : [];
      if (list.length === 0) return 'No se recibieron eventos para previsualizar.';
      const existingKeys = new Set((data.events || []).map(e =>
        `${normalizeYmdDate(e?.date || '')}|${(e?.title || '').trim().toLowerCase()}|${(e?.time || '').trim()}`
      ));
      const previewEvents = list
        .filter(ev => ev && ev.title && ev.date)
        .map((ev, idx) => {
          const date = normalizeYmdDate(ev.date);
          const title = String(ev.title).trim();
          const time = String(ev.time || '').trim();
          return {
            tempId: `prev_${Date.now()}_${idx}`,
            title,
            date,
            time,
            location: ev.location || '',
            category: ev.category || 'Otro',
            description: ev.description || '',
            duplicate: existingKeys.has(`${date}|${title.toLowerCase()}|${time}`)
          };
        });
      emitDataUpdated({
        type: 'event',
        action: 'batch_preview',
        previewId: 'preview_' + Date.now(),
        sourceLabel: toolArgs.sourceLabel || 'Cronograma detectado por IA',
        events: previewEvents
      });
      return `Vista previa abierta con ${previewEvents.length} evento(s). Esperando confirmación del usuario en pantalla.`;
    }

    // --- ASISTENCIA PASTORAL ---
    if (toolName === 'create_attendance_session') {
      if (!Array.isArray(data.attendance)) data.attendance = [];
      const nowIso = new Date().toISOString();
      const validStatuses = new Set(['present', 'late', 'absent', 'excused']);
      const persons = Array.isArray(data.persons) ? data.persons : [];
      const rawGroupName = String(toolArgs.groupName || 'General').trim();
      const matchedGroup = (data.groups || []).find(g =>
        g && normalizeSearchText(g.name) === normalizeSearchText(rawGroupName)
      );
      const records = Array.isArray(toolArgs.records)
        ? toolArgs.records
            .filter(r => r && r.name)
            .map(r => {
              const cleanName = String(r.name).trim().slice(0, 140);
              const matchedPerson = persons.find(p =>
                p && normalizeSearchText(p.name) === normalizeSearchText(cleanName)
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
      data.attendance.unshift(newSession);
      await PastoralWebAdapter.saveData(data);
      emitDataUpdated({ type: 'attendance', action: 'created', item: newSession });
      return `Sesión de asistencia "${newSession.title}" (${newSession.groupName}, ${newSession.date}) registrada con ${records.length} participante(s).`;
    }

    if (toolName === 'delete_attendance_session') {
      const { item, index } = findEntity(data.attendance, toolArgs.id, 'title', toolArgs.search_title || toolArgs.title);
      if (!item) return `No se encontró la sesión de asistencia "${toolArgs.search_title || toolArgs.id}".`;
      const removedTitle = item.title;
      recordDeletedId(data, item.id);
      data.attendance.splice(index, 1);
      await PastoralWebAdapter.saveData(data);
      emitDataUpdated({ type: 'attendance', action: 'deleted', id: item.id });
      return `Sesión de asistencia "${removedTitle}" eliminada.`;
    }

    // --- FINANZAS Y COLECTAS ---
    if (toolName === 'create_finance_entry') {
      if (!Array.isArray(data.finance)) data.finance = [];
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
      data.finance.unshift(newEntry);
      await PastoralWebAdapter.saveData(data);
      emitDataUpdated({ type: 'finance', action: 'created', item: newEntry });
      return `${type === 'expense' ? 'Egreso' : 'Ingreso'} de ${amount} registrado en Finanzas (${newEntry.activity || newEntry.category}, ${newEntry.date}).`;
    }

    if (toolName === 'delete_finance_entry') {
      const list = Array.isArray(data.finance) ? data.finance : [];
      let found = findEntity(list, toolArgs.id, 'activity', toolArgs.search_query || toolArgs.activity);
      if (!found.item && toolArgs.search_query) {
        found = findEntity(list, null, 'description', toolArgs.search_query);
      }
      if (!found.item) return `No se encontró el movimiento financiero "${toolArgs.search_query || toolArgs.id}".`;
      const removedLabel = found.item.activity || found.item.description || found.item.category || found.item.id;
      recordDeletedId(data, found.item.id);
      data.finance.splice(found.index, 1);
      await PastoralWebAdapter.saveData(data);
      emitDataUpdated({ type: 'finance', action: 'deleted', id: found.item.id });
      return `Movimiento financiero "${removedLabel}" eliminado.`;
    }

    // --- PREFERENCIAS SEGURAS ---
    if (toolName === 'update_app_settings') {
      if (!data.settings || typeof data.settings !== 'object') data.settings = {};
      const ALLOWED_PALETTES = new Set(['amber', 'emerald', 'sky', 'purple', 'rose', 'orange', 'cyan']);
      const updatedKeys = [];
      if (typeof toolArgs.schoolName === 'string' && toolArgs.schoolName.trim()) {
        data.settings.schoolName = toolArgs.schoolName.trim().slice(0, 120);
        updatedKeys.push('schoolName');
      }
      if (typeof toolArgs.pastorName === 'string' && toolArgs.pastorName.trim()) {
        data.settings.pastorName = toolArgs.pastorName.trim().slice(0, 120);
        updatedKeys.push('pastorName');
      }
      if (toolArgs.theme === 'dark' || toolArgs.theme === 'light') {
        data.settings.theme = toolArgs.theme;
        updatedKeys.push('theme');
      }
      if (typeof toolArgs.colorPalette === 'string' && ALLOWED_PALETTES.has(toolArgs.colorPalette)) {
        data.settings.colorPalette = toolArgs.colorPalette;
        updatedKeys.push('colorPalette');
      }
      if (toolArgs.reminderDaysBefore !== undefined) {
        const days = parseInt(toolArgs.reminderDaysBefore, 10);
        if (Number.isFinite(days)) {
          data.settings.reminderDaysBefore = Math.min(14, Math.max(0, days));
          updatedKeys.push('reminderDaysBefore');
        }
      }
      if (typeof toolArgs.notifications === 'boolean') {
        data.settings.notifications = toolArgs.notifications;
        updatedKeys.push('notifications');
      }
      if (typeof toolArgs.minimizeToTray === 'boolean') {
        data.settings.minimizeToTray = toolArgs.minimizeToTray;
        updatedKeys.push('minimizeToTray');
      }
      if (updatedKeys.length === 0) {
        return 'No se aplicaron cambios porque no se recibieron preferencias seguras válidas (las claves API y credenciales no pueden modificarse por chat).';
      }
      await PastoralWebAdapter.saveData(data);
      const safeSettingsSnapshot = {
        schoolName: data.settings.schoolName,
        pastorName: data.settings.pastorName,
        theme: data.settings.theme,
        colorPalette: data.settings.colorPalette,
        reminderDaysBefore: data.settings.reminderDaysBefore,
        notifications: data.settings.notifications,
        minimizeToTray: data.settings.minimizeToTray
      };
      emitDataUpdated({ type: 'settings', action: 'updated', item: safeSettingsSnapshot });
      return `Preferencias actualizadas correctamente (${updatedKeys.join(', ')}).`;
    }

    return `Error: La herramienta "${rawToolName}" no está implementada.`;
  }

  function emitDataUpdated(info) {
    for (const listener of dataUpdatedListeners) {
      try { listener(info); } catch (e) { console.error('[PWA Adapter] dataUpdated listener error:', e); }
    }
  }

  function emitChunk(chunk) {
    streamChunkListeners.forEach(cb => {
      try { cb(chunk); } catch (e) { console.error(e); }
    });
  }

  function emitStatus(status, text) {
    const textMsg = text || (typeof status === 'string' ? status : 'Pensando...');
    streamStatusListeners.forEach(cb => {
      try { cb(textMsg); } catch (e) { console.error(e); }
    });
  }

  function isQuotaExceededError(err) {
    if (!err) return false;
    if (err.name === 'QuotaExceededError' || err.name === 'NS_ERROR_DOM_QUOTA_REACHED') return true;
    if (err.code === 22 || err.code === 1014) return true;
    if (typeof err.message === 'string' && /quotaexceeded|quota exceeded|almacenamiento lleno/i.test(err.message)) {
      return true;
    }
    return false;
  }

  function safeLocalStorageGet(key) {
    try {
      return typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function'
        ? localStorage.getItem(key)
        : null;
    } catch (_) {
      return null;
    }
  }

  function safeLocalStorageSet(key, value) {
    try {
      if (typeof localStorage !== 'undefined' && typeof localStorage.setItem === 'function') {
        localStorage.setItem(key, String(value));
      }
    } catch (err) {
      if (isQuotaExceededError(err)) throw err;
    }
  }

  function safeLocalStorageRemove(key) {
    try {
      if (typeof localStorage !== 'undefined' && typeof localStorage.removeItem === 'function') {
        localStorage.removeItem(key);
      }
    } catch (_) {}
  }

  function createInlineFallbackStore() {
    const mem = new Map();
    const valKey = (storeName, key) => `pastoral_idb:${storeName}:${String(key)}`;
    const idxKey = (storeName) => `pastoral_idb_keys:${storeName}`;

    function readIdx(storeName) {
      const raw = safeLocalStorageGet(idxKey(storeName));
      if (!raw) return [];
      try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.map(String) : [];
      } catch (_) {
        return [];
      }
    }

    return {
      isUsingFallback: () => true,
      async get(storeName, key) {
        const k = valKey(storeName, key);
        const raw = safeLocalStorageGet(k);
        if (raw !== null && raw !== undefined) {
          try { return JSON.parse(raw); } catch (_) { return null; }
        }
        return mem.has(k) ? mem.get(k) : null;
      },
      async set(storeName, key, value) {
        const k = valKey(storeName, key);
        const strKey = String(key);
        if (typeof localStorage !== 'undefined' && typeof localStorage.setItem === 'function') {
          localStorage.setItem(k, JSON.stringify(value === undefined ? null : value));
          const idx = readIdx(storeName);
          if (!idx.includes(strKey)) {
            idx.push(strKey);
            try {
              localStorage.setItem(idxKey(storeName), JSON.stringify(idx));
            } catch (idxErr) {
              if (isQuotaExceededError(idxErr)) {
                safeLocalStorageRemove(k);
                throw idxErr;
              }
            }
          }
          return true;
        }
        mem.set(k, value === undefined ? null : value);
        return true;
      },
      async delete(storeName, key) {
        const k = valKey(storeName, key);
        const strKey = String(key);
        safeLocalStorageRemove(k);
        const idx = readIdx(storeName).filter(item => item !== strKey);
        try { safeLocalStorageSet(idxKey(storeName), JSON.stringify(idx)); } catch (_) {}
        mem.delete(k);
        return true;
      },
      async keys(storeName) {
        const found = new Set();
        for (const k of readIdx(storeName)) {
          if (safeLocalStorageGet(valKey(storeName, k)) !== null) {
            found.add(k);
          }
        }
        const prefix = `pastoral_idb:${storeName}:`;
        for (const k of mem.keys()) {
          if (k.startsWith(prefix)) found.add(k.slice(prefix.length));
        }
        return Array.from(found);
      }
    };
  }

  const activeStore = (global && global.PastoralIdbStore && typeof global.PastoralIdbStore.get === 'function')
    ? global.PastoralIdbStore
    : createInlineFallbackStore();

  let persistenceRequested = false;
  async function requestPersistentStorageOnce() {
    if (persistenceRequested) return false;
    persistenceRequested = true;
    try {
      if (
        typeof navigator !== 'undefined' &&
        navigator.storage &&
        typeof navigator.storage.persist === 'function'
      ) {
        return await navigator.storage.persist();
      }
    } catch (_) {}
    return false;
  }

  let migrationPromise = null;
  async function migrateFromLocalStorageOnce() {
    if (migrationPromise) return migrationPromise;
    migrationPromise = (async () => {
      try {
        const alreadyMigrated = await activeStore.get('kv', MIGRATION_FLAG_KEY);
        if (activeStore.isUsingFallback && activeStore.isUsingFallback()) {
          return;
        }
        if (alreadyMigrated) {
          return;
        }

        // 1. Migrar datos principales si existen en localStorage
        const rawDataLs = safeLocalStorageGet(STORAGE_KEY);
        if (rawDataLs) {
          let parsedData = null;
          let parseOk = false;
          try {
            parsedData = JSON.parse(rawDataLs);
            parseOk = true;
          } catch (parseErr) {
            console.warn('[PWA Adapter] Datos legacy en localStorage inválidos, omitiendo migración de datos:', parseErr);
          }
          if (parseOk && parsedData && typeof parsedData === 'object') {
            const existingIdb = await activeStore.get('kv', STORAGE_KEY);
            if (!existingIdb) {
              const normalized = normalizePwaData(parsedData);
              await activeStore.set('kv', STORAGE_KEY, normalized);
              const verifiedData = await activeStore.get('kv', STORAGE_KEY);
              if (!verifiedData || typeof verifiedData !== 'object') {
                throw new Error('Verificación fallida al migrar datos principales a IndexedDB');
              }
            }
          }
        }

        // 2. Migrar copias de seguridad y verificar escritura antes de liberar BACKUPS_KEY
        const rawBackupsLs = safeLocalStorageGet(BACKUPS_KEY);
        if (rawBackupsLs) {
          let parsedBackups = null;
          let backupsParseOk = false;
          try {
            parsedBackups = JSON.parse(rawBackupsLs);
            backupsParseOk = true;
          } catch (parseErr) {
            console.warn('[PWA Adapter] Backups legacy en localStorage inválidos:', parseErr);
          }
          if (backupsParseOk) {
            if (Array.isArray(parsedBackups)) {
              const entries = parsedBackups.filter(Boolean).map((item, idx) => normalizeBackupEntry(item, idx));
              for (const entry of entries) {
                await activeStore.set('backups', entry.filename, entry);
                const verifiedEntry = await activeStore.get('backups', entry.filename);
                if (!verifiedEntry || verifiedEntry.filename !== entry.filename) {
                  throw new Error(`Verificación fallida al migrar backup ${entry.filename} a IndexedDB`);
                }
              }
            }
            safeLocalStorageRemove(BACKUPS_KEY);
          }
        }

        // 3. Guardar bandera de migración única
        await activeStore.set('kv', MIGRATION_FLAG_KEY, { migratedAt: new Date().toISOString() });
        try { safeLocalStorageSet(MIGRATION_FLAG_KEY, 'true'); } catch (_) {}
      } catch (err) {
        console.warn('[PWA Adapter] Error en migración localStorage -> IndexedDB:', err);
        migrationPromise = null;
      }
    })();
    return migrationPromise;
  }

  async function ensureStorageReady() {
    await requestPersistentStorageOnce();
    await migrateFromLocalStorageOnce();
  }

  function normalizeBackupEntry(item, idx = 0) {
    const rawJson = typeof item.data === 'string' ? item.data : JSON.stringify(item.data || {});
    const sizeBytes = typeof item.sizeBytes === 'number' ? item.sizeBytes : rawJson.length;
    const createdAt = item.createdAt || item.date || new Date().toISOString();
    return {
      filename: item.filename || `pastoral-backup-${idx + 1}.json`,
      createdAt,
      sizeBytes,
      data: rawJson
    };
  }

  async function readBackupEntries() {
    await ensureStorageReady();
    try {
      const keys = await activeStore.keys('backups');
      const items = await Promise.all((keys || []).map(k => activeStore.get('backups', k)));
      let entries = items.filter(Boolean).map((item, idx) => normalizeBackupEntry(item, idx));
      if (entries.length === 0 && activeStore.isUsingFallback && activeStore.isUsingFallback()) {
        const legacyRaw = safeLocalStorageGet(BACKUPS_KEY);
        if (legacyRaw) {
          const parsed = JSON.parse(legacyRaw);
          if (Array.isArray(parsed)) {
            entries = parsed.filter(Boolean).map((item, idx) => normalizeBackupEntry(item, idx));
          }
        }
      }
      return entries;
    } catch (_) {
      return [];
    }
  }

  const PastoralWebAdapter = {
    async getData() {
      await ensureStorageReady();
      try {
        const stored = await activeStore.get('kv', STORAGE_KEY);
        if (stored && typeof stored === 'object') {
          return normalizePwaData(stored);
        }
        if (typeof stored === 'string') {
          return normalizePwaData(JSON.parse(stored));
        }
        if (activeStore.isUsingFallback && activeStore.isUsingFallback()) {
          const legacyRaw = safeLocalStorageGet(STORAGE_KEY);
          if (legacyRaw) {
            return normalizePwaData(JSON.parse(legacyRaw));
          }
        }
      } catch (err) {
        console.warn('[PWA Adapter] Error leyendo almacenamiento, usando seed:', err);
      }
      const seed = createSeedData();
      try {
        await activeStore.set('kv', STORAGE_KEY, seed);
      } catch (e) {
        console.warn('[PWA Adapter] No se pudo guardar seed inicial:', e);
      }
      return seed;
    },

    async saveData(data, shouldPushToCloud = true) {
      await ensureStorageReady();
      try {
        if (data && typeof data === 'object') {
          data.deletedIds = pruneDeletedIds(data.deletedIds);
        }
        await activeStore.set('kv', STORAGE_KEY, data);
        if (shouldPushToCloud && global.pastoralFirebase && typeof global.pastoralFirebase.pushState === 'function') {
          global.pastoralFirebase.pushState(data);
        }
        return { success: true };
      } catch (err) {
        console.error('[PWA Adapter] Error guardando datos:', err);
        if (isQuotaExceededError(err)) {
          return {
            success: false,
            quotaExceeded: true,
            error: 'Almacenamiento lleno: no hay espacio disponible para guardar los cambios. Libera espacio o exporta un respaldo.'
          };
        }
        return { success: false, error: err && err.message ? err.message : String(err) };
      }
    },

    async openDataFolder() {
      return this.backups.export();
    },

    async openExternal(url) {
      if (!url || typeof url !== 'string') return false;
      const cleanUrl = url.trim();
      if (!/^https?:\/\//i.test(cleanUrl)) return false;
      try {
        if (typeof URL === 'function') {
          const parsed = new URL(cleanUrl);
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return false;
          }
        }
      } catch (_) {
        return false;
      }

      try {
        const win = typeof global.open === 'function'
          ? global.open(cleanUrl, '_blank', 'noopener,noreferrer')
          : null;
        if (win) return true;
        if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
          const link = document.createElement('a');
          link.href = cleanUrl;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          if (document.body && typeof document.body.appendChild === 'function') {
            document.body.appendChild(link);
          }
          if (typeof link.click === 'function') link.click();
          if (typeof link.remove === 'function') link.remove();
          return true;
        }
        return false;
      } catch (_) {
        return false;
      }
    },

    async notify(payload) {
      const opts = (payload && typeof payload === 'object') ? payload : {};
      const title = String(opts.title || 'Organizador Pastoral');
      const body = String(opts.body || '');

      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        try {
          new Notification(title, {
            body,
            icon: 'icons/icon-192.png'
          });
          return true;
        } catch (_) {
          try {
            if (typeof navigator !== 'undefined' && navigator.serviceWorker && typeof navigator.serviceWorker.getRegistration === 'function') {
              const reg = await navigator.serviceWorker.getRegistration();
              if (reg && typeof reg.showNotification === 'function') {
                await reg.showNotification(title, { body, icon: 'icons/icon-192.png' });
                return true;
              }
            }
          } catch (__) {}
        }
      }
      return false;
    },

    async printToPdf() {
      if (typeof global.print === 'function') {
        await new Promise(resolve => {
          setTimeout(() => {
            global.print();
            resolve();
          }, 80);
        });
      }
      return { success: true, isBrowserPrint: true };
    },

    async refocusWindow() {
      return { success: true };
    },

    onAppAction(callback) {
      if (typeof callback === 'function') appActionListeners.add(callback);
      return () => appActionListeners.delete(callback);
    },

    updates: {
      async getState() {
        return {
          ...pwaUpdateState,
          supported: typeof navigator !== 'undefined' && 'serviceWorker' in navigator
        };
      },

      async check() {
        if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
          return emitPwaUpdateStatus({
            supported: false,
            status: 'unsupported',
            message: 'Este navegador no soporta actualizaciones automáticas PWA.',
            checkedAt: new Date().toISOString()
          });
        }
        emitPwaUpdateStatus({
          supported: true,
          status: 'checking',
          message: 'Comprobando actualización de la WebApp...',
          error: '',
          checkedAt: new Date().toISOString()
        });
        try {
          const reg = await navigator.serviceWorker.getRegistration();
          if (!reg) {
            return emitPwaUpdateStatus({
              supported: true,
              status: 'not-available',
              message: `WebApp actualizada (v${pwaUpdateState.currentVersion}).`,
              checkedAt: new Date().toISOString()
            });
          }
          await reg.update();
          if (reg.waiting) {
            waitingServiceWorker = reg.waiting;
            return emitPwaUpdateStatus({
              supported: true,
              status: 'downloaded',
              progress: 100,
              message: 'Hay una nueva versión de la WebApp lista para aplicar.',
              checkedAt: new Date().toISOString()
            });
          }
          if (reg.installing) {
            return emitPwaUpdateStatus({
              supported: true,
              status: 'downloading',
              progress: 50,
              message: 'Descargando nueva versión de la WebApp...',
              checkedAt: new Date().toISOString()
            });
          }
          return emitPwaUpdateStatus({
            supported: true,
            status: 'not-available',
            message: `Tienes la última versión disponible (v${pwaUpdateState.currentVersion}).`,
            checkedAt: new Date().toISOString()
          });
        } catch (err) {
          return emitPwaUpdateStatus({
            supported: true,
            status: 'error',
            message: 'No se pudo comprobar si hay actualizaciones.',
            error: err?.message || String(err)
          });
        }
      },

      async download() {
        return PastoralWebAdapter.updates.check();
      },

      async install() {
        try {
          if (waitingServiceWorker && typeof waitingServiceWorker.postMessage === 'function') {
            waitingServiceWorker.postMessage({ action: 'applyUpdate', userConfirmed: true });
            return { success: true };
          }
          if (typeof navigator !== 'undefined' && navigator.serviceWorker && typeof navigator.serviceWorker.getRegistration === 'function') {
            const reg = await navigator.serviceWorker.getRegistration();
            if (reg && reg.waiting && typeof reg.waiting.postMessage === 'function') {
              reg.waiting.postMessage({ action: 'applyUpdate', userConfirmed: true });
              return { success: true };
            }
          }
          if (typeof window !== 'undefined' && window.location && typeof window.location.reload === 'function') {
            window.location.reload();
            return { success: true };
          }
          return { success: false, message: 'No hay actualización pendiente por aplicar.' };
        } catch (err) {
          return { success: false, message: err?.message || String(err) };
        }
      },

      onStatus(callback) {
        if (typeof callback === 'function') updateStatusListeners.add(callback);
        return () => updateStatusListeners.delete(callback);
      }
    },

    projector: {
      async getDisplays() {
        return {
          count: 1,
          hasExternal: false,
          externalDisplay: null,
          displays: [{ id: 'primary', index: 0, isPrimary: true, label: 'Pantalla del navegador' }]
        };
      },

      async openExternal(initialState = null) {
        try {
          if (typeof global.open !== 'function') {
            return { success: false, error: 'Ventanas emergentes no soportadas en este entorno.' };
          }
          if (!externalProjectorPopup || externalProjectorPopup.closed) {
            externalProjectorPopup = global.open(
              'projector.html',
              'pastoral-projector-screen',
              'width=1100,height=680,menubar=no,toolbar=no,location=no,status=no'
            );
          } else if (typeof externalProjectorPopup.focus === 'function') {
            externalProjectorPopup.focus();
          }
          if (!externalProjectorPopup) {
            return { success: false, error: 'El navegador bloqueó la ventana del proyector. Permite ventanas emergentes para este sitio.' };
          }
          if (!projectorPopupPoll) {
            projectorPopupPoll = setInterval(() => {
              if (!externalProjectorPopup || externalProjectorPopup.closed) {
                clearInterval(projectorPopupPoll);
                projectorPopupPoll = null;
                externalProjectorPopup = null;
                projectorClosedListeners.forEach((cb) => {
                  try { cb({ at: Date.now() }); } catch (_) {}
                });
              }
            }, 900);
          }
          if (initialState) {
            await PastoralWebAdapter.projector.sendState(initialState);
          }
          return { success: true, hasExternal: false, displayCount: 1 };
        } catch (err) {
          return { success: false, error: err?.message || String(err) };
        }
      },

      async sendState(statePayload = null) {
        if (statePayload && typeof statePayload === 'object') {
          if (!projectorBroadcastChannel && typeof global.BroadcastChannel === 'function') {
            try {
              projectorBroadcastChannel = new global.BroadcastChannel('pastoral-projector-v1');
            } catch (_) {}
          }
          try {
            projectorBroadcastChannel?.postMessage(statePayload);
          } catch (_) {}
          projectorStateListeners.forEach((cb) => {
            try { cb(statePayload); } catch (_) {}
          });
        }
        return { success: true, open: Boolean(externalProjectorPopup && !externalProjectorPopup.closed) };
      },

      async closeExternal() {
        try {
          if (externalProjectorPopup && !externalProjectorPopup.closed) {
            externalProjectorPopup.close();
          }
        } catch (_) {}
        externalProjectorPopup = null;
        if (projectorPopupPoll) {
          clearInterval(projectorPopupPoll);
          projectorPopupPoll = null;
        }
        return { success: true };
      },

      onState(callback) {
        if (typeof callback === 'function') projectorStateListeners.add(callback);
        return () => projectorStateListeners.delete(callback);
      },

      onClosed(callback) {
        if (typeof callback === 'function') projectorClosedListeners.add(callback);
        return () => projectorClosedListeners.delete(callback);
      }
    },

    backups: {
      async list() {
        try {
          const entries = (await readBackupEntries())
            .map(b => ({ filename: b.filename, createdAt: b.createdAt, sizeBytes: b.sizeBytes }))
            .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
          return { success: true, backups: entries };
        } catch (err) {
          return { success: false, error: err.message, backups: [] };
        }
      },

      async create() {
        await ensureStorageReady();
        try {
          const storedData = await activeStore.get('kv', STORAGE_KEY);
          const currentObj = (storedData && typeof storedData === 'object')
            ? storedData
            : await PastoralWebAdapter.getData();
          const currentData = typeof currentObj === 'string' ? currentObj : JSON.stringify(currentObj);

          const now = new Date();
          const datePart = formatLocalDateYMD(now);
          const timePart = `${String(now.getHours()).padStart(2, '0')}-${String(now.getMinutes()).padStart(2, '0')}-${String(now.getSeconds()).padStart(2, '0')}`;
          const filename = `pastoral-${datePart}_${timePart}.json`;
          const sizeBytes = typeof Blob !== 'undefined' ? new Blob([currentData]).size : currentData.length;

          const newEntry = {
            filename,
            createdAt: now.toISOString(),
            sizeBytes,
            data: currentData
          };

          const existing = (await readBackupEntries())
            .filter(b => b.filename !== filename)
            .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

          while (existing.length >= 10) {
            const oldest = existing.pop();
            if (oldest && oldest.filename) {
              await activeStore.delete('backups', oldest.filename);
            }
          }

          // Si el almacenamiento está lleno, ir recortando copias antiguas automáticamente
          while (true) {
            try {
              await activeStore.set('backups', filename, newEntry);
              return { success: true, filename };
            } catch (quotaErr) {
              if (isQuotaExceededError(quotaErr) && existing.length > 0) {
                const oldest = existing.pop();
                if (oldest && oldest.filename) {
                  await activeStore.delete('backups', oldest.filename);
                  continue;
                }
              }
              throw quotaErr;
            }
          }
        } catch (err) {
          if (isQuotaExceededError(err)) {
            return {
              success: false,
              quotaExceeded: true,
              error: 'Almacenamiento lleno: no hay espacio disponible para crear la copia de seguridad.'
            };
          }
          return { success: false, error: err && err.message ? err.message : String(err) };
        }
      },

      async restore(filename) {
        await ensureStorageReady();
        try {
          let found = await activeStore.get('backups', filename);
          if (!found) {
            const backups = await readBackupEntries();
            found = backups.find(b => b.filename === filename);
          }
          if (!found || !found.data) {
            return { success: false, error: 'Copia de seguridad no encontrada.' };
          }
          const parsed = typeof found.data === 'string' ? JSON.parse(found.data) : found.data;
          const normalized = normalizePwaData(parsed);
          const saveRes = await PastoralWebAdapter.saveData(normalized, true);
          if (!saveRes.success) return saveRes;
          return { success: true, data: normalized };
        } catch (err) {
          return { success: false, error: err.message };
        }
      },

      async delete(filename) {
        await ensureStorageReady();
        try {
          await activeStore.delete('backups', filename);
          return { success: true };
        } catch (err) {
          return { success: false, error: err.message };
        }
      },

      async export() {
        try {
          const parsed = await PastoralWebAdapter.getData();
          const safeExport = cloneDeep(parsed);
          if (safeExport.settings && safeExport.settings.cloud) {
            safeExport.settings.cloud.apiKey = '';
          }
          const data = JSON.stringify(safeExport, null, 2);
          const blob = new Blob([data], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `respaldo-pastoral-${formatLocalDateYMD(new Date())}.json`;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          URL.revokeObjectURL(url);
          return { success: true };
        } catch (err) {
          return { success: false, error: err.message };
        }
      },

      async import() {
        return new Promise((resolve) => {
          if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
            return resolve({ success: false, error: 'Selector de archivos no disponible en este entorno.' });
          }
          const input = document.createElement('input');
          input.type = 'file';
          input.accept = '.json,application/json';
          let settled = false;
          const finish = (res) => {
            if (settled) return;
            settled = true;
            resolve(res);
          };
          input.oncancel = () => finish({ success: false, canceled: true });
          input.onchange = (e) => {
            const file = e && e.target && e.target.files ? e.target.files[0] : null;
            if (!file) return finish({ success: false, canceled: true });
            const reader = new FileReader();
            reader.onerror = () => finish({ success: false, error: 'Error al leer el archivo de respaldo.' });
            reader.onload = async (event) => {
              try {
                const parsed = JSON.parse(event.target.result);
                const currentData = await PastoralWebAdapter.getData();
                const merged = mergeBackupData(currentData, parsed);
                const saveRes = await PastoralWebAdapter.saveData(merged, true);
                if (!saveRes.success) return finish(saveRes);
                finish({ success: true, data: merged });
              } catch (err) {
                finish({ success: false, error: 'Archivo JSON inválido: ' + err.message });
              }
            };
            reader.readAsText(file);
          };
          if (typeof input.click === 'function') {
            input.click();
          }
        });
      }
    },

    saints: {
      async getSaintOfTheDay(options = {}) {
        try {
          const opts = (options && typeof options === 'object') ? options : {};
          const rawDate = opts.targetDate || opts.date;
          const d = rawDate ? (rawDate instanceof Date ? rawDate : new Date(rawDate)) : new Date();
          if (isNaN(d.getTime())) {
            return { success: false, error: 'Fecha inválida para consultar el santoral.' };
          }
          const y = d.getFullYear();
          const m = String(d.getMonth() + 1).padStart(2, '0');
          const day = String(d.getDate()).padStart(2, '0');
          const key = `${m}-${day}`;
          const dateKey = `${y}-${m}-${day}`;

          const savedData = await PastoralWebAdapter.getData().catch(() => null);
          const effectiveCache = opts.currentCache || (savedData && savedData.saintOfTheDay) || null;
          const ONE_DAY_MS = 24 * 60 * 60 * 1000;
          const cacheAge = effectiveCache && effectiveCache.timestamp ? (Date.now() - Number(effectiveCache.timestamp)) : 0;
          const isCacheValid = Boolean(
            effectiveCache &&
            effectiveCache.dateKey === dateKey &&
            effectiveCache.history &&
            (effectiveCache.timestamp ? (cacheAge >= 0 && cacheAge < ONE_DAY_MS) : Boolean(opts.currentCache))
          );

          if (!opts.force && isCacheValid) {
            return { success: true, saint: effectiveCache, cached: true };
          }

          const monthNames = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
          const dateFormatted = `${d.getDate()} de ${monthNames[d.getMonth()]}`;

          let saint = LOCAL_SAINTS[key]
            ? { ...LOCAL_SAINTS[key], dateKey, feastDate: dateFormatted, timestamp: Date.now() }
            : null;

          // En HTTPS, intentar primero el proxy serverless /api/liturgy antes de consultar directo
          let triedProxyForDate = false;
          if (!saint && isHttpsProtocol()) {
            triedProxyForDate = true;
            const proxyRes = await fetchLiturgyProxy({ type: 'saint', date: dateKey });
            if (proxyRes && proxyRes.saint && proxyRes.saint.name && (proxyRes.saint.history || proxyRes.saint.martirology)) {
              saint = {
                ...proxyRes.saint,
                feastDate: proxyRes.saint.feastDate || dateFormatted,
                dateKey,
                timestamp: Date.now()
              };
            }
          }

          // Intentar enriquecer con IA si hay clave configurada y no estaba en diccionario local ni proxy
          if (!saint) {
            const cloudSettings = opts.cloudSettings || savedData?.settings?.cloud;
            if (cloudSettings && cloudSettings.apiKey) {
              try {
                const prompt = `Hoy es ${dateFormatted} en el calendario litúrgico católico.
Indica el Santo o Festividad principal del día de hoy según el Martirologio Romano.
Responde ÚNICAMENTE con un objeto JSON válido:
{
  "name": "Nombre oficial del santo o santa",
  "title": "Epíteto canónico (ej: Obispo y Mártir)",
  "martirology": "Breve párrafo al estilo del Martirologio Romano",
  "history": "Reseña biográfica pastoral de 2 párrafos",
  "quote": "Frase célebre representativa"
}`;
                const rawAi = await callDirectTextAI({
                  provider: cloudSettings.provider || 'gemini',
                  apiKey: cloudSettings.apiKey,
                  model: cloudSettings.model || 'gemini-2.5-flash',
                  temperature: 0.5,
                  prompt
                });
                const parsed = parseStrictJsonObject(rawAi);
                if (parsed && parsed.name && parsed.history) {
                  saint = {
                    ...parsed,
                    imageUrl: '',
                    feastDate: dateFormatted,
                    dateKey,
                    timestamp: Date.now(),
                    source: 'ai'
                  };
                }
              } catch (_) {}
            }
          }

          if (!saint) {
            saint = {
              name: `Santos del ${dateFormatted}`,
              title: 'Testigos de la Fe',
              feastDate: dateFormatted,
              martirology: `Conmemoración de los santos, beatos y justos que en este día de ${dateFormatted} rindieron testimonio del Evangelio.`,
              history: `La Iglesia celebra hoy la memoria de los testigos de Jesucristo que vivieron el Evangelio en santidad, oración y servicio fraterno.`,
              quote: 'Donde hay amor y sabiduría, no hay temor ni ignorancia.',
              imageUrl: '',
              dateKey,
              timestamp: Date.now()
            };
          }

          if (!saint.imageUrl && saint.name) {
            try {
              const fetchedImg = await fetchSaintImageOnline(saint.name, triedProxyForDate && saint.source === 'evangelizo' ? '' : dateKey);
              if (fetchedImg) saint.imageUrl = fetchedImg;
            } catch (_) {}
          }

          if (savedData && typeof savedData === 'object') {
            savedData.saintOfTheDay = saint;
            await PastoralWebAdapter.saveData(savedData, false).catch(() => {});
          }

          return { success: true, saint, cached: false };
        } catch (err) {
          return { success: false, error: err && err.message ? err.message : String(err) };
        }
      }
    },

    readings: {
      async getDailyReadings(options = {}) {
        try {
          const opts = (options && typeof options === 'object') ? options : {};
          const rawDate = opts.targetDate || opts.date;
          const d = rawDate ? (rawDate instanceof Date ? rawDate : new Date(rawDate)) : new Date();
          if (isNaN(d.getTime())) {
            return { success: false, error: 'Fecha inválida para consultar lecturas.' };
          }
          const y = d.getFullYear();
          const m = String(d.getMonth() + 1).padStart(2, '0');
          const day = String(d.getDate()).padStart(2, '0');
          const dateStr = `${y}${m}${day}`;
          const dateKey = `${y}-${m}-${day}`;

          const savedData = await PastoralWebAdapter.getData().catch(() => null);
          const effectiveCache = opts.currentCache || (savedData && savedData.dailyReadings) || null;
          const ONE_DAY_MS = 24 * 60 * 60 * 1000;
          const cacheAge = effectiveCache && effectiveCache.timestamp ? (Date.now() - Number(effectiveCache.timestamp)) : 0;
          const isCacheValid = Boolean(
            effectiveCache &&
            effectiveCache.dateKey === dateKey &&
            effectiveCache.gospel &&
            effectiveCache.gospel.text &&
            (effectiveCache.timestamp ? (cacheAge >= 0 && cacheAge < ONE_DAY_MS) : Boolean(opts.currentCache))
          );

          if (!opts.force && isCacheValid) {
            return { success: true, readings: effectiveCache, cached: true };
          }

          if (isHttpsProtocol()) {
            const proxyRes = await fetchLiturgyProxy({ type: 'readings', date: dateKey });
            if (proxyRes && proxyRes.readings && proxyRes.readings.gospel && proxyRes.readings.gospel.text) {
              const readings = {
                ...proxyRes.readings,
                dateKey,
                timestamp: Date.now()
              };
              if (savedData && typeof savedData === 'object') {
                savedData.dailyReadings = readings;
                await PastoralWebAdapter.saveData(savedData, false).catch(() => {});
              }
              return {
                success: true,
                readings,
                cached: false
              };
            }
          }

          let liturgicTitle = '';
          let firstTitle = '';
          let firstText = '';
          let psalmTitle = '';
          let psalmText = '';
          let gospelTitle = '';
          let gospelText = '';

          try {
            const [litT, frT, frC, psT, psC, gspT, gspC] = await Promise.all([
              fetchEvangelizoParam(dateStr, 'liturgic_t'),
              fetchEvangelizoParam(dateStr, 'reading_lt', 'FR'),
              fetchEvangelizoParam(dateStr, 'reading', 'FR'),
              fetchEvangelizoParam(dateStr, 'reading_lt', 'PS'),
              fetchEvangelizoParam(dateStr, 'reading', 'PS'),
              fetchEvangelizoParam(dateStr, 'reading_lt', 'GSP'),
              fetchEvangelizoParam(dateStr, 'reading', 'GSP')
            ]);

            if (litT) liturgicTitle = litT;
            if (frT) firstTitle = frT;
            if (frC) firstText = frC;
            if (psT) psalmTitle = psT;
            if (psC) psalmText = psC;
            if (gspT) gospelTitle = gspT;
            if (gspC) gospelText = gspC;
          } catch (_) {}

          if (!gospelText) {
            gospelTitle = 'Evangelio según San Lucas 12, 8-12';
            gospelText = 'En aquel tiempo, Jesús dijo a sus discípulos:\n«Les aseguro que aquel que me reconozca abiertamente delante de los hombres, el Hijo del hombre lo reconocerá ante los ángeles de Dios.\nCuando los lleven ante las sinagogas, ante los magistrados y las autoridades, no se preocupen de cómo se van a defender o qué van a decir, porque el Espíritu Santo les enseñará en ese momento lo que deban decir».';
          }
          if (!firstText) {
            firstTitle = firstTitle || 'Carta de San Pablo a los Efesios 1, 15-23';
            firstText = 'Hermanos: Habiéndome enterado de la fe que ustedes tienen en el Señor Jesús y del amor que demuestran por todos los hermanos, doy gracias sin cesar por ustedes recordándolos siempre en mis oraciones.';
          }
          if (!psalmText) {
            psalmTitle = psalmTitle || 'Salmo 8, 2-3a.4-5.6-7';
            psalmText = '¡Señor, nuestro Dios, qué admirable es tu Nombre en toda la tierra!\nAl ver el cielo, obra de tus manos, la luna y las estrellas que has creado:\n¿Qué es el hombre para que pienses en él, el ser humano para que lo cuides?';
          }

          const sentences = gospelText.split(/[.\n]+/).map(s => s.trim()).filter(s => s.length > 25);
          let shortText = sentences[0] || gospelText.slice(0, 160);
          if (shortText && !shortText.endsWith('.')) shortText += '.';

          const readings = {
            dateKey,
            timestamp: Date.now(),
            liturgicTitle: liturgicTitle || 'Tiempo Ordinario de la Iglesia',
            gospel: { title: gospelTitle || 'Santo Evangelio', text: gospelText, shortText },
            firstReading: { title: firstTitle || 'Primera Lectura', text: firstText },
            psalm: { title: psalmTitle || 'Salmo Responsorial', text: psalmText }
          };

          if (savedData && typeof savedData === 'object') {
            savedData.dailyReadings = readings;
            await PastoralWebAdapter.saveData(savedData, false).catch(() => {});
          }

          return { success: true, readings, cached: false };
        } catch (err) {
          return { success: false, error: err && err.message ? err.message : String(err) };
        }
      },

      async generateMorningPrayer(options = {}) {
        try {
          const opts = (options && typeof options === 'object') ? options : {};
          const audience = opts.audience || 'juvenil';
          const gospel = opts.gospel || null;
          const savedData = await PastoralWebAdapter.getData().catch(() => null);
          const schoolName = opts.schoolName || savedData?.settings?.schoolName || 'Colegio Católico';
          const cloudSettings = opts.cloudSettings || savedData?.settings?.cloud;

          if (cloudSettings && cloudSettings.apiKey && gospel && gospel.text) {
            try {
              const prompt = `Eres asesor pastoral de un colegio católico. Redacta una "Oración de la Mañana" escolar breve (1 a 2 minutos).
- Colegio: "${schoolName}"
- Audiencia: "${audience.toUpperCase()}" (infantil = sencillo y tierno; juvenil = cercano y profundo; docentes = vocacional; familias = hogar y gratitud).
- Evangelio: "${gospel.title || 'Palabra de Dios'}"
- Texto: "${String(gospel.text).slice(0, 1000)}"

Responde EXCLUSIVAMENTE con JSON válido:
{
  "title": "Título sugerente de la oración",
  "signOfCross": "En el nombre del Padre, y del Hijo y del Espíritu Santo. Amén.",
  "gospelEcho": "Versículo breve adaptado a la jornada",
  "reflection": "Meditación pastoral de 1 o 2 párrafos",
  "petitions": ["Petición 1", "Petición 2"],
  "closing": "Invocación final y Amén",
  "source": "Generada con IA Asistente Pastoral"
}`;
              const rawAi = await callDirectTextAI({
                provider: cloudSettings.provider || 'gemini',
                apiKey: cloudSettings.apiKey,
                model: cloudSettings.model || 'gemini-2.5-flash',
                temperature: 0.7,
                prompt
              });
              const parsed = parseStrictJsonObject(rawAi);
              if (parsed && parsed.title && parsed.reflection) {
                return { success: true, prayer: parsed };
              }
            } catch (err) {
              console.warn('[PWA Adapter] Error generando oración con IA, usando plantilla:', err.message);
            }
          }

          const prayer = getOfflineMorningPrayer({ audience, gospel, schoolName });
          return { success: true, prayer };
        } catch (err) {
          return { success: false, error: err && err.message ? err.message : String(err) };
        }
      }
    },

    songs: {
      async transposeChords(options = {}) {
        try {
          const opts = (options && typeof options === 'object') ? options : {};
          if (global.PastoralSongData && global.PastoralSongData.transposeText) {
            const transposed = global.PastoralSongData.transposeText(opts.text || '', opts.semitones || 0);
            const stripped = global.PastoralSongData.stripChords ? global.PastoralSongData.stripChords(transposed) : transposed;
            return { success: true, text: transposed, transposed, stripped };
          }
          return { success: true, text: opts.text || '', transposed: opts.text || '', stripped: opts.text || '' };
        } catch (err) {
          return { success: false, error: err && err.message ? err.message : String(err) };
        }
      },

      async parseLyrics(options = {}) {
        try {
          const opts = (options && typeof options === 'object') ? options : {};
          const rawText = typeof opts.text === 'string'
            ? opts.text
            : (typeof opts.lyrics === 'string' ? opts.lyrics : '');
          const semitones = Number.isFinite(Number(opts.semitones)) ? Number(opts.semitones) : 0;
          const notation = opts.notation || 'latin';
          if (global.PastoralSongData && typeof global.PastoralSongData.parseChordLyrics === 'function') {
            const parsed = global.PastoralSongData.parseChordLyrics(rawText, semitones, notation);
            const transposed = typeof global.PastoralSongData.transposeText === 'function'
              ? global.PastoralSongData.transposeText(rawText, semitones)
              : rawText;
            const stripped = typeof global.PastoralSongData.stripChords === 'function'
              ? global.PastoralSongData.stripChords(transposed)
              : transposed;
            return { success: true, ...parsed, stripped };
          }
          return { success: true, sections: [], chordsUsed: [], stripped: rawText };
        } catch (err) {
          return { success: false, error: err && err.message ? err.message : String(err) };
        }
      },

      async resetDefaults() {
        const data = await PastoralWebAdapter.getData();
        const defaults = getDefaultSongsCopy();
        const defIds = new Set(defaults.map(s => s.id));
        const customSongs = (data.songs || []).filter(s => s && !defIds.has(s.id));
        data.songs = [...defaults, ...customSongs];
        await PastoralWebAdapter.saveData(data, true);
        return { success: true, songs: data.songs };
      }
    },

    liturgicalTemplates: {
      async list() {
        const templates = global.PastoralTemplates ? global.PastoralTemplates.DEFAULT_LITURGICAL_TEMPLATES : [];
        return { success: true, templates };
      }
    },

    ai: {
      async testConnection(params = {}) {
        const provider = params.provider || 'gemini';
        const cleanKey = (params.apiKey || '').trim();
        if (!cleanKey) return { ok: false, success: false, error: 'Por favor ingresa una API Key válida.' };

        try {
          if (provider === 'gemini') {
            const targetModel = normalizeGeminiModel(params.model);
            const url = `${GEMINI_BASE_URL}/models/${encodeURIComponent(targetModel)}:generateContent?key=${encodeURIComponent(cleanKey)}`;
            const res = await fetch(url, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': cleanKey
              },
              body: JSON.stringify({
                contents: [{ role: 'user', parts: [{ text: 'Responde exactamente: "Conexión exitosa"' }] }]
              })
            });
            if (!res.ok) {
              const errText = await res.text().catch(() => '');
              return { ok: false, success: false, error: extractAiErrorMessage(errText, res.status) };
            }
            return { ok: true, success: true, reply: 'Conexión verificada con Google Gemini AI', message: 'Conexión exitosa con Google Gemini AI' };
          } else {
            const res = await fetch(`${OPENROUTER_BASE_URL}/auth/key`, {
              headers: { Authorization: `Bearer ${cleanKey}` }
            });
            if (!res.ok) {
              const errText = await res.text().catch(() => '');
              return { ok: false, success: false, error: extractAiErrorMessage(errText, res.status) };
            }
            return { ok: true, success: true, reply: 'Conexión verificada con OpenRouter', message: 'Conexión exitosa con OpenRouter' };
          }
        } catch (err) {
          return { ok: false, success: false, error: err.message };
        }
      },

      async getModels(params = {}) {
        const provider = params?.provider || 'gemini';
        const cleanKey = (params?.apiKey || '').trim();
        if (provider === 'openrouter') {
          try {
            const headers = cleanKey ? { Authorization: `Bearer ${cleanKey}` } : {};
            const res = await fetch(`${OPENROUTER_BASE_URL}/models`, { headers });
            if (res.ok) {
              const data = await res.json();
              const list = Array.isArray(data.data) ? data.data : [];
              return {
                success: true,
                models: list.map(m => ({
                  id: m.id,
                  name: m.name || m.id,
                  description: m.description || '',
                  context_length: m.context_length || 0
                }))
              };
            }
          } catch (_) {}
          return {
            success: true,
            models: [
              { id: 'openrouter/free', name: 'OpenRouter Free Router (Automático)' },
              { id: 'minimax/minimax-m3.1-flash:free', name: 'MiniMax M3.1 Flash (Gratis)' },
              { id: 'google/gemma-4-31b-it:free', name: 'Gemma 4 31B IT (Gratis)' }
            ]
          };
        }
        if (cleanKey) {
          try {
            const res = await fetch(`${GEMINI_BASE_URL}/models?key=${encodeURIComponent(cleanKey)}`, {
              headers: { 'x-goog-api-key': cleanKey }
            });
            if (res.ok) {
              const data = await res.json();
              const models = (Array.isArray(data.models) ? data.models : [])
                .filter(m => m.supportedGenerationMethods && m.supportedGenerationMethods.includes('generateContent'))
                .map(m => {
                  const id = m.name.replace(/^models\//, '');
                  return { id, name: m.displayName || id, description: m.description || '', context_length: m.inputTokenLimit || 0 };
                });
              if (models.length > 0) return { success: true, models };
            }
          } catch (_) {}
        }
        return {
          success: true,
          models: [
            { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash (Recomendado - Multimodal con Visión y PDF)' },
            { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro (Razonamiento profundo)' },
            { id: 'gemini-2.0-flash', name: 'Gemini 2.0 Flash (Rápido y oficial)' }
          ]
        };
      },

      async startChat(params = {}) {
        if (currentAbortController) {
          currentAbortController.abort();
        }
        currentAbortController = new AbortController();

        const { provider = 'gemini', apiKey, model, messages = [], systemPrompt, appContext } = params;
        const cleanKey = (apiKey || '').trim();

        if (!cleanKey) {
          emitStatus('error', 'Falta la API Key en Ajustes');
          return { success: false, error: 'Falta tu clave de API en Ajustes para usar el Asistente de IA.' };
        }

        emitStatus('connecting', 'Conectando con la IA...');
        const systemText = systemPrompt || buildPwaSystemPrompt(appContext || {});

        try {
          if (provider === 'gemini') {
            const targetModel = normalizeGeminiModel(model);
            const endpoint = `${GEMINI_BASE_URL}/models/${encodeURIComponent(targetModel)}:streamGenerateContent?alt=sse`;

            const contents = [];
            for (const m of messages) {
              if (!m || m.role === 'system' || m.isError) continue;
              const role = m.role === 'assistant' ? 'model' : 'user';
              const parts = [];

              if (typeof m.content === 'string' && m.content.trim()) {
                parts.push({ text: m.content.trim() });
              } else if (Array.isArray(m.content)) {
                for (const part of m.content) {
                  if (part.type === 'text' && part.text) {
                    parts.push({ text: part.text });
                  } else if (part.type === 'image_url' && part.image_url?.url) {
                    const { mimeType, base64Data } = parseDataUrl(part.image_url.url);
                    if (base64Data) parts.push({ inlineData: { mimeType, data: base64Data } });
                  } else if (part.type === 'file_url') {
                    if (part.file_url?.extractedText && part.file_url.extractedText.trim()) {
                      parts.push({ text: `\n\n📄 [DOCUMENTO ADJUNTO: ${part.file_url.name || 'documento'}]\n${part.file_url.extractedText.trim()}\n` });
                    } else if (part.file_url?.url) {
                      const { mimeType, base64Data } = parseDataUrl(part.file_url.url);
                      if (base64Data) {
                        parts.push({
                          inlineData: {
                            mimeType: part.file_url.mimeType || mimeType || 'application/pdf',
                            data: base64Data
                          }
                        });
                      }
                    }
                  }
                }
              }

              if (parts.length > 0) contents.push({ role, parts });
            }

            if (contents.length === 0) throw new Error('No hay mensajes válidos para enviar.');

            const MAX_TOOL_STEPS = 10;
            let stepCount = 0;
            let lastAccumulatedText = '';

            while (stepCount < MAX_TOOL_STEPS) {
              stepCount++;
              if (currentAbortController?.signal?.aborted) throw new Error('Operación cancelada por el usuario.');

              emitStatus('streaming', stepCount === 1 ? 'Generando respuesta...' : 'Procesando acción pastoral...');

              const response = await fetch(endpoint, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'x-goog-api-key': cleanKey
                },
                body: JSON.stringify({
                  systemInstruction: { parts: [{ text: systemText }] },
                  contents,
                  tools: [{ functionDeclarations: GEMINI_FUNCTION_DECLARATIONS }],
                  generationConfig: {
                    temperature: 0.7,
                    maxOutputTokens: 8192
                  }
                }),
                signal: currentAbortController.signal
              });

              if (!response.ok) {
                const errData = await response.json().catch(() => ({}));
                throw new Error(extractAiErrorMessage(errData, response.status));
              }

              const reader = response.body.getReader();
              const decoder = new TextDecoder('utf-8');
              let buffer = '';
              let accumulatedText = '';
              let stepSpacingAdded = false;
              const toolCalls = [];
              const rawModelParts = [];

              const processGeminiSseLine = (line) => {
                const trimmed = line.trim();
                if (!trimmed || !trimmed.startsWith('data: ')) return;
                let parsed;
                try {
                  parsed = JSON.parse(trimmed.slice(6));
                } catch (_) {
                  return;
                }
                if (parsed.error) {
                  throw new Error(extractAiErrorMessage(parsed, 500));
                }
                const parts = parsed.candidates?.[0]?.content?.parts;
                if (Array.isArray(parts)) {
                  for (const p of parts) {
                    rawModelParts.push(p);
                    if (p.thought === true) {
                      continue;
                    }
                    if (p.text) {
                      if (!stepSpacingAdded && stepCount > 1 && lastAccumulatedText && !lastAccumulatedText.endsWith('\n')) {
                        emitChunk('\n\n');
                        lastAccumulatedText += '\n\n';
                      }
                      stepSpacingAdded = true;
                      accumulatedText += p.text;
                      lastAccumulatedText += p.text;
                      emitChunk(p.text);
                    }
                    if (p.functionCall) {
                      toolCalls.push(p.functionCall);
                    }
                  }
                }
              };

              while (true) {
                const { done, value } = await reader.read();
                if (done) break;

                buffer += decoder.decode(value, { stream: true });
                const lines = buffer.split('\n');
                buffer = lines.pop() || '';

                for (const line of lines) {
                  processGeminiSseLine(line);
                }
              }

              const tail = (buffer + decoder.decode()).trim();
              if (tail) {
                for (const line of tail.split('\n')) {
                  processGeminiSseLine(line);
                }
              }

              if (toolCalls.length === 0) {
                const reply = accumulatedText.trim() || lastAccumulatedText.trim() || 'He procesado tu consulta.';
                emitStatus('done', 'Listo');
                return { success: true, response: { role: 'assistant', content: reply } };
              }

              contents.push({
                role: 'model',
                parts: rawModelParts.length > 0 ? rawModelParts : toolCalls.map(tc => ({ functionCall: tc }))
              });

              const functionResponseParts = [];
              for (const tc of toolCalls) {
                const rawFnName = tc.name;
                const fnName = normalizeToolName(rawFnName);
                const fnArgs = (tc.args && typeof tc.args === 'object') ? tc.args : {};
                emitStatus('streaming', `Ejecutando: ${fnName}...`);

                let resultData;
                try {
                  const r = await executePwaTool(fnName, fnArgs);
                  resultData = { result: typeof r === 'string' ? r : JSON.stringify(r) };
                } catch (execErr) {
                  resultData = { error: execErr.message };
                }

                functionResponseParts.push({
                  functionResponse: {
                    name: rawFnName || fnName,
                    response: resultData
                  }
                });
              }

              if (functionResponseParts.length > 0) {
                contents.push({
                  role: 'function',
                  parts: functionResponseParts
                });
              }
            }

            emitStatus('done', 'Listo');
            return {
              success: true,
              response: { role: 'assistant', content: lastAccumulatedText.trim() || 'Acciones registradas correctamente.' }
            };
          }

          // Proveedor OpenRouter
          const openRouterMessages = (messages || []).map(msg => {
            if (!Array.isArray(msg.content)) return msg;
            const normalizedParts = msg.content.map(part => {
              if (part.type === 'file_url' && part.file_url) {
                if (part.file_url.extractedText && part.file_url.extractedText.trim()) {
                  return {
                    type: 'text',
                    text: `\n\n📄 **[DOCUMENTO ADJUNTO: ${part.file_url.name || 'documento'}]**\n\`\`\`\n${part.file_url.extractedText.trim()}\n\`\`\`\n`
                  };
                }
                if (part.file_url.url) {
                  return {
                    type: 'file',
                    file: {
                      filename: part.file_url.name || 'documento.pdf',
                      file_data: part.file_url.url
                    }
                  };
                }
              }
              return part;
            });
            return { ...msg, content: normalizedParts };
          }).slice(-8);

          const primaryModel = model || 'openrouter/free';
          const effectiveModel = primaryModel === 'openrouter/free' ? 'minimax/minimax-m3.1-flash:free' : primaryModel;
          const fallbackPool = [effectiveModel, 'minimax/minimax-m3.1-flash:free', 'google/gemma-4-31b-it:free', 'openrouter/free'];
          const fallbackModels = fallbackPool.filter((m, i, arr) => m && arr.indexOf(m) === i).slice(0, 3);

          const conversation = [
            { role: 'system', content: systemText },
            ...openRouterMessages
          ];

          const MAX_STEPS = 10;
          let step = 0;
          let lastAccumulatedText = '';

          while (step < MAX_STEPS) {
            step++;
            if (currentAbortController?.signal?.aborted) throw new Error('Operación cancelada');

            emitStatus('streaming', step === 1 ? 'Generando respuesta...' : 'Procesando acción pastoral...');

            const payload = {
              model: effectiveModel,
              models: fallbackModels,
              messages: conversation,
              stream: true,
              temperature: 0.7,
              max_tokens: 8192,
              tools: PWA_TOOLS,
              tool_choice: 'auto'
            };

            const response = await fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
              method: 'POST',
              headers: {
                'Authorization': `Bearer ${cleanKey}`,
                'Content-Type': 'application/json',
                'HTTP-Referer': typeof window !== 'undefined' ? window.location.origin : 'https://pastoral.app',
                'X-Title': 'Organizador Pastoral PWA'
              },
              body: JSON.stringify(payload),
              signal: currentAbortController.signal
            });

            if (!response.ok) {
              const errText = await response.text().catch(() => '');
              throw new Error(`Error OpenRouter (${response.status}): ${extractAiErrorMessage(errText, response.status)}`);
            }

            const reader = response.body.getReader();
            const decoder = new TextDecoder('utf-8');
            let buffer = '';
            let accumulatedText = '';
            let stepSpacingAdded = false;
            const toolCallsMap = new Map();

            const processOpenRouterSseLine = (line) => {
              const trimmed = line.trim();
              if (!trimmed || !trimmed.startsWith('data:')) return;
              const dataStr = trimmed.slice(5).trim();
              if (!dataStr || dataStr === '[DONE]') return;
              let parsed;
              try {
                parsed = JSON.parse(dataStr);
              } catch (_) {
                return;
              }
              if (parsed.error) {
                throw new Error(`Error OpenRouter: ${extractAiErrorMessage(parsed, 500)}`);
              }
              const delta = parsed.choices?.[0]?.delta;
              if (!delta) return;

              if (delta.content) {
                if (!stepSpacingAdded && step > 1 && lastAccumulatedText && !lastAccumulatedText.endsWith('\n')) {
                  emitChunk('\n\n');
                  lastAccumulatedText += '\n\n';
                }
                stepSpacingAdded = true;
                accumulatedText += delta.content;
                lastAccumulatedText += delta.content;
                emitChunk(delta.content);
              }

              if (delta.tool_calls && Array.isArray(delta.tool_calls)) {
                for (const tc of delta.tool_calls) {
                  const idx = tc.index ?? 0;
                  if (!toolCallsMap.has(idx)) {
                    toolCallsMap.set(idx, {
                      id: tc.id || `call_${Date.now()}_${idx}`,
                      name: tc.function?.name || '',
                      arguments: tc.function?.arguments || ''
                    });
                  } else {
                    const existing = toolCallsMap.get(idx);
                    if (tc.id) existing.id = tc.id;
                    if (tc.function?.name) {
                      if (!existing.name) {
                        existing.name = tc.function.name;
                      } else if (existing.name !== tc.function.name && !existing.name.endsWith(tc.function.name)) {
                        existing.name += tc.function.name;
                      }
                    }
                    if (tc.function?.arguments) {
                      existing.arguments += tc.function.arguments;
                    }
                  }
                }
              }
            };

            while (true) {
              const { done, value } = await reader.read();
              if (done) break;

              buffer += decoder.decode(value, { stream: true });
              const lines = buffer.split('\n');
              buffer = lines.pop() || '';

              for (const line of lines) {
                processOpenRouterSseLine(line);
              }
            }

            const orTail = (buffer + decoder.decode()).trim();
            if (orTail) {
              for (const line of orTail.split('\n')) {
                processOpenRouterSseLine(line);
              }
            }

            if (toolCallsMap.size === 0) {
              const reply = accumulatedText.trim() || lastAccumulatedText.trim() || 'He procesado tu consulta.';
              emitStatus('done', 'Listo');
              return { success: true, response: { role: 'assistant', content: reply } };
            }

            const toolCallsArray = Array.from(toolCallsMap.values()).map(tc => ({
              id: tc.id,
              type: 'function',
              function: { name: tc.name, arguments: tc.arguments }
            }));

            conversation.push({
              role: 'assistant',
              content: accumulatedText || null,
              tool_calls: toolCallsArray
            });

            for (const tc of toolCallsArray) {
              const fnName = normalizeToolName(tc.function?.name);
              const { args: fnArgs, parseError } = parseToolArguments(tc.function?.arguments);

              if (parseError) {
                conversation.push({
                  role: 'tool',
                  tool_call_id: tc.id,
                  name: fnName,
                  content: JSON.stringify({
                    success: false,
                    error: `Argumentos JSON inválidos o truncados (${parseError}). Divide la operación en lotes de máx. 20 elementos.`
                  })
                });
                continue;
              }

              emitStatus('streaming', `Ejecutando: ${fnName}...`);
              let resultMessage = '';
              try {
                resultMessage = await executePwaTool(fnName, fnArgs);
              } catch (e) {
                resultMessage = JSON.stringify({ error: e.message });
              }

              conversation.push({
                role: 'tool',
                tool_call_id: tc.id,
                name: fnName,
                content: resultMessage
              });
            }
          }

          emitStatus('done', 'Listo');
          return {
            success: true,
            response: { role: 'assistant', content: lastAccumulatedText.trim() || 'Acciones registradas correctamente.' }
          };
        } catch (err) {
          if (err.name === 'AbortError' || err.message?.includes('cancelada')) {
            emitStatus('cancelled', 'Cancelado por el usuario');
            return { success: false, cancelled: true, aborted: true };
          }
          const errorMsg = err.message || 'Error en la conexión con la IA';
          emitStatus('error', errorMsg);
          return { success: false, error: errorMsg };
        } finally {
          currentAbortController = null;
        }
      },

      async cancelChat() {
        if (currentAbortController) {
          currentAbortController.abort();
          currentAbortController = null;
        }
        return { success: true };
      },

      async analyzeImage(params = {}) {
        const { provider = 'gemini', apiKey, model, imageDataUrl, instructions = '' } = params;
        const cleanKey = (apiKey || '').trim();
        if (!cleanKey) {
          return { success: false, error: 'Configura tu Clave de API en Ajustes para analizar imágenes.' };
        }
        if (!imageDataUrl) {
          return { success: false, error: 'No se recibió una imagen válida.' };
        }
        try {
          const prompt = `Analiza con cuidado la imagen adjunta (afiche, documento, pizarra o horario pastoral).
Genera una nota estructurada en formato JSON estricto:
{
  "title": "Título conciso y representativo",
  "body": "Contenido completo en Markdown con fechas, acuerdos o detalles relevantes",
  "tags": ["etiqueta1", "etiqueta2"]
}
${instructions ? `Instrucciones adicionales: ${instructions}` : ''}
Responde ÚNICAMENTE con el objeto JSON válido.`;
          const rawContent = await callDirectTextAI({ provider, apiKey: cleanKey, model, imageDataUrl, prompt, temperature: 0.4 });
          const parsed = parseStrictJsonObject(rawContent);
          return {
            success: true,
            note: {
              title: parsed?.title || 'Nota desde imagen',
              body: parsed?.body || rawContent || '',
              tags: Array.isArray(parsed?.tags) ? parsed.tags : ['Desde imagen']
            }
          };
        } catch (err) {
          return { success: false, error: err.message };
        }
      },

      async generateEventAnnouncement({ eventData = {}, target = 'apoderados' } = {}) {
        try {
          const data = await PastoralWebAdapter.getData();
          const schoolName = data.settings?.schoolName || 'Colegio Católico';
          const pastorName = data.settings?.pastorName || 'Equipo Pastoral';
          const cloudSettings = data.settings?.cloud;

          if (cloudSettings && cloudSettings.apiKey) {
            try {
              const guidelines = {
                apoderados: 'Formato circular formal y cercana para familias y apoderados.',
                profesores: 'Formato aviso interno práctico para docentes y personal.',
                whatsapp: 'Mensaje claro con emojis moderados y viñetas para difusión en WhatsApp.'
              };
              const prompt = `Eres el Encargado de Pastoral de "${schoolName}". Redacta una convocatoria para:
- Evento: ${eventData.title || 'Encuentro Pastoral'}
- Categoría: ${eventData.category || 'Celebración'}
- Fecha: ${eventData.date || 'Próxima fecha'}
- Hora: ${eventData.time || 'Por confirmar'}
- Lugar: ${eventData.location || 'Colegio'}
${eventData.attendees ? `- Convocados: ${eventData.attendees}` : ''}
${eventData.description ? `- Detalles: ${eventData.description}` : ''}
Destinatario: ${target.toUpperCase()}. Estilo: ${guidelines[target] || guidelines.apoderados}.
Firma como "${pastorName} - Equipo Pastoral ${schoolName}". Responde solo con el texto final.`;
              const text = await callDirectTextAI({
                provider: cloudSettings.provider || 'gemini',
                apiKey: cloudSettings.apiKey,
                model: cloudSettings.model || 'gemini-2.5-flash',
                temperature: 0.65,
                prompt
              });
              if (text && text.trim()) {
                return { success: true, text: text.trim(), isAi: true };
              }
            } catch (_) {}
          }

          return {
            success: true,
            text: formatCircularFallback(eventData, target, schoolName, pastorName),
            isAi: false
          };
        } catch (err) {
          return { success: false, error: err.message };
        }
      },

      onStreamChunk(callback) {
        streamChunkListeners.add(callback);
        return () => streamChunkListeners.delete(callback);
      },

      onStreamStatus(callback) {
        streamStatusListeners.add(callback);
        return () => streamStatusListeners.delete(callback);
      },

      onDataUpdated(callback) {
        dataUpdatedListeners.add(callback);
        return () => dataUpdatedListeners.delete(callback);
      }
    },

    get cloud() {
      return global.pastoralFirebase || null;
    }
  };

  if (global) {
    global.pastoral = PastoralWebAdapter;
    global.__PastoralPwaInternals = {
      formatLocalDateYMD,
      normalizeYmdDate,
      normalizeSearchText,
      findEntity,
      buildLiturgicalScript,
      mergeLiturgicalScriptEdit,
      formatDailyGospelAndSaint,
      normalizePwaData,
      mergeBackupData,
      parseToolArguments,
      normalizeToolName,
      PWA_TOOLS,
      executePwaTool
    };
  }

  if (
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    typeof window !== 'undefined' &&
    (window.location.protocol === 'https:' || window.location.hostname === 'localhost')
  ) {
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!refreshing) {
        refreshing = true;
        window.location.reload();
      }
    });

    navigator.serviceWorker.addEventListener('message', (event) => {
      const msg = event && event.data;
      if (msg && msg.type === 'SW_UPDATE_READY') {
        emitPwaUpdateStatus({
          supported: true,
          status: 'downloaded',
          progress: 100,
          message: 'Nueva versión de la WebApp lista. Pulsa "Aplicar actualización" en Ajustes o recarga cuando termines.',
          checkedAt: new Date().toISOString()
        });
      }
    });

    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').then((reg) => {
        if (reg.waiting) {
          waitingServiceWorker = reg.waiting;
          emitPwaUpdateStatus({
            supported: true,
            status: 'downloaded',
            progress: 100,
            message: 'Nueva versión de la WebApp lista para aplicar.',
            checkedAt: new Date().toISOString()
          });
        }
        reg.update();
        reg.addEventListener('updatefound', () => {
          const newWorker = reg.installing;
          if (newWorker) {
            newWorker.addEventListener('statechange', () => {
              if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                waitingServiceWorker = newWorker;
                newWorker.postMessage({ action: 'skipWaiting' });
                emitPwaUpdateStatus({
                  supported: true,
                  status: 'downloaded',
                  progress: 100,
                  message: 'Nueva versión de la WebApp lista para aplicar.',
                  checkedAt: new Date().toISOString()
                });
              }
            });
          }
        });
      }).catch((err) => {
        console.warn('[Pastoral PWA] Error registrando Service Worker:', err);
      });
    });

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          navigator.serviceWorker.getRegistration().then((reg) => {
            if (reg) reg.update();
          });
        }
      });
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
