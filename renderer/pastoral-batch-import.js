/**
 * pastoral-batch-import.js
 * 1. Fallback OCR de PDFs escaneados a imágenes JPEG (<canvas>, máx. 6 páginas).
 * 2. Modal de Vista Previa e Importación Interactiva de Cronogramas (guardado en lotes de 20).
 *
 * Autor: Manuel Guia
 */

(function (global) {
  'use strict';

  const CATEGORIES = ['Misa', 'Retiro', 'Reunión', 'Campaña', 'Formación', 'Convivencia', 'Otro'];
  const CHUNK_SIZE = 20;

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function isValidYmd(ymd) {
    if (!ymd || typeof ymd !== 'string') return false;
    const match = ymd.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return false;
    const y = parseInt(match[1], 10);
    const m = parseInt(match[2], 10);
    const d = parseInt(match[3], 10);
    if (y < 1000 || m < 1 || m > 12 || d < 1 || d > 31) return false;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === (m - 1) && dt.getUTCDate() === d;
  }

  function normalizeYmd(raw) {
    if (!raw || typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    let candidate = '';
    const iso = trimmed.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})$/);
    if (iso) {
      candidate = `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
    } else {
      const lat = trimmed.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
      if (lat) {
        candidate = `${lat[3]}-${lat[2].padStart(2, '0')}-${lat[1].padStart(2, '0')}`;
      }
    }
    return isValidYmd(candidate) ? candidate : '';
  }

  function normalizeTimeHm(raw) {
    if (!raw || typeof raw !== 'string') return '';
    const m = raw.trim().match(/^(\d{1,2}):(\d{2})(?:\s*(?:hrs?|h))?$/i);
    if (!m) return '';
    const hh = parseInt(m[1], 10);
    const mm = parseInt(m[2], 10);
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return '';
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  }

  function formatLocalYmd(date = new Date()) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  /**
   * Analiza líneas rápidas de texto pegado (YYYY-MM-DD | Título | Hora | Lugar | Categoría)
   */
  function parseQuickScheduleLines(rawText) {
    if (!rawText || typeof rawText !== 'string') return [];
    const lines = rawText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const parsed = [];
    for (const line of lines) {
      if (line.includes('|') || line.includes(';')) {
        const sep = line.includes('|') ? '|' : ';';
        const parts = line.split(sep).map(p => p.trim());
        const date = normalizeYmd(parts[0] || '');
        const title = parts[1] || '';
        const time = normalizeTimeHm(parts[2] || '');
        const catGuess = CATEGORIES.find(c => parts.some(p => p.toLowerCase() === c.toLowerCase())) || 'Otro';
        let location = '';
        if (time) {
          location = (parts[3] && parts[3].toLowerCase() !== catGuess.toLowerCase()) ? parts[3] : '';
        } else if (parts[2] && parts[2].toLowerCase() !== catGuess.toLowerCase()) {
          location = parts[2];
        }
        if (isValidYmd(date) && title) {
          parsed.push({ title, date, time, location, category: catGuess, description: '' });
        }
        continue;
      }
      const match = line.match(/^(\d{4}[\/\-]\d{1,2}[\/\-]\d{1,2}|\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4})\s*[:\-–]?\s+(.+)$/);
      if (match) {
        const date = normalizeYmd(match[1]);
        const title = match[2].trim();
        if (isValidYmd(date) && title) {
          const catGuess = /misa|eucarist/i.test(title) ? 'Misa'
            : /retiro/i.test(title) ? 'Retiro'
            : /reuni[oó]n|consejo/i.test(title) ? 'Reunión'
            : /campaña|domun|colecta/i.test(title) ? 'Campaña'
            : /formaci[oó]n|taller|charla/i.test(title) ? 'Formación'
            : /convivencia/i.test(title) ? 'Convivencia'
            : 'Otro';
          parsed.push({ title, date, time: '', location: '', category: catGuess, description: '' });
        }
      }
    }
    return parsed;
  }

  /**
   * Prepara filas de vista previa marcando posibles duplicados frente al calendario actual
   * y marcando fechas inválidas sin preseleccionarlas.
   */
  function preparePreviewRows(rawEvents, existingEvents = []) {
    const existingKeys = new Set(
      (Array.isArray(existingEvents) ? existingEvents : []).map(e => {
        const d = normalizeYmd(e?.date || '');
        return `${d}|${(e?.title || '').trim().toLowerCase()}|${(e?.time || '').trim()}`;
      })
    );
    const rows = [];
    const seen = new Set();
    (Array.isArray(rawEvents) ? rawEvents : []).forEach((ev, idx) => {
      if (!ev) return;
      const rawDate = String(ev.date || '').trim();
      const date = normalizeYmd(rawDate);
      const invalidDate = !isValidYmd(date);
      const title = String(ev.title || '').trim();
      const time = normalizeTimeHm(String(ev.time || '')) || String(ev.time || '').trim();
      if (!rawDate && !title) return;
      const key = `${date}|${title.toLowerCase()}|${time}`;
      const isDuplicate = !invalidDate && (existingKeys.has(key) || seen.has(key));
      if (!invalidDate && title) seen.add(key);
      rows.push({
        tempId: ev.tempId || `row_${Date.now()}_${idx}`,
        selected: !isDuplicate && !invalidDate && Boolean(title),
        duplicate: isDuplicate,
        invalidDate,
        rawDate,
        title,
        date,
        time,
        location: ev.location || '',
        category: CATEGORIES.includes(ev.category) ? ev.category : 'Otro',
        description: ev.description || ''
      });
    });
    return rows;
  }

  /**
   * Renderiza páginas de un PDF escaneado en imágenes JPEG base64 usando PDF.js + <canvas>.
   */
  async function renderPdfPagesAsImages(arrayBuffer, pdfDocInput = null, { maxPages = 6, scale = 1.4, quality = 0.78, onProgress = null, signal = null } = {}) {
    if (typeof document === 'undefined') return [];
    let pdf = pdfDocInput;
    if (!pdf && typeof global.pdfjsLib === 'undefined' && typeof global.ensurePdfJsLoaded === 'function') {
      try {
        await global.ensurePdfJsLoaded();
      } catch (_) {}
    }
    if (!pdf && typeof global.pdfjsLib !== 'undefined') {
      pdf = await global.pdfjsLib.getDocument({ data: arrayBuffer }).promise;
    }
    if (!pdf) return [];

    const total = Math.min(pdf.numPages || 0, maxPages);
    const images = [];

    for (let pageNum = 1; pageNum <= total; pageNum++) {
      if (signal && signal.aborted) {
        const abortErr = new Error('Procesamiento cancelado por el usuario');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      if (typeof onProgress === 'function') {
        onProgress(pageNum, total);
      }
      const page = await pdf.getPage(pageNum);
      if (signal && signal.aborted) {
        const abortErr = new Error('Procesamiento cancelado por el usuario');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const ctx = canvas.getContext('2d');
      await page.render({ canvasContext: ctx, viewport }).promise;
      if (signal && signal.aborted) {
        const abortErr = new Error('Procesamiento cancelado por el usuario');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      images.push({
        pageNum,
        dataUrl,
        name: `Página ${pageNum}/${pdf.numPages}`
      });
    }
    return images;
  }

  /**
   * Abre el modal interactivo de Vista Previa e Importación por lotes.
   */
  function openBatchPreviewModal(initialEvents = [], { existingEvents = [], sourceLabel = 'Cronograma', onConfirmChunked, showToast, onOpenAiWithText } = {}) {
    if (typeof document === 'undefined') return null;

    const existingModal = document.getElementById('pastoral-batch-preview-modal');
    if (existingModal) existingModal.remove();

    let rows = preparePreviewRows(initialEvents, existingEvents);

    const backdrop = document.createElement('div');
    backdrop.id = 'pastoral-batch-preview-modal';
    backdrop.className = 'modal-backdrop';
    if (typeof backdrop.setAttribute === 'function') {
      backdrop.setAttribute('role', 'dialog');
      backdrop.setAttribute('aria-modal', 'true');
      backdrop.setAttribute('aria-labelledby', 'batch-preview-title');
    }
    backdrop.style.display = 'flex';
    backdrop.innerHTML = `
      <div class="modal-window modal-xl batch-preview-window">
        <div class="modal-header">
          <div>
            <h3 class="modal-title" id="batch-preview-title">📅 Importar Cronograma &mdash; Vista Previa Interactiva</h3>
            <small class="batch-source-label" id="batch-preview-subtitle">${escapeHtml(sourceLabel)}</small>
          </div>
          <button type="button" class="btn btn-icon btn-sm" id="batch-preview-close-btn" aria-label="Cerrar">&times;</button>
        </div>

        <div class="modal-body">
          <div class="batch-quick-paste-box" id="batch-quick-paste-box">
            <label for="batch-paste-textarea">Pega fechas rápidas (<code>AAAA-MM-DD | Título | Hora | Lugar | Categoría</code>) o deja que la IA lo extraiga:</label>
            <div class="batch-paste-row">
              <textarea id="batch-paste-textarea" rows="2" placeholder="Ej: 2026-09-14 | Misa de Inicio de Año Escolar | 08:30 | Capilla | Misa"></textarea>
              <div class="batch-paste-actions">
                <button type="button" class="btn btn-secondary btn-sm" id="batch-parse-lines-btn">Analizar líneas</button>
                <button type="button" class="btn btn-secondary btn-sm" id="batch-add-row-btn">+ Fila vacía</button>
                ${typeof onOpenAiWithText === 'function' ? '<button type="button" class="btn btn-primary btn-sm" id="batch-send-ai-btn">✨ Interpretar con IA</button>' : ''}
              </div>
            </div>
          </div>

          <div class="batch-toolbar">
            <div class="batch-selection-actions">
              <button type="button" class="btn btn-sm btn-secondary" id="batch-select-new-btn">Solo nuevos</button>
              <button type="button" class="btn btn-sm btn-secondary" id="batch-select-all-btn">Todos</button>
              <button type="button" class="btn btn-sm btn-ghost" id="batch-select-none-btn">Ninguno</button>
            </div>
            <div class="batch-summary-pill" id="batch-summary-pill"></div>
          </div>

          <div class="batch-table-wrap">
            <table class="batch-preview-table">
              <thead>
                <tr>
                  <th style="width:36px;">✓</th>
                  <th style="width:140px;">Fecha *</th>
                  <th style="width:86px;">Hora</th>
                  <th>Título de Actividad *</th>
                  <th style="width:130px;">Categoría</th>
                  <th style="width:140px;">Lugar</th>
                  <th style="width:105px;">Estado</th>
                </tr>
              </thead>
              <tbody id="batch-preview-tbody"></tbody>
            </table>
          </div>

          <div class="batch-progress-wrap" id="batch-progress-wrap" style="display:none;">
            <div class="batch-progress-bar"><div class="batch-progress-fill" id="batch-progress-fill"></div></div>
            <small id="batch-progress-text">Guardando lotes...</small>
          </div>
        </div>

        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" id="batch-preview-cancel-btn">Cancelar</button>
          <button type="button" class="btn btn-primary" id="batch-preview-confirm-btn">Confirmar y Guardar</button>
        </div>
      </div>
    `;

    document.body.appendChild(backdrop);

    const tbody = backdrop.querySelector('#batch-preview-tbody');
    const summaryPill = backdrop.querySelector('#batch-summary-pill');
    const confirmBtn = backdrop.querySelector('#batch-preview-confirm-btn');
    const pasteBox = backdrop.querySelector('#batch-quick-paste-box');
    const pasteArea = backdrop.querySelector('#batch-paste-textarea');
    const progressWrap = backdrop.querySelector('#batch-progress-wrap');
    const progressFill = backdrop.querySelector('#batch-progress-fill');
    const progressText = backdrop.querySelector('#batch-progress-text');

    if (rows.length > 0 && pasteBox) {
      // Colapsable visualmente si ya llegó desde herramienta preview_batch_events
      pasteBox.classList.add('compact');
    }

    function updateSummary() {
      const selectedCount = rows.filter(r => r.selected && r.title.trim() && isValidYmd(r.date)).length;
      const dupCount = rows.filter(r => r.duplicate).length;
      const invalidCount = rows.filter(r => r.invalidDate || !isValidYmd(r.date)).length;
      if (summaryPill) {
        summaryPill.innerHTML = `<strong>${selectedCount}</strong> de ${rows.length} seleccionados`
          + (dupCount > 0 ? ` &bull; <span class="text-warning">${dupCount} posible(s) duplicado(s)</span>` : '')
          + (invalidCount > 0 ? ` &bull; <span class="text-warning">${invalidCount} fecha(s) inválida(s)</span>` : '');
      }
      if (confirmBtn) {
        confirmBtn.disabled = selectedCount === 0;
        confirmBtn.textContent = selectedCount > 0
          ? `Guardar ${selectedCount} evento(s)`
          : 'Selecciona al menos 1 evento';
      }
    }

    function renderTable() {
      if (!tbody) return;
      if (rows.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7" class="batch-empty-cell">Pega arriba tu lista de fechas o añade filas manualmente para previsualizarlas antes de guardar.</td></tr>`;
        updateSummary();
        return;
      }

      tbody.innerHTML = rows.map((r, idx) => `
        <tr class="${r.duplicate || r.invalidDate ? 'is-duplicate' : ''}" data-idx="${idx}">
          <td><input type="checkbox" class="batch-row-chk" aria-label="Seleccionar evento fila ${idx + 1}" ${r.selected ? 'checked' : ''}></td>
          <td><input type="date" class="batch-input batch-input-date" aria-label="Fecha fila ${idx + 1}" value="${escapeHtml(r.date)}"></td>
          <td><input type="text" class="batch-input batch-input-time" aria-label="Hora fila ${idx + 1}" value="${escapeHtml(r.time)}" placeholder="HH:MM"></td>
          <td><input type="text" class="batch-input batch-input-title" aria-label="Título fila ${idx + 1}" value="${escapeHtml(r.title)}" placeholder="Título del evento"></td>
          <td>
            <select class="batch-input batch-input-cat" aria-label="Categoría fila ${idx + 1}">
              ${CATEGORIES.map(c => `<option value="${c}" ${r.category === c ? 'selected' : ''}>${c}</option>`).join('')}
            </select>
          </td>
          <td><input type="text" class="batch-input batch-input-loc" aria-label="Lugar fila ${idx + 1}" value="${escapeHtml(r.location)}" placeholder="Lugar"></td>
          <td>
            ${r.invalidDate
              ? `<span class="batch-badge dup" title="Fecha inválida: ${escapeHtml(r.rawDate || 'vacía')}">⚠️ Fecha inválida</span>`
              : r.duplicate
                ? '<span class="batch-badge dup">⚠️ Duplicado</span>'
                : '<span class="batch-badge ok">✨ Nuevo</span>'}
          </td>
        </tr>
      `).join('');

      tbody.querySelectorAll('tr[data-idx]').forEach(tr => {
        const idx = parseInt(tr.dataset.idx, 10);
        const row = rows[idx];
        if (!row) return;
        tr.querySelector('.batch-row-chk')?.addEventListener('change', (e) => {
          row.selected = Boolean(e.target.checked);
          updateSummary();
        });
        tr.querySelector('.batch-input-date')?.addEventListener('change', (e) => {
          const norm = normalizeYmd(e.target.value);
          row.rawDate = e.target.value;
          row.date = norm;
          row.invalidDate = !isValidYmd(norm);
          if (row.invalidDate) row.selected = false;
          updateSummary();
        });
        tr.querySelector('.batch-input-time')?.addEventListener('input', (e) => { row.time = e.target.value; });
        tr.querySelector('.batch-input-title')?.addEventListener('input', (e) => {
          row.title = e.target.value;
          updateSummary();
        });
        tr.querySelector('.batch-input-cat')?.addEventListener('change', (e) => { row.category = e.target.value; });
        tr.querySelector('.batch-input-loc')?.addEventListener('input', (e) => { row.location = e.target.value; });
      });

      updateSummary();
    }

    function onBatchKeyDown(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeModal();
      }
    }

    function closeModal() {
      document.removeEventListener('keydown', onBatchKeyDown);
      backdrop.remove();
    }

    document.addEventListener('keydown', onBatchKeyDown);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeModal();
    });

    backdrop.querySelector('#batch-preview-close-btn')?.addEventListener('click', closeModal);
    backdrop.querySelector('#batch-preview-cancel-btn')?.addEventListener('click', closeModal);
    backdrop.querySelector('#batch-select-new-btn')?.addEventListener('click', () => {
      rows.forEach(r => { r.selected = !r.duplicate && !r.invalidDate && isValidYmd(r.date); });
      renderTable();
    });
    backdrop.querySelector('#batch-select-all-btn')?.addEventListener('click', () => {
      rows.forEach(r => { r.selected = !r.invalidDate && isValidYmd(r.date); });
      renderTable();
    });
    backdrop.querySelector('#batch-select-none-btn')?.addEventListener('click', () => {
      rows.forEach(r => { r.selected = false; });
      renderTable();
    });
    backdrop.querySelector('#batch-add-row-btn')?.addEventListener('click', () => {
      const today = formatLocalYmd();
      rows.push({ tempId: 'row_' + Date.now(), selected: true, duplicate: false, invalidDate: false, rawDate: today, title: '', date: today, time: '', location: '', category: 'Otro', description: '' });
      renderTable();
    });
    backdrop.querySelector('#batch-parse-lines-btn')?.addEventListener('click', () => {
      const raw = pasteArea?.value || '';
      const parsed = parseQuickScheduleLines(raw);
      if (parsed.length === 0) {
        showToast?.('No se detectaron líneas con fecha válida (usa AAAA-MM-DD | Título).', 'warning');
        return;
      }
      const nextRows = preparePreviewRows(parsed, existingEvents);
      rows = rows.concat(nextRows);
      if (pasteArea) pasteArea.value = '';
      renderTable();
      showToast?.(`${nextRows.length} actividad(es) añadidas a la vista previa.`, 'success');
    });
    backdrop.querySelector('#batch-send-ai-btn')?.addEventListener('click', () => {
      const raw = (pasteArea?.value || '').trim();
      if (!raw) {
        showToast?.('Pega primero el texto del cronograma para enviarlo al Asistente IA.', 'warning');
        return;
      }
      closeModal();
      onOpenAiWithText(raw);
    });

    confirmBtn?.addEventListener('click', async () => {
      const selected = rows
        .filter(r => r.selected && r.title.trim() && isValidYmd(r.date.trim()))
        .map(r => ({
          title: r.title.trim(),
          date: r.date.trim(),
          time: r.time.trim(),
          location: r.location.trim(),
          category: CATEGORIES.includes(r.category) ? r.category : 'Otro',
          description: r.description || ''
        }));

      if (selected.length === 0) {
        showToast?.('Verifica que los eventos seleccionados tengan fecha válida (AAAA-MM-DD) y título.', 'warning');
        return;
      }

      confirmBtn.disabled = true;
      if (progressWrap) progressWrap.style.display = 'block';

      const totalChunks = Math.ceil(selected.length / CHUNK_SIZE);
      let totalSaved = 0;

      try {
        for (let i = 0; i < totalChunks; i++) {
          const slice = selected.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
          const pct = Math.round(((i + 1) / totalChunks) * 100);
          if (progressFill) progressFill.style.width = `${pct}%`;
          if (progressText) progressText.textContent = `Guardando lote ${i + 1} de ${totalChunks} (${slice.length} eventos)...`;

          if (typeof onConfirmChunked === 'function') {
            const addedCount = await onConfirmChunked(slice, i === totalChunks - 1);
            totalSaved += Number(addedCount) || slice.length;
          }
          await new Promise(r => setTimeout(r, 30));
        }

        showToast?.(`✅ ${totalSaved} evento(s) guardados correctamente en tu calendario.`, 'success');
        closeModal();
      } catch (err) {
        confirmBtn.disabled = false;
        showToast?.('Error al guardar cronograma: ' + err.message, 'error');
      }
    });

    renderTable();
    return { close: closeModal };
  }

  const PastoralBatchImport = {
    CHUNK_SIZE,
    CATEGORIES,
    isValidYmd,
    normalizeYmd,
    parseQuickScheduleLines,
    preparePreviewRows,
    renderPdfPagesAsImages,
    openBatchPreviewModal
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PastoralBatchImport;
  }
  if (global) {
    global.PastoralBatchImport = PastoralBatchImport;
  }
})(typeof window !== 'undefined' ? window : globalThis);
