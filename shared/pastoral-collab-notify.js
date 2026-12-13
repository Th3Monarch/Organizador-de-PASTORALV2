/**
 * pastoral-collab-notify.js
 * Fase 4: Motor unificado de recordatorios (Desktop + PWA) y Colaboración Segura
 * en Workspaces (trazabilidad de autoría, detección de conflictos optimista y actividad reciente).
 */
(function (global) {
  'use strict';

  const NOTIFIED_STORE_KEY = 'pastoral_notified_reminders_v1';
  const MODULE_LABELS = {
    liturgicalScripts: 'Guión litúrgico',
    events: 'Evento',
    notes: 'Nota',
    tasks: 'Tarea',
    attendance: 'Asistencia',
    finance: 'Finanzas',
    songs: 'Canto',
    groups: 'Grupo',
    persons: 'Persona'
  };

  function toEpochMs(val) {
    if (!val) return 0;
    if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
    const parsed = Date.parse(String(val));
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function formatYmdLocal(date = new Date()) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function formatRelativeTimeEs(isoOrMs, nowMs = Date.now()) {
    const ts = toEpochMs(isoOrMs);
    if (!ts) return '';
    const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
    if (diffSec < 60) return 'hace unos segundos';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `hace ${diffMin} min`;
    const diffHours = Math.floor(diffMin / 60);
    if (diffHours < 24) return `hace ${diffHours} h`;
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays === 1) return 'ayer';
    if (diffDays < 7) return `hace ${diffDays} días`;
    try {
      return new Date(ts).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });
    } catch (_) {
      return new Date(ts).toISOString().slice(0, 10);
    }
  }

  // ========================================================
  // 1. NOTIFICACIONES Y RECORDATORIOS (DESKTOP + PWA)
  // ========================================================

  function getNotificationPermissionStatus(platform = global.__PASTORAL_PLATFORM__) {
    if (platform === 'desktop') {
      return {
        supported: true,
        permission: 'granted',
        label: 'Notificaciones nativas de escritorio activas'
      };
    }
    if (typeof global.Notification === 'undefined') {
      return {
        supported: false,
        permission: 'unsupported',
        label: 'Este navegador no soporta notificaciones del sistema'
      };
    }
    const perm = String(global.Notification.permission || 'default');
    const labels = {
      granted: 'Permiso concedido en este navegador / PWA',
      denied: 'Permiso bloqueado en el navegador (actívalo desde la configuración del sitio)',
      default: 'Permiso pendiente: pulsa «Activar notificaciones» para recibir recordatorios'
    };
    return {
      supported: true,
      permission: perm,
      label: labels[perm] || labels.default
    };
  }

  async function requestNotificationPermission(platform = global.__PASTORAL_PLATFORM__) {
    if (platform === 'desktop') {
      return getNotificationPermissionStatus('desktop');
    }
    if (typeof global.Notification === 'undefined' || typeof global.Notification.requestPermission !== 'function') {
      return getNotificationPermissionStatus(platform);
    }
    try {
      await global.Notification.requestPermission();
    } catch (_) {}
    return getNotificationPermissionStatus(platform);
  }

  function readNotifiedMap() {
    try {
      if (typeof global.localStorage === 'undefined') return {};
      const raw = global.localStorage.getItem(NOTIFIED_STORE_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      // Limpiar entradas antiguas (> 7 días)
      const cutoff = Date.now() - (7 * 24 * 60 * 60 * 1000);
      const clean = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (Number(v) > cutoff) clean[k] = Number(v);
      }
      return clean;
    } catch (_) {
      return {};
    }
  }

  function writeNotifiedMap(map) {
    try {
      if (typeof global.localStorage !== 'undefined') {
        global.localStorage.setItem(NOTIFIED_STORE_KEY, JSON.stringify(map || {}));
      }
    } catch (_) {}
  }

  function parseEventStartMs(event) {
    if (!event || !event.date) return 0;
    const m = String(event.date).trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (!m) return 0;
    const y = Number(m[1]);
    const mo = Number(m[2]) - 1;
    const d = Number(m[3]);
    let hh = 9;
    let mm = 0;
    if (event.time && typeof event.time === 'string') {
      const tm = event.time.trim().match(/^(\d{1,2}):(\d{2})/);
      if (tm) {
        hh = Math.min(23, Math.max(0, Number(tm[1])));
        mm = Math.min(59, Math.max(0, Number(tm[2])));
      }
    }
    return new Date(y, mo, d, hh, mm, 0, 0).getTime();
  }

  /**
   * Calcula recordatorios pendientes sin repetir los ya enviados en `notifiedMap`.
   * Cubre:
   * - Eventos que comienzan en los próximos 60 minutos (si tienen hora)
   * - Resumen de eventos del día (1 vez por día)
   * - Alertas previas de preparativos dentro de `reminderDaysBefore`
   */
  function computeDueReminders(events = [], { now = new Date(), reminderDaysBefore = 3, notifiedMap = {} } = {}) {
    const list = Array.isArray(events) ? events : [];
    const nowDate = now instanceof Date ? now : new Date(now);
    const nowMs = nowDate.getTime();
    const todayStr = formatYmdLocal(nowDate);
    const due = [];

    // 1. Eventos que empiezan dentro de los próximos 60 min (con hora explícita)
    for (const ev of list) {
      if (!ev || !ev.id || ev.date !== todayStr || !ev.time) continue;
      const startMs = parseEventStartMs(ev);
      const diffMin = Math.round((startMs - nowMs) / 60000);
      if (diffMin >= 0 && diffMin <= 60) {
        const key = `soon:${ev.id}:${todayStr}:${ev.time}`;
        if (!notifiedMap[key]) {
          due.push({
            key,
            title: `Próximo evento (${diffMin <= 1 ? 'ahora' : `en ${diffMin} min`})`,
            body: `${ev.title}${ev.location ? ` · ${ev.location}` : ''} (${ev.time})`
          });
        }
      }
    }

    // 2. Resumen diario de eventos de hoy
    const todayEvents = list.filter((ev) => ev && ev.date === todayStr);
    if (todayEvents.length > 0) {
      const dayKey = `today:${todayStr}`;
      if (!notifiedMap[dayKey]) {
        due.push({
          key: dayKey,
          title: 'Eventos para Hoy en Pastoral',
          body: `Tienes ${todayEvents.length} evento(s) hoy: ${todayEvents.map((e) => e.title).slice(0, 4).join(', ')}`
        });
      }
    }

    // 3. Preparativos próximos (días de anticipación)
    const daysAhead = Number.isFinite(Number(reminderDaysBefore)) ? Math.max(0, Math.min(60, Number(reminderDaysBefore))) : 3;
    if (daysAhead > 0) {
      const startTodayMs = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
      const upcoming = list.filter((ev) => {
        if (!ev || !ev.date || ev.date <= todayStr) return false;
        const m = String(ev.date).match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
        if (!m) return false;
        const evDayMs = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
        const deltaDays = Math.round((evDayMs - startTodayMs) / (24 * 60 * 60 * 1000));
        return deltaDays > 0 && deltaDays <= daysAhead;
      });
      if (upcoming.length > 0) {
        const prepKey = `prep:${todayStr}:${upcoming.map((e) => e.id).sort().join(',')}`;
        if (!notifiedMap[prepKey]) {
          due.push({
            key: prepKey,
            title: 'Preparativos Pastorales Próximos',
            body: `${upcoming.length} actividad(es) en los próximos ${daysAhead} día(s): ${upcoming.map((e) => `${e.title} (${e.date})`).slice(0, 3).join(', ')}`
          });
        }
      }
    }

    return due;
  }

  function createReminderScheduler({ getEvents, getSettings, notifyFn, intervalMs = 5 * 60 * 1000 } = {}) {
    let timerId = null;

    async function runCheck() {
      const settings = typeof getSettings === 'function' ? (getSettings() || {}) : {};
      if (settings.notifications === false) return [];
      const events = typeof getEvents === 'function' ? (getEvents() || []) : [];
      const notifiedMap = readNotifiedMap();
      const due = computeDueReminders(events, {
        now: new Date(),
        reminderDaysBefore: settings.reminderDaysBefore ?? 3,
        notifiedMap
      });
      if (due.length === 0) return [];
      const sent = [];
      for (const item of due) {
        try {
          if (typeof notifyFn === 'function') {
            await notifyFn({ title: item.title, body: item.body });
          }
          notifiedMap[item.key] = Date.now();
          sent.push(item);
        } catch (_) {}
      }
      writeNotifiedMap(notifiedMap);
      return sent;
    }

    function start() {
      stop();
      runCheck().catch(() => {});
      if (typeof setInterval === 'function' && intervalMs > 0) {
        timerId = setInterval(() => {
          runCheck().catch(() => {});
        }, intervalMs);
      }
    }

    function stop() {
      if (timerId) {
        clearInterval(timerId);
        timerId = null;
      }
    }

    return { start, stop, runCheck };
  }

  // ========================================================
  // 2. COLABORACIÓN EN WORKSPACES: AUTORÍA, CONFLICTOS, FEED
  // ========================================================

  function stampEditMetadata(item, { editorName = '', editorUid = '', nowIso = new Date().toISOString() } = {}) {
    if (!item || typeof item !== 'object') return item;
    const stamped = {
      ...item,
      updatedAt: nowIso
    };
    const cleanName = String(editorName || '').trim().slice(0, 120);
    const cleanUid = String(editorUid || '').trim().slice(0, 128);
    if (cleanName) stamped.updatedByName = cleanName;
    if (cleanUid) stamped.updatedByUid = cleanUid;
    return stamped;
  }

  function formatLastEditedLabel(item, nowMs = Date.now()) {
    if (!item || typeof item !== 'object') return '';
    const rel = formatRelativeTimeEs(item.updatedAt || item.createdAt, nowMs);
    const author = String(item.updatedByName || '').trim();
    if (author && rel) return `Última edición por ${author} · ${rel}`;
    if (author) return `Editado por ${author}`;
    if (rel) return `Actualizado ${rel}`;
    return '';
  }

  /**
   * Detecta si el elemento en el estado actual (actualizado por sincronización remota)
   * cambió después de que el usuario abrió el editor.
   */
  function detectRemoteConflict({ openedUpdatedAt, currentRemoteItem, localUid = '' } = {}) {
    if (!openedUpdatedAt || !currentRemoteItem || !currentRemoteItem.updatedAt) {
      return { hasConflict: false };
    }
    const openedMs = toEpochMs(openedUpdatedAt);
    const remoteMs = toEpochMs(currentRemoteItem.updatedAt);
    if (!openedMs || !remoteMs || remoteMs <= openedMs) {
      return { hasConflict: false };
    }
    // Si tiene el mismo UID explícito y diferencia < 2s, no es conflicto externo
    if (localUid && currentRemoteItem.updatedByUid && String(currentRemoteItem.updatedByUid) === String(localUid) && (remoteMs - openedMs) < 2000) {
      return { hasConflict: false };
    }
    return {
      hasConflict: true,
      remoteUpdatedAt: currentRemoteItem.updatedAt,
      remoteAuthor: currentRemoteItem.updatedByName || 'otro colaborador',
      remoteItem: currentRemoteItem
    };
  }

  function buildWorkspaceActivityFeed(state = {}, { limit = 12, nowMs = Date.now() } = {}) {
    const entries = [];
    const modules = Object.keys(MODULE_LABELS);
    for (const mod of modules) {
      const arr = Array.isArray(state?.[mod]) ? state[mod] : [];
      for (const item of arr) {
        if (!item || typeof item !== 'object') continue;
        const ts = toEpochMs(item.updatedAt || item.createdAt);
        if (!ts) continue;
        entries.push({
          module: mod,
          moduleLabel: MODULE_LABELS[mod],
          id: String(item.id || ''),
          title: String(item.title || item.name || item.activity || item.category || 'Sin título').slice(0, 120),
          updatedAt: new Date(ts).toISOString(),
          updatedMs: ts,
          updatedByName: String(item.updatedByName || '').trim(),
          timeAgo: formatRelativeTimeEs(ts, nowMs)
        });
      }
    }
    entries.sort((a, b) => b.updatedMs - a.updatedMs);
    return entries.slice(0, Math.max(1, Number(limit) || 12));
  }

  const PastoralCollabNotify = {
    NOTIFIED_STORE_KEY,
    MODULE_LABELS,
    formatRelativeTimeEs,
    getNotificationPermissionStatus,
    requestNotificationPermission,
    computeDueReminders,
    createReminderScheduler,
    stampEditMetadata,
    formatLastEditedLabel,
    detectRemoteConflict,
    buildWorkspaceActivityFeed
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PastoralCollabNotify;
  }
  if (global) {
    global.PastoralCollabNotify = PastoralCollabNotify;
  }
})(typeof window !== 'undefined' ? window : globalThis);
