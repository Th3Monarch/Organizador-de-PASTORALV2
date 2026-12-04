/**
 * pastoral-exports.js
 * Módulo unificado de exportación iCalendar (.ics RFC 5545) y generación de documentos
 * imprimibles / PDF para Organizador de Pastoral (Escritorio Electron y Web/PWA).
 *
 * Autor: Manuel Guia
 */

(function (global) {
  'use strict';

  const CHORD_TOKEN_RE = /^([A-G]|Do|Re|Mi|Fa|Sol|La|Si)[b#]?(?:(?:maj|min|dim|aug|sus[24]?|add[0-9]+|[mM]|[0-9]+|[b#][59])*)(?:\/([A-G]|Do|Re|Mi|Fa|Sol|La|Si)[b#]?)?$/i;
  const SECTION_LINE_RE = /^\s*\[([^\]]+)\]\s*$/;
  const INLINE_BRACKET_RE = /\[([^\]]+)\]/g;

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function nl2br(str) {
    return escapeHtml(str).replace(/\r\n|\r|\n/g, '<br>');
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function sanitizePdfFilename(prefix, rawTitle, fallback = 'documento') {
    const normalized = String(rawTitle || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 60);
    return `${prefix || ''}${normalized || fallback}.pdf`;
  }

  function stripSongChordsFallback(text) {
    if (!text || typeof text !== 'string') return '';
    return text
      .split(/\r?\n/)
      .map(line => {
        const sec = line.match(SECTION_LINE_RE);
        if (sec) return `[${sec[1].trim()}]`;
        return line
          .replace(INLINE_BRACKET_RE, (full, inner) => {
            const clean = inner.trim();
            return CHORD_TOKEN_RE.test(clean) ? '' : full;
          })
          .replace(/\s{2,}/g, ' ')
          .trimEnd();
      })
      .join('\n');
  }

  function getStripChordsFn(customFn) {
    if (typeof customFn === 'function') return customFn;
    if (global && global.PastoralProjector && typeof global.PastoralProjector.stripSongChords === 'function') {
      return global.PastoralProjector.stripSongChords;
    }
    return stripSongChordsFallback;
  }

  // =========================================================================
  // 1. EXPORTACIÓN iCALENDAR (.ics RFC 5545)
  // =========================================================================

  function parseIsoYmdStrict(rawDate) {
    if (!rawDate) return null;
    const str = String(rawDate).trim();
    let m = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/);
    if (!m) m = str.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (!m) return null;

    const year = parseInt(m[1], 10);
    const month = parseInt(m[2], 10);
    const day = parseInt(m[3], 10);
    if (year < 1900 || year > 2199 || month < 1 || month > 12 || day < 1 || day > 31) {
      return null;
    }

    const dt = new Date(Date.UTC(year, month - 1, day));
    if (
      dt.getUTCFullYear() !== year ||
      dt.getUTCMonth() !== month - 1 ||
      dt.getUTCDate() !== day
    ) {
      return null;
    }

    return {
      year,
      month,
      day,
      compact: `${year}${pad2(month)}${pad2(day)}`
    };
  }

  function addDaysToYmd(ymd, days) {
    const dt = new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day + (days || 0)));
    const year = dt.getUTCFullYear();
    const month = dt.getUTCMonth() + 1;
    const day = dt.getUTCDate();
    return {
      year,
      month,
      day,
      compact: `${year}${pad2(month)}${pad2(day)}`
    };
  }

  function parseTimeHmStrict(rawTime) {
    if (!rawTime || typeof rawTime !== 'string') return null;
    const m = rawTime.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (!m) return null;
    const hh = parseInt(m[1], 10);
    const mm = parseInt(m[2], 10);
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
    return { hh, mm };
  }

  function escapeIcs(str) {
    if (str == null) return '';
    return String(str)
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/\\/g, '\\\\')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,')
      .replace(/\n/g, '\\n');
  }

  function utf8CodePointBytes(cp) {
    if (cp <= 0x7f) return 1;
    if (cp <= 0x7ff) return 2;
    if (cp <= 0xffff) return 3;
    return 4;
  }

  /**
   * Plegado de líneas según RFC 5545 sección 3.1: máximo 75 octetos UTF-8 por línea física,
   * sin cortar secuencias multibyte ni pares sustitutos Unicode.
   */
  function foldIcsLine(line) {
    const str = String(line == null ? '' : line);
    if (!str) return '';
    const out = [];
    let current = '';
    let currentBytes = 0;

    for (const ch of str) {
      const cp = ch.codePointAt(0);
      const chBytes = utf8CodePointBytes(cp);
      if (currentBytes + chBytes > 75 && current.length > 0) {
        out.push(current);
        current = ' ' + ch;
        currentBytes = 1 + chBytes;
      } else {
        current += ch;
        currentBytes += chBytes;
      }
    }

    if (current.length > 0) out.push(current);
    return out.join('\r\n');
  }

  function sanitizeIcsUid(rawId, idx) {
    const cleaned = String(rawId || '')
      .trim()
      .replace(/[^a-zA-Z0-9._-]+/g, '_')
      .replace(/^_+|_+$/g, '');
    return cleaned || `ev_${idx + 1}`;
  }

  function isValidTimeZone(tzid) {
    if (!tzid || typeof tzid !== 'string' || !tzid.trim()) return false;
    if (typeof Intl === 'undefined' || typeof Intl.DateTimeFormat !== 'function') return false;
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tzid.trim() });
      return true;
    } catch (_) {
      return false;
    }
  }

  function createTzPartsFormatter(tzid) {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: tzid,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23'
    });
  }

  function getTzOffsetMinutes(utcMs, dtf) {
    const parts = dtf.formatToParts(new Date(utcMs));
    const map = {};
    for (let i = 0; i < parts.length; i++) {
      map[parts[i].type] = parts[i].value;
    }
    const y = parseInt(map.year, 10);
    const m = parseInt(map.month, 10);
    const d = parseInt(map.day, 10);
    const hh = parseInt(map.hour, 10) % 24;
    const mm = parseInt(map.minute, 10);
    const ss = parseInt(map.second, 10);
    const asUtc = Date.UTC(y, m - 1, d, hh, mm, ss);
    return Math.round((asUtc - utcMs) / 60000);
  }

  function formatUtcOffset(offsetMinutes) {
    const sign = offsetMinutes >= 0 ? '+' : '-';
    const abs = Math.abs(Math.round(offsetMinutes));
    return `${sign}${pad2(Math.floor(abs / 60))}${pad2(abs % 60)}`;
  }

  function getTzShortName(utcMs, tzid) {
    try {
      const dtf = new Intl.DateTimeFormat('en-US', { timeZone: tzid, timeZoneName: 'short' });
      const parts = dtf.formatToParts(new Date(utcMs));
      const found = parts.find(p => p.type === 'timeZoneName');
      return found && found.value ? found.value.replace(/[^A-Za-z0-9_+-]/g, '') : '';
    } catch (_) {
      return '';
    }
  }

  function formatUtcCompact(utcMs) {
    const dt = new Date(utcMs);
    return (
      `${dt.getUTCFullYear()}${pad2(dt.getUTCMonth() + 1)}${pad2(dt.getUTCDate())}` +
      `T${pad2(dt.getUTCHours())}${pad2(dt.getUTCMinutes())}${pad2(dt.getUTCSeconds())}Z`
    );
  }

  function formatLocalFromUtcAndOffset(utcMs, offsetMinutes) {
    const dt = new Date(utcMs + offsetMinutes * 60000);
    return (
      `${dt.getUTCFullYear()}${pad2(dt.getUTCMonth() + 1)}${pad2(dt.getUTCDate())}` +
      `T${pad2(dt.getUTCHours())}${pad2(dt.getUTCMinutes())}${pad2(dt.getUTCSeconds())}`
    );
  }

  function localDateTimeToUtcCompact(ymd, hh, mm, ss, dtf) {
    const guess = Date.UTC(ymd.year, ymd.month - 1, ymd.day, hh, mm, ss);
    const off1 = getTzOffsetMinutes(guess, dtf);
    const pass1 = guess - off1 * 60000;
    const off2 = getTzOffsetMinutes(pass1, dtf);
    return formatUtcCompact(guess - off2 * 60000);
  }

  function findDstTransitionsForYear(year, tzid, dtf) {
    const transitions = [];
    const startMs = Date.UTC(year, 0, 1, 0, 0, 0);
    const endMs = Date.UTC(year + 1, 0, 1, 0, 0, 0);
    const stepMs = 12 * 3600 * 1000;

    let prevMs = startMs;
    let prevOff = getTzOffsetMinutes(prevMs, dtf);

    for (let t = startMs + stepMs; t <= endMs; t += stepMs) {
      const currOff = getTzOffsetMinutes(t, dtf);
      if (currOff !== prevOff) {
        let lo = prevMs;
        let hi = t;
        while (hi - lo > 60000) {
          const mid = lo + Math.floor((hi - lo) / 120000) * 60000;
          if (mid === lo) break;
          if (getTzOffsetMinutes(mid, dtf) === prevOff) {
            lo = mid;
          } else {
            hi = mid;
          }
        }
        const kind = currOff > prevOff ? 'DAYLIGHT' : 'STANDARD';
        transitions.push({
          kind,
          dtstartLocal: formatLocalFromUtcAndOffset(hi, prevOff),
          offsetFrom: formatUtcOffset(prevOff),
          offsetTo: formatUtcOffset(currOff),
          tzName: getTzShortName(hi + 3600000, tzid)
        });
        prevOff = currOff;
      }
      prevMs = t;
    }

    return transitions;
  }

  function buildVtimezoneLines(tzid, years, dtf) {
    const uniqueYears = Array.from(new Set(years && years.length ? years : [new Date().getFullYear()])).sort((a, b) => a - b);
    const allTransitions = [];
    uniqueYears.forEach(yr => {
      findDstTransitionsForYear(yr, tzid, dtf).forEach(tr => allTransitions.push(tr));
    });

    const out = ['BEGIN:VTIMEZONE', `TZID:${tzid}`];
    if (allTransitions.length === 0) {
      const sampleMs = Date.UTC(uniqueYears[0], 0, 1, 12, 0, 0);
      const offsetStr = formatUtcOffset(getTzOffsetMinutes(sampleMs, dtf));
      const tzName = getTzShortName(sampleMs, tzid);
      out.push('BEGIN:STANDARD');
      out.push('DTSTART:19700101T000000');
      out.push(`TZOFFSETFROM:${offsetStr}`);
      out.push(`TZOFFSETTO:${offsetStr}`);
      if (tzName) out.push(`TZNAME:${tzName}`);
      out.push('END:STANDARD');
    } else {
      allTransitions.forEach(tr => {
        out.push(`BEGIN:${tr.kind}`);
        out.push(`DTSTART:${tr.dtstartLocal}`);
        out.push(`TZOFFSETFROM:${tr.offsetFrom}`);
        out.push(`TZOFFSETTO:${tr.offsetTo}`);
        if (tr.tzName) out.push(`TZNAME:${tr.tzName}`);
        out.push(`END:${tr.kind}`);
      });
    }
    out.push('END:VTIMEZONE');
    return out;
  }

  function buildIcsResult(events = [], options = {}) {
    const list = Array.isArray(events) ? events : [];
    const prodId = options.prodId || '-//Organizador Pastoral//ES';
    const calName = options.calName || (options.schoolName ? `${options.schoolName} - Pastoral` : 'Calendario Pastoral');
    const dtStamp = options.dtStamp || new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    const defaultDurationMin = Number(options.defaultDurationMinutes) > 0
      ? Number(options.defaultDurationMinutes)
      : 60;
    const tzid = (typeof options.tzid === 'string' && isValidTimeZone(options.tzid))
      ? options.tzid.trim()
      : '';
    const tzDtf = tzid ? createTzPartsFormatter(tzid) : null;

    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      `PRODID:${escapeIcs(prodId)}`,
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      `X-WR-CALNAME:${escapeIcs(calName)}`
    ];

    if (tzid && tzDtf) {
      const timedYears = [];
      list.forEach(e => {
        if (!e || typeof e !== 'object') return;
        const ymd = parseIsoYmdStrict(e.date);
        if (ymd && parseTimeHmStrict(e.time)) timedYears.push(ymd.year);
      });
      buildVtimezoneLines(tzid, timedYears, tzDtf).forEach(l => lines.push(l));
    }

    const rruleFreqMap = {
      daily: 'DAILY',
      weekly: 'WEEKLY',
      monthly: 'MONTHLY',
      yearly: 'YEARLY'
    };

    let exportedCount = 0;
    let skippedCount = 0;

    list.forEach((e, idx) => {
      if (!e || typeof e !== 'object') {
        skippedCount++;
        return;
      }

      const startYmd = parseIsoYmdStrict(e.date);
      if (!startYmd) {
        skippedCount++;
        return;
      }

      exportedCount++;
      lines.push('BEGIN:VEVENT');
      lines.push(`UID:${sanitizeIcsUid(e.id, idx)}@pastoral`);
      lines.push(`DTSTAMP:${dtStamp}`);
      lines.push(`SUMMARY:${escapeIcs(e.title || 'Evento Pastoral')}`);

      const startTime = parseTimeHmStrict(e.time);
      let isAllDay = false;

      if (startTime) {
        const startMin = startTime.hh * 60 + startTime.mm;
        const explicitEnd = parseTimeHmStrict(e.endTime);
        let endTotalMin;
        if (explicitEnd) {
          const explicitMin = explicitEnd.hh * 60 + explicitEnd.mm;
          endTotalMin = explicitMin <= startMin ? explicitMin + 1440 : explicitMin;
        } else {
          endTotalMin = startMin + defaultDurationMin;
        }

        const dayOffset = Math.floor(endTotalMin / 1440);
        const endRem = endTotalMin % 1440;
        const endHh = Math.floor(endRem / 60);
        const endMm = endRem % 60;
        const endYmd = dayOffset > 0 ? addDaysToYmd(startYmd, dayOffset) : startYmd;

        const startStamp = `${startYmd.compact}T${pad2(startTime.hh)}${pad2(startTime.mm)}00`;
        const endStamp = `${endYmd.compact}T${pad2(endHh)}${pad2(endMm)}00`;
        if (tzid) {
          lines.push(`DTSTART;TZID=${tzid}:${startStamp}`);
          lines.push(`DTEND;TZID=${tzid}:${endStamp}`);
        } else {
          lines.push(`DTSTART:${startStamp}`);
          lines.push(`DTEND:${endStamp}`);
        }
      } else {
        isAllDay = true;
        const nextYmd = addDaysToYmd(startYmd, 1);
        lines.push(`DTSTART;VALUE=DATE:${startYmd.compact}`);
        lines.push(`DTEND;VALUE=DATE:${nextYmd.compact}`);
      }

      if (e.category && String(e.category).trim()) {
        lines.push(`CATEGORIES:${escapeIcs(String(e.category).trim())}`);
      }
      if (e.location && String(e.location).trim()) {
        lines.push(`LOCATION:${escapeIcs(String(e.location).trim())}`);
      }

      const descParts = [];
      if (e.description && String(e.description).trim()) {
        descParts.push(String(e.description).trim());
      }
      if (e.attendees && String(e.attendees).trim()) {
        descParts.push(`Destinatarios: ${String(e.attendees).trim()}`);
      }
      if (Array.isArray(e.checklist) && e.checklist.length > 0) {
        const checklistLines = e.checklist
          .filter(it => it && (it.text || it.label))
          .map(it => `[${it.done || it.completed ? 'x' : ' '}] ${String(it.text || it.label).trim()}`);
        if (checklistLines.length > 0) {
          descParts.push(`Checklist de preparación:\n${checklistLines.join('\n')}`);
        }
      }
      if (descParts.length > 0) {
        lines.push(`DESCRIPTION:${escapeIcs(descParts.join('\n\n'))}`);
      }

      const repeatKey = String(e.repeat || '').trim().toLowerCase();
      const freq = rruleFreqMap[repeatKey];
      if (freq) {
        let rrule = `RRULE:FREQ=${freq}`;
        if (e.repeatUntil) {
          const untilYmd = parseIsoYmdStrict(e.repeatUntil);
          if (untilYmd && untilYmd.compact >= startYmd.compact) {
            // RFC 5545 §3.3.10: con TZID, UNTIL debe ir en UTC con sufijo Z; en flotante, local sin Z
            if (isAllDay) {
              rrule += `;UNTIL=${untilYmd.compact}`;
            } else if (tzid && tzDtf) {
              rrule += `;UNTIL=${localDateTimeToUtcCompact(untilYmd, 23, 59, 59, tzDtf)}`;
            } else {
              rrule += `;UNTIL=${untilYmd.compact}T235959`;
            }
          }
        }
        lines.push(rrule);
      }

      lines.push('END:VEVENT');
    });

    lines.push('END:VCALENDAR');

    const ics = lines.map(foldIcsLine).join('\r\n') + '\r\n';
    return { ics, exportedCount, skippedCount };
  }

  function buildIcsCalendar(events = [], options = {}) {
    return buildIcsResult(events, options).ics;
  }

  // =========================================================================
  // 2. PLANTILLAS HTML PARA IMPRESIÓN / EXPORTACIÓN PDF (ANCHO COMPLETO A4)
  // =========================================================================

  function buildPrayerPrintHtml(prayer, options = {}) {
    const p = prayer || {};
    const schoolName = options.schoolName || 'Colegio Católico';
    const clean = typeof options.cleanTextFn === 'function' ? options.cleanTextFn : (s => String(s || ''));
    const dateFormatted = options.dateFormatted || new Date().toLocaleDateString('es-ES', {
      weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
    });

    const reflectionParas = String(p.reflection || '')
      .split(/\r?\n\s*\r?\n/)
      .filter(para => para.trim())
      .map(para => `<p class="print-paragraph">${nl2br(clean(para.trim()))}</p>`)
      .join('');

    const petitions = Array.isArray(p.petitions) ? p.petitions.filter(Boolean) : [];

    return `
      <div class="print-doc print-doc--serif">
        <header class="print-doc-header print-doc-header--center">
          <div class="print-doc-kicker">${escapeHtml(schoolName)} &bull; Pastoral Escolar</div>
          <h1 class="print-doc-title">${escapeHtml(clean(p.title || 'Oración de la Mañana'))}</h1>
          <p class="print-doc-subtitle">${escapeHtml(dateFormatted)}</p>
        </header>

        <p class="print-prayer-sign">
          ${escapeHtml(clean(p.signOfCross || 'En el nombre del Padre, y del Hijo y del Espíritu Santo. Amén.'))}
        </p>

        ${p.gospelEcho ? `
          <blockquote class="print-callout print-callout--blue">
            &laquo;${nl2br(clean(p.gospelEcho))}&raquo;
          </blockquote>
        ` : ''}

        <section class="print-prayer-body">
          ${reflectionParas}
        </section>

        ${petitions.length > 0 ? `
          <section class="print-callout print-callout--amber">
            <h4 class="print-section-subtitle">Peticiones de nuestra comunidad</h4>
            <ul class="print-list">
              ${petitions.map(pet => `<li>${escapeHtml(clean(pet))} (<em>R: Te lo pedimos, Señor</em>)</li>`).join('')}
            </ul>
          </section>
        ` : ''}

        <p class="print-prayer-closing">
          ${nl2br(clean(p.closing || 'Padre Nuestro... Amén.'))}
        </p>
      </div>
    `;
  }

  function renderMarkdownSafe(body, options = {}) {
    const mdRenderer = options.renderMarkdown || (global && global.renderMarkdown);
    if (typeof mdRenderer === 'function') {
      return mdRenderer(body || '', { interactiveCheckboxes: false });
    }
    return `<p>${nl2br(body || '')}</p>`;
  }

  function buildNotePrintHtml(note, options = {}) {
    const n = note || {};
    const schoolName = options.schoolName || 'Pastoral Escolar';
    const rawDate = n.updatedAt || n.createdAt || '';
    const datePart = String(rawDate).includes('T') ? String(rawDate).split('T')[0] : String(rawDate);
    const tags = Array.isArray(n.tags) ? n.tags.filter(Boolean) : [];

    return `
      <div class="print-doc print-doc--sans">
        <header class="print-doc-header">
          <div class="print-doc-kicker">${escapeHtml(schoolName)} &bull; Nota Pastoral</div>
          <h1 class="print-doc-title">${escapeHtml(n.title || 'Sin título')}</h1>
          <div class="print-doc-meta">
            ${datePart ? `<span>Fecha: ${escapeHtml(datePart)}</span>` : ''}
            ${tags.length ? `<span>${datePart ? ' &bull; ' : ''}Etiquetas: ${tags.map(t => escapeHtml(t)).join(', ')}</span>` : ''}
          </div>
        </header>

        <div class="note-markdown-view markdown-body print-markdown-body">
          ${renderMarkdownSafe(n.body, options)}
        </div>

        <footer class="print-doc-footer">
          ${escapeHtml(schoolName)} &bull; Organizador Pastoral Escolar
        </footer>
      </div>
    `;
  }

  function buildAllNotesPrintHtml(notes = [], options = {}) {
    const list = Array.isArray(notes) ? notes : [];
    const schoolName = options.schoolName || 'Pastoral Escolar';
    const dateFormatted = options.dateFormatted || new Date().toLocaleDateString('es-ES');

    return `
      <div class="print-doc print-doc--sans">
        <header class="print-doc-header">
          <div class="print-doc-kicker">${escapeHtml(schoolName)} &bull; Registro Pastoral</div>
          <h1 class="print-doc-title">Registro de Ideas y Notas</h1>
          <div class="print-doc-meta">Generado el ${escapeHtml(dateFormatted)} &bull; ${list.length} ${list.length === 1 ? 'nota' : 'notas'}</div>
        </header>

        <div class="print-notes-stack">
          ${list.length === 0 ? '<p class="print-empty">No hay notas registradas para exportar.</p>' : list.map(n => {
            const tags = Array.isArray(n.tags) ? n.tags.filter(Boolean) : [];
            const rawDate = n.updatedAt || n.createdAt || '';
            const datePart = String(rawDate).includes('T') ? String(rawDate).split('T')[0] : String(rawDate);
            return `
              <article class="print-note-card">
                <div class="print-note-card-header">
                  <h3 class="print-note-card-title">${escapeHtml(n.title || 'Nota sin título')}</h3>
                  <div class="print-note-card-meta">
                    ${tags.length ? `<span class="print-note-tags">${tags.map(t => escapeHtml(t)).join(' &bull; ')}</span>` : ''}
                    ${datePart ? `<span>${tags.length ? ' &bull; ' : ''}${escapeHtml(datePart)}</span>` : ''}
                  </div>
                </div>
                <div class="note-markdown-view markdown-body print-markdown-body">
                  ${renderMarkdownSafe(n.body, options)}
                </div>
              </article>
            `;
          }).join('')}
        </div>
      </div>
    `;
  }

  function buildCalendarPrintHtml(events = [], options = {}) {
    const list = Array.isArray(events) ? events : [];
    const schoolName = options.schoolName || 'Pastoral Escolar';
    const dateFormatted = options.dateFormatted || new Date().toLocaleDateString('es-ES');

    const sorted = [...list].sort((a, b) => {
      const cmp = String(a?.date || '').localeCompare(String(b?.date || ''));
      if (cmp !== 0) return cmp;
      return String(a?.time || '').localeCompare(String(b?.time || ''));
    });

    return `
      <div class="print-doc print-doc--sans">
        <header class="print-doc-header">
          <div class="print-doc-kicker">${escapeHtml(schoolName)} &bull; Agenda Pastoral</div>
          <h1 class="print-doc-title">Calendario de Actividades</h1>
          <div class="print-doc-meta">Impreso el ${escapeHtml(dateFormatted)} &bull; ${sorted.length} ${sorted.length === 1 ? 'evento' : 'eventos'}</div>
        </header>

        <table class="print-table">
          <thead>
            <tr>
              <th style="width:15%;">Fecha / Hora</th>
              <th style="width:24%;">Evento</th>
              <th style="width:13%;">Categoría</th>
              <th style="width:16%;">Lugar</th>
              <th style="width:32%;">Descripción y Detalles</th>
            </tr>
          </thead>
          <tbody>
            ${sorted.length === 0 ? `
              <tr>
                <td colspan="5" class="print-empty">No hay eventos programados en el calendario.</td>
              </tr>
            ` : sorted.map(e => {
              const checklist = Array.isArray(e.checklist) ? e.checklist : [];
              const doneCount = checklist.filter(c => c && (c.done || c.completed)).length;
              const repeatLabel = e.repeat === 'weekly'
                ? `Semanal${e.repeatUntil ? ` (hasta ${e.repeatUntil})` : ''}`
                : (e.repeat === 'monthly' ? `Mensual${e.repeatUntil ? ` (hasta ${e.repeatUntil})` : ''}` : '');

              return `
                <tr>
                  <td>
                    <div class="print-cell-strong">${escapeHtml(e.date || '')}</div>
                    ${e.time ? `<div class="print-cell-sub">${escapeHtml(e.time)}</div>` : ''}
                  </td>
                  <td>
                    <div class="print-cell-strong">${escapeHtml(e.title || '')}</div>
                    ${e.attendees ? `<div class="print-cell-sub">Convocados: ${escapeHtml(e.attendees)}</div>` : ''}
                    ${repeatLabel ? `<div class="print-cell-sub">Repetición: ${escapeHtml(repeatLabel)}</div>` : ''}
                  </td>
                  <td>${escapeHtml(e.category || '')}</td>
                  <td>${escapeHtml(e.location || '')}</td>
                  <td>
                    ${e.description ? `<div>${nl2br(e.description)}</div>` : ''}
                    ${checklist.length > 0 ? `<div class="print-cell-sub">Checklist: ${doneCount}/${checklist.length} completadas</div>` : ''}
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  function buildCommunityPrintHtml(groups = [], persons = [], options = {}) {
    const groupList = Array.isArray(groups) ? groups : [];
    const personList = Array.isArray(persons) ? persons : [];
    const schoolName = options.schoolName || 'Pastoral Escolar';
    const dateFormatted = options.dateFormatted || new Date().toLocaleDateString('es-ES');

    return `
      <div class="print-doc print-doc--sans">
        <header class="print-doc-header">
          <div class="print-doc-kicker">${escapeHtml(schoolName)} &bull; Comunidad y Agentes</div>
          <h1 class="print-doc-title">Directorio de Comunidad Pastoral</h1>
          <div class="print-doc-meta">Impreso el ${escapeHtml(dateFormatted)} &bull; ${groupList.length} grupos &bull; ${personList.length} personas</div>
        </header>

        <h2 class="print-section-heading">Grupos Pastorales</h2>
        ${groupList.length === 0 ? '<p class="print-empty">No hay grupos pastorales registrados.</p>' : `
          <ul class="print-list">
            ${groupList.map(g => `
              <li>
                <strong>${escapeHtml(g.name || 'Grupo')}</strong>
                (Coordinador: ${escapeHtml(g.leader || 'Sin asignar')})
                ${g.meetingSchedule ? ` &bull; <em>Horario: ${escapeHtml(g.meetingSchedule)}</em>` : ''}
                ${g.members ? ` &bull; Integrantes: ${escapeHtml(g.members)}` : ''}
                ${g.description ? `<br><span class="print-cell-sub">${nl2br(g.description)}</span>` : ''}
              </li>
            `).join('')}
          </ul>
        `}

        <h2 class="print-section-heading">Personas y Agentes</h2>
        <table class="print-table">
          <thead>
            <tr>
              <th style="width:20%;">Nombre</th>
              <th style="width:15%;">Rol</th>
              <th style="width:15%;">Grupo</th>
              <th style="width:20%;">Contacto</th>
              <th style="width:30%;">Sacramentos / Notas</th>
            </tr>
          </thead>
          <tbody>
            ${personList.length === 0 ? `
              <tr><td colspan="5" class="print-empty">No hay personas registradas en el directorio.</td></tr>
            ` : personList.map(p => {
              const sacraments = Array.isArray(p.sacraments) ? p.sacraments.filter(Boolean) : [];
              return `
                <tr>
                  <td class="print-cell-strong">${escapeHtml(p.name || '')}</td>
                  <td>${escapeHtml(p.role || '')}</td>
                  <td>${escapeHtml(p.group || '')}</td>
                  <td>${escapeHtml(p.contact || '')}</td>
                  <td>
                    ${sacraments.length ? `<div><strong>Sacramentos:</strong> ${sacraments.map(s => escapeHtml(s)).join(', ')}</div>` : ''}
                    ${p.notes ? `<div class="print-cell-sub">${nl2br(p.notes)}</div>` : ''}
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  function buildLiturgicalScriptPrintHtml(script, options = {}) {
    const s = script || {};
    const schoolName = options.schoolName || 'Colegio Católico';

    const labeledBlock = (label, value, isSong = false) => {
      if (!value || !String(value).trim()) return '';
      if (isSong) {
        return `<p class="print-script-row"><em class="print-script-label">${escapeHtml(label)}:</em> <strong>${escapeHtml(value)}</strong></p>`;
      }
      return `<p class="print-script-row"><em class="print-script-label">${escapeHtml(label)}:</em><br>${nl2br(value)}</p>`;
    };

    const metaParts = [
      s.date ? `Fecha: ${escapeHtml(s.date)}` : '',
      s.course ? `Curso: ${escapeHtml(s.course)}` : '',
      s.celebrant ? `Celebrante: ${escapeHtml(s.celebrant)}` : ''
    ].filter(Boolean);

    const petitions = Array.isArray(s.petitions) ? s.petitions : [];
    const offerings = Array.isArray(s.offertory?.offerings) ? s.offertory.offerings : [];

    return `
      <div class="print-doc print-doc--serif print-doc--liturgy">
        <header class="print-doc-header print-doc-header--center print-doc-header--crimson">
          <div class="print-doc-kicker print-doc-kicker--crimson">${escapeHtml(schoolName)} &bull; Pastoral Litúrgica</div>
          <h1 class="print-doc-title">${escapeHtml(s.title || 'Guión Litúrgico')}</h1>
          ${metaParts.length ? `<p class="print-doc-subtitle">${metaParts.join(' &bull; ')}</p>` : ''}
          ${s.theme ? `<p class="print-script-theme">&laquo;${escapeHtml(s.theme)}&raquo;</p>` : ''}
        </header>

        <h3 class="print-liturgy-heading">I. Ritos Iniciales</h3>
        ${labeledBlock('Monición de Entrada (Monitor)', s.initialRites?.entranceCommentary)}
        ${labeledBlock('Canto de Entrada', s.initialRites?.entranceSong, true)}
        ${labeledBlock('Acto Penitencial', s.initialRites?.penitentialAct)}

        <h3 class="print-liturgy-heading">II. Liturgia de la Palabra</h3>
        ${labeledBlock('Monición a las Lecturas', s.wordLiturgy?.wordCommentary)}
        ${labeledBlock('Primera Lectura', s.wordLiturgy?.firstReading)}
        ${labeledBlock('Salmo Responsorial', s.wordLiturgy?.psalm)}
        ${labeledBlock('Santo Evangelio', s.wordLiturgy?.gospel)}
        ${labeledBlock('Guía de Homilía / Puntos Clave', s.wordLiturgy?.homilyNotes)}

        <h3 class="print-liturgy-heading">III. Oración Universal (Peticiones)</h3>
        ${petitions.length > 0 ? `
          <ol class="print-list">
            ${petitions.map(p => `
              <li>
                ${nl2br(p.intention || p.text || '')}<br>
                <strong class="print-script-label">R: ${escapeHtml(p.response || 'Te lo pedimos, Señor.')}</strong>
              </li>
            `).join('')}
          </ol>
        ` : '<p class="print-empty">No hay peticiones registradas.</p>'}

        <h3 class="print-liturgy-heading">IV. Presentación de Dones y Ofrendas</h3>
        ${labeledBlock('Monición de Ofrendas', s.offertory?.offertoryCommentary)}
        ${offerings.length > 0 ? `
          <ul class="print-list">
            ${offerings.map(o => `<li><strong>${escapeHtml(o.item || '')}:</strong> ${nl2br(o.meaning || '')}</li>`).join('')}
          </ul>
        ` : ''}
        ${labeledBlock('Canto de Ofertorio', s.offertory?.offertorySong, true)}

        <h3 class="print-liturgy-heading">V. Rito de Comunión y Envío</h3>
        ${labeledBlock('Monición de Comunión', s.communion?.communionCommentary)}
        ${labeledBlock('Canto de Comunión', s.communion?.communionSong, true)}
        ${labeledBlock('Acción de Gracias', s.concludingRites?.thanksgivingPrayer)}
        ${labeledBlock('Canto de Salida', s.concludingRites?.recessionalSong, true)}
      </div>
    `;
  }

  function buildSongSheetPrintHtml(song, options = {}) {
    const sg = song || {};
    const schoolName = options.schoolName || 'Colegio Católico';
    const withChords = options.withChords !== false;
    const keyDisplay = options.keyDisplay || sg.key || 'C';
    const stripChords = getStripChordsFn(options.stripChordsFn);

    let sheetContentHtml = '';
    const parsed = options.parsed;

    if (parsed && Array.isArray(parsed.sections)) {
      sheetContentHtml = parsed.sections.map(sec => {
        const isChorus = sec.type === 'chorus';
        const labelText = sec.label ? `[${escapeHtml(sec.label)}]` : '';

        const linesHtml = (sec.lines || []).map(ln => {
          if (ln.type === 'empty') return '<div class="print-song-spacer"></div>';
          if (withChords) {
            return `
              <div class="print-song-chord-row">
                ${(ln.tokens || []).map(tok => `
                  <span class="print-song-token">
                    <span class="print-song-chord">${tok.chord ? escapeHtml(tok.chord) : '&nbsp;'}</span>
                    <span class="print-song-lyric">${escapeHtml(tok.text)}</span>
                  </span>
                `).join('')}
              </div>
            `;
          }
          const txt = (ln.tokens || []).map(tok => tok.text).join('');
          return `<div class="print-song-clean-line${isChorus ? ' is-chorus' : ''}">${escapeHtml(txt)}</div>`;
        }).join('');

        return `
          <div class="print-song-section${isChorus ? ' is-chorus' : ''}">
            ${labelText ? `<div class="print-song-section-label">${labelText}</div>` : ''}
            ${linesHtml}
          </div>
        `;
      }).join('');
    } else {
      const cleanLyrics = stripChords(sg.lyricsWithChords || '');
      sheetContentHtml = `<pre class="print-song-pre">${escapeHtml(cleanLyrics)}</pre>`;
    }

    return `
      <div class="print-doc print-doc--sans">
        <header class="print-doc-header print-song-header">
          <div>
            <div class="print-doc-kicker">${escapeHtml(schoolName)} &bull; Pastoral y Música Litúrgica</div>
            <h1 class="print-doc-title">${escapeHtml(sg.title || 'Canto')}</h1>
            <p class="print-doc-meta">
              ${sg.author ? `Autor: <strong>${escapeHtml(sg.author)}</strong> &bull; ` : ''}
              Momento: <strong>${escapeHtml(sg.category || 'Misa')}</strong>
              ${withChords ? ` &bull; Tono: <strong>${escapeHtml(keyDisplay)}</strong>` : ''}
              ${sg.tempo ? ` &bull; Tempo: ${escapeHtml(sg.tempo)}` : ''}
            </p>
          </div>
          <div>
            <span class="print-song-badge">
              ${withChords ? 'Hoja para Coro / Músicos' : 'Hoja de Asamblea / Alumnos'}
            </span>
          </div>
        </header>

        <div class="print-song-sheet-body">
          ${sheetContentHtml}
        </div>
      </div>
    `;
  }

  function buildMassRepertoirePrintHtml(list = [], options = {}) {
    const items = Array.isArray(list) ? list : [];
    const schoolName = options.schoolName || 'Colegio Católico';
    const stripChords = getStripChordsFn(options.stripChordsFn);

    return `
      <div class="print-doc print-doc--sans">
        <header class="print-doc-header print-doc-header--center">
          <div class="print-doc-kicker">${escapeHtml(schoolName)} &bull; Coro y Asamblea</div>
          <h1 class="print-doc-title">Cantos para la Santa Misa</h1>
        </header>

        ${items.length === 0 ? '<p class="print-empty">No se seleccionaron cantos para la celebración.</p>' : items.map(item => {
          const sg = item?.song || {};
          const cleanLyrics = stripChords(sg.lyricsWithChords || '');
          const formattedBody = cleanLyrics
            .split(/\r?\n/)
            .map(raw => {
              const sec = raw.match(SECTION_LINE_RE);
              if (sec) return `<div class="print-song-section-label">${escapeHtml(sec[1].trim())}</div>`;
              if (!raw.trim()) return '<div class="print-song-spacer"></div>';
              return `<div class="print-song-clean-line">${escapeHtml(raw)}</div>`;
            })
            .join('');

          return `
            <section class="print-repertoire-item">
              <div class="print-repertoire-banner">
                ${escapeHtml(item?.moment || 'Canto')}: ${escapeHtml(sg.title || 'Sin título')} (Tono: ${escapeHtml(sg.key || 'C')})
              </div>
              <div class="print-repertoire-lyrics">
                ${formattedBody}
              </div>
            </section>
          `;
        }).join('')}
      </div>
    `;
  }

  const PastoralExports = {
    escapeHtml,
    nl2br,
    sanitizePdfFilename,
    stripSongChords: stripSongChordsFallback,
    parseIsoYmdStrict,
    addDaysToYmd,
    escapeIcs,
    foldIcsLine,
    buildIcsResult,
    buildIcsCalendar,
    buildPrayerPrintHtml,
    buildNotePrintHtml,
    buildAllNotesPrintHtml,
    buildCalendarPrintHtml,
    buildCommunityPrintHtml,
    buildLiturgicalScriptPrintHtml,
    buildSongSheetPrintHtml,
    buildMassRepertoirePrintHtml
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PastoralExports;
  }
  if (global) {
    global.PastoralExports = PastoralExports;
  }
})(typeof window !== 'undefined' ? window : globalThis);
