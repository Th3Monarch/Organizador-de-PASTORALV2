/**
 * pastoral-attendance.js
 * Módulo de Control de Asistencia por grupo/sesión para Organizador Pastoral.
 * Proporciona normalización, estadísticas por sesión/persona y exportación segura a CSV y PDF.
 */
(function (global) {
  'use strict';

  const STATUS_META = {
    present: { label: 'Presente', short: 'P', badgeClass: 'att-status-present' },
    late: { label: 'Tarde', short: 'T', badgeClass: 'att-status-late' },
    absent: { label: 'Ausente', short: 'A', badgeClass: 'att-status-absent' },
    excused: { label: 'Justificado', short: 'J', badgeClass: 'att-status-excused' }
  };

  const VALID_STATUSES = new Set(Object.keys(STATUS_META));

  function escapeHtml(text) {
    return String(text || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escapeCsvCell(val) {
    let str = String(val === null || val === undefined ? '' : val);
    if (/^[=+\-@\t\r]/.test(str)) {
      str = `'${str}`;
    }
    return str.replace(/"/g, '""');
  }

  function normalizeDateYmd(raw) {
    if (!raw || typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    const m = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (!m) return trimmed;
    return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  }

  function normalizeAttendanceStatus(status) {
    const clean = String(status || '').trim().toLowerCase();
    return VALID_STATUSES.has(clean) ? clean : 'present';
  }

  function normalizeAttendanceSession(raw = {}) {
    const nowIso = new Date().toISOString();
    const records = Array.isArray(raw.records)
      ? raw.records
          .filter((r) => r && (r.name || r.personId))
          .map((r) => ({
            personId: String(r.personId || '').trim(),
            name: String(r.name || 'Sin nombre').trim().slice(0, 140),
            status: normalizeAttendanceStatus(r.status)
          }))
      : [];

    return {
      id: String(raw.id || `att_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`),
      date: normalizeDateYmd(raw.date) || nowIso.slice(0, 10),
      groupId: String(raw.groupId || '').trim(),
      groupName: String(raw.groupName || 'General').trim().slice(0, 140),
      title: String(raw.title || 'Encuentro Pastoral').trim().slice(0, 180),
      notes: String(raw.notes || '').trim().slice(0, 1000),
      records,
      createdAt: raw.createdAt || nowIso,
      updatedAt: raw.updatedAt || nowIso
    };
  }

  function computeSessionSummary(session) {
    const list = Array.isArray(session?.records) ? session.records : [];
    const counts = { total: list.length, present: 0, late: 0, absent: 0, excused: 0 };
    for (const r of list) {
      const st = normalizeAttendanceStatus(r?.status);
      counts[st] += 1;
    }
    const attended = counts.present + counts.late;
    counts.ratePct = counts.total > 0 ? Math.round((attended / counts.total) * 100) : 0;
    return counts;
  }

  function computePersonAttendanceStats(sessions = [], persons = []) {
    const statsByKey = new Map();

    const ensureEntry = (personId, name, group = '') => {
      const key = personId ? `id:${personId}` : `name:${String(name || '').trim().toLowerCase()}`;
      if (!statsByKey.has(key)) {
        statsByKey.set(key, {
          personId: personId || '',
          name: name || 'Sin nombre',
          group: group || '',
          total: 0,
          present: 0,
          late: 0,
          absent: 0,
          excused: 0,
          ratePct: 0
        });
      }
      return statsByKey.get(key);
    };

    for (const p of (Array.isArray(persons) ? persons : [])) {
      if (p && p.name) {
        ensureEntry(p.id, p.name, p.group || '');
      }
    }

    for (const s of (Array.isArray(sessions) ? sessions : [])) {
      for (const r of (Array.isArray(s?.records) ? s.records : [])) {
        const entry = ensureEntry(r.personId, r.name, s.groupName || '');
        const st = normalizeAttendanceStatus(r.status);
        entry.total += 1;
        entry[st] += 1;
      }
    }

    const result = [];
    for (const entry of statsByKey.values()) {
      if (entry.total === 0) continue;
      entry.ratePct = Math.round(((entry.present + entry.late) / entry.total) * 100);
      result.push(entry);
    }
    result.sort((a, b) => (b.ratePct - a.ratePct) || a.name.localeCompare(b.name));
    return result;
  }

  function buildAttendanceCsv(sessions = []) {
    let csv = '\uFEFFFecha,Grupo,Sesión,Participante,Estado,Observaciones\n';
    const sorted = [...(Array.isArray(sessions) ? sessions : [])]
      .sort((a, b) => String(b?.date || '').localeCompare(String(a?.date || '')));

    for (const s of sorted) {
      const recs = Array.isArray(s?.records) ? s.records : [];
      if (recs.length === 0) {
        csv += `"${escapeCsvCell(s?.date)}","${escapeCsvCell(s?.groupName)}","${escapeCsvCell(s?.title)}","","Sin registros","${escapeCsvCell(s?.notes)}"\n`;
        continue;
      }
      for (const r of recs) {
        const meta = STATUS_META[normalizeAttendanceStatus(r?.status)] || STATUS_META.present;
        csv += `"${escapeCsvCell(s?.date)}","${escapeCsvCell(s?.groupName)}","${escapeCsvCell(s?.title)}","${escapeCsvCell(r?.name)}","${escapeCsvCell(meta.label)}","${escapeCsvCell(s?.notes)}"\n`;
      }
    }
    return csv;
  }

  function buildAttendancePrintHtml(sessions = [], { schoolName = 'Colegio Católico' } = {}) {
    const sorted = [...(Array.isArray(sessions) ? sessions : [])]
      .sort((a, b) => String(b?.date || '').localeCompare(String(a?.date || '')));

    let totalRecords = 0;
    let totalPresent = 0;
    let totalLate = 0;
    let totalAbsent = 0;
    let totalExcused = 0;

    const rowsHtml = sorted.map((s) => {
      const sum = computeSessionSummary(s);
      totalRecords += sum.total;
      totalPresent += sum.present;
      totalLate += sum.late;
      totalAbsent += sum.absent;
      totalExcused += sum.excused;

      const participantsHtml = (s.records || []).map((r) => {
        const st = normalizeAttendanceStatus(r.status);
        const meta = STATUS_META[st] || STATUS_META.present;
        return `<span class="print-att-chip print-att-chip--${st}"><strong>${escapeHtml(r.name)}</strong> (${escapeHtml(meta.label)})</span>`;
      }).join('');

      return `
        <tr>
          <td class="print-cell-strong print-cell-nowrap">${escapeHtml(s.date)}</td>
          <td>
            <div class="print-cell-strong">${escapeHtml(s.groupName)}</div>
            <div class="print-cell-sub">${escapeHtml(s.title)}</div>
          </td>
          <td class="print-cell-center">
            <div class="print-cell-strong">${sum.ratePct}%</div>
            <div class="print-cell-sub">${sum.present} P &bull; ${sum.late} T &bull; ${sum.absent} A &bull; ${sum.excused} J</div>
          </td>
          <td>${participantsHtml || '<em class="print-empty">Sin participantes</em>'}</td>
        </tr>
      `;
    }).join('');

    const overallRate = totalRecords > 0 ? Math.round(((totalPresent + totalLate) / totalRecords) * 100) : 0;
    const today = new Date().toLocaleDateString('es-ES');
    const emblemSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="#e5c88c" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v18"/><path d="M6 9h12"/></svg>';

    return `
      <div class="print-doc print-doc--sans print-document">
        <div class="print-top-bar"></div>
        <header class="print-masthead">
          <div class="print-masthead-brand">
            <div class="print-emblem" aria-hidden="true">${emblemSvg}</div>
            <div class="print-brand-text">
              <div class="print-institution">${escapeHtml(schoolName)}</div>
              <h1 class="print-doc-title">Control de Asistencia Pastoral</h1>
            </div>
          </div>
          <div class="print-masthead-meta">
            <span class="print-doc-badge">Registro Pastoral</span>
            <div class="print-doc-meta">Emitido: ${escapeHtml(today)} &middot; ${sorted.length} ${sorted.length === 1 ? 'sesión' : 'sesiones'}</div>
          </div>
        </header>

        <div class="print-kpi-grid">
          <div class="print-kpi-card print-kpi-card--income">
            <div class="print-kpi-label">Asistencia Global</div>
            <div class="print-kpi-value print-kpi-value--positive">${overallRate}%</div>
            <div class="print-kpi-sub">Presentes + Tardanzas</div>
          </div>
          <div class="print-kpi-card">
            <div class="print-kpi-label">Presentes</div>
            <div class="print-kpi-value">${totalPresent}</div>
          </div>
          <div class="print-kpi-card print-kpi-card--amber">
            <div class="print-kpi-label">Tardanzas / Justif.</div>
            <div class="print-kpi-value">${totalLate} / ${totalExcused}</div>
          </div>
          <div class="print-kpi-card print-kpi-card--expense">
            <div class="print-kpi-label">Ausencias</div>
            <div class="print-kpi-value print-kpi-value--negative">${totalAbsent}</div>
          </div>
        </div>

        <table class="print-table">
          <thead>
            <tr>
              <th style="width:14%;">Fecha</th>
              <th style="width:23%;">Grupo / Sesión</th>
              <th style="width:18%; text-align:center;">Resumen</th>
              <th style="width:45%;">Detalle de Asistencia</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml || '<tr><td colspan="4" class="print-empty">No hay sesiones de asistencia registradas.</td></tr>'}
          </tbody>
        </table>

        <footer class="print-doc-footer">
          <span>${escapeHtml(schoolName)}<span class="print-footer-dot">&middot;</span>Control de Asistencia Pastoral<span class="print-footer-dot">&middot;</span>${escapeHtml(today)}</span>
          <span>Organizador Pastoral</span>
        </footer>
      </div>
    `;
  }

  const PastoralAttendance = {
    STATUS_META,
    normalizeAttendanceStatus,
    normalizeAttendanceSession,
    computeSessionSummary,
    computePersonAttendanceStats,
    buildAttendanceCsv,
    buildAttendancePrintHtml
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PastoralAttendance;
  }
  if (global) {
    global.PastoralAttendance = PastoralAttendance;
  }
})(typeof window !== 'undefined' ? window : globalThis);
