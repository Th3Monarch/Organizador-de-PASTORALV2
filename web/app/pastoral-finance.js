/**
 * pastoral-finance.js
 * Módulo ligero de Finanzas, Presupuesto y Colectas Pastorales.
 * Calcula balances por actividad/categoría y exporta reportes seguros a CSV y PDF.
 */
(function (global) {
  'use strict';

  const FINANCE_CATEGORIES = [
    'Colecta Solidaria',
    'Retiro / Convivencia',
    'Liturgia y Materiales',
    'Coro y Música',
    'Campaña Pastoral',
    'Otro'
  ];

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

  function parsePositiveAmount(val) {
    const num = Number(typeof val === 'string' ? val.replace(/,/g, '.').trim() : val);
    if (!Number.isFinite(num) || num < 0) return 0;
    return Math.round(num * 100) / 100;
  }

  function normalizeFinanceEntry(raw = {}) {
    const nowIso = new Date().toISOString();
    const type = String(raw.type || '').trim().toLowerCase() === 'expense' ? 'expense' : 'income';
    const rawCat = String(raw.category || '').trim();
    const category = FINANCE_CATEGORIES.includes(rawCat) ? rawCat : (rawCat ? rawCat.slice(0, 60) : 'Otro');

    return {
      id: String(raw.id || `fin_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`),
      date: normalizeDateYmd(raw.date) || nowIso.slice(0, 10),
      type,
      category,
      activity: String(raw.activity || '').trim().slice(0, 140),
      description: String(raw.description || '').trim().slice(0, 300),
      amount: parsePositiveAmount(raw.amount),
      responsible: String(raw.responsible || '').trim().slice(0, 120),
      createdAt: raw.createdAt || nowIso,
      updatedAt: raw.updatedAt || nowIso
    };
  }

  function computeFinanceSummary(entries = []) {
    const list = Array.isArray(entries) ? entries : [];
    let totalIncome = 0;
    let totalExpense = 0;
    const byCategory = {};
    const byActivity = {};

    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue;
      const type = raw.type === 'expense' ? 'expense' : 'income';
      const amount = parsePositiveAmount(raw.amount);
      const cat = String(raw.category || 'Otro').trim() || 'Otro';
      const act = String(raw.activity || 'General').trim() || 'General';

      if (!byCategory[cat]) byCategory[cat] = { income: 0, expense: 0, balance: 0 };
      if (!byActivity[act]) byActivity[act] = { income: 0, expense: 0, balance: 0 };

      if (type === 'income') {
        totalIncome += amount;
        byCategory[cat].income += amount;
        byActivity[act].income += amount;
      } else {
        totalExpense += amount;
        byCategory[cat].expense += amount;
        byActivity[act].expense += amount;
      }
      byCategory[cat].balance = Math.round((byCategory[cat].income - byCategory[cat].expense) * 100) / 100;
      byActivity[act].balance = Math.round((byActivity[act].income - byActivity[act].expense) * 100) / 100;
    }

    totalIncome = Math.round(totalIncome * 100) / 100;
    totalExpense = Math.round(totalExpense * 100) / 100;
    const balance = Math.round((totalIncome - totalExpense) * 100) / 100;

    return {
      count: list.length,
      totalIncome,
      totalExpense,
      balance,
      byCategory,
      byActivity
    };
  }

  function formatCurrencyAmount(amount, { signed = false } = {}) {
    const num = Number(amount) || 0;
    const abs = Math.abs(num);
    const hasDecimals = Math.abs(abs - Math.round(abs)) > 0.001;
    let formatted;
    try {
      formatted = new Intl.NumberFormat('es-CL', {
        minimumFractionDigits: hasDecimals ? 2 : 0,
        maximumFractionDigits: hasDecimals ? 2 : 0
      }).format(abs);
    } catch (_) {
      formatted = hasDecimals ? abs.toFixed(2) : String(Math.round(abs));
    }
    if (num < 0) return `-$${formatted}`;
    if (signed && num > 0) return `+$${formatted}`;
    return `$${formatted}`;
  }

  function buildFinanceCsv(entries = []) {
    let csv = '\uFEFFFecha,Tipo,Categoría,Actividad,Descripción,Responsable,Monto\n';
    const sorted = [...(Array.isArray(entries) ? entries : [])]
      .sort((a, b) => String(b?.date || '').localeCompare(String(a?.date || '')));

    for (const e of sorted) {
      const isExpense = e?.type === 'expense';
      const signedAmount = isExpense ? -parsePositiveAmount(e?.amount) : parsePositiveAmount(e?.amount);
      csv += `"${escapeCsvCell(e?.date)}","${isExpense ? 'Egreso' : 'Ingreso'}","${escapeCsvCell(e?.category)}","${escapeCsvCell(e?.activity)}","${escapeCsvCell(e?.description)}","${escapeCsvCell(e?.responsible)}","${signedAmount}"\n`;
    }
    return csv;
  }

  function buildFinancePrintHtml(entries = [], { schoolName = 'Colegio Católico' } = {}) {
    const sorted = [...(Array.isArray(entries) ? entries : [])]
      .sort((a, b) => String(b?.date || '').localeCompare(String(a?.date || '')));
    const summary = computeFinanceSummary(sorted);
    const today = new Date().toLocaleDateString('es-ES');
    const emblemSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="#e5c88c" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v18"/><path d="M6 9h12"/></svg>';

    const rowsHtml = sorted.map((e) => {
      const isExpense = e.type === 'expense';
      const amt = formatCurrencyAmount(isExpense ? -e.amount : e.amount, { signed: true });
      return `
        <tr>
          <td class="print-cell-strong print-cell-nowrap">${escapeHtml(e.date)}</td>
          <td class="print-cell-nowrap"><span class="print-pill ${isExpense ? 'print-pill--expense' : 'print-pill--income'}">${isExpense ? 'Egreso' : 'Ingreso'}</span></td>
          <td>${escapeHtml(e.category)}</td>
          <td>
            <div class="print-cell-strong">${escapeHtml(e.activity || 'General')}</div>
            ${e.description ? `<div class="print-cell-sub">${escapeHtml(e.description)}</div>` : ''}
          </td>
          <td>${escapeHtml(e.responsible || '—')}</td>
          <td class="print-cell-num print-cell-strong" style="color:${isExpense ? '#b91c1c' : '#15803d'} !important;">${escapeHtml(amt)}</td>
        </tr>
      `;
    }).join('');

    const categoryRows = Object.entries(summary.byCategory || {}).map(([cat, vals]) => `
      <tr>
        <td class="print-cell-strong">${escapeHtml(cat)}</td>
        <td class="print-cell-num" style="color:#15803d !important;">${escapeHtml(formatCurrencyAmount(vals.income))}</td>
        <td class="print-cell-num" style="color:#b91c1c !important;">${escapeHtml(formatCurrencyAmount(vals.expense))}</td>
        <td class="print-cell-num print-cell-strong">${escapeHtml(formatCurrencyAmount(vals.balance, { signed: true }))}</td>
      </tr>
    `).join('');

    return `
      <div class="print-doc print-doc--sans print-document">
        <div class="print-top-bar"></div>
        <header class="print-masthead">
          <div class="print-masthead-brand">
            <div class="print-emblem" aria-hidden="true">${emblemSvg}</div>
            <div class="print-brand-text">
              <div class="print-institution">${escapeHtml(schoolName)}</div>
              <h1 class="print-doc-title">Resumen de Finanzas y Colectas</h1>
            </div>
          </div>
          <div class="print-masthead-meta">
            <span class="print-doc-badge">Gestión Pastoral</span>
            <div class="print-doc-meta">Emitido: ${escapeHtml(today)} &middot; ${summary.count} ${summary.count === 1 ? 'movimiento' : 'movimientos'}</div>
          </div>
        </header>

        <div class="print-kpi-grid">
          <div class="print-kpi-card print-kpi-card--income">
            <div class="print-kpi-label">Total Ingresos</div>
            <div class="print-kpi-value print-kpi-value--positive">${escapeHtml(formatCurrencyAmount(summary.totalIncome))}</div>
          </div>
          <div class="print-kpi-card print-kpi-card--expense">
            <div class="print-kpi-label">Total Egresos</div>
            <div class="print-kpi-value print-kpi-value--negative">${escapeHtml(formatCurrencyAmount(summary.totalExpense))}</div>
          </div>
          <div class="print-kpi-card print-kpi-card--amber">
            <div class="print-kpi-label">Saldo / Balance Neto</div>
            <div class="print-kpi-value ${summary.balance < 0 ? 'print-kpi-value--negative' : ''}">${escapeHtml(formatCurrencyAmount(summary.balance, { signed: true }))}</div>
          </div>
        </div>

        <h2 class="print-section-heading">Detalle de Movimientos</h2>
        <table class="print-table">
          <thead>
            <tr>
              <th style="width:14%;">Fecha</th>
              <th style="width:12%;">Tipo</th>
              <th style="width:17%;">Categoría</th>
              <th style="width:27%;">Actividad / Detalle</th>
              <th style="width:15%;">Responsable</th>
              <th style="width:15%; text-align:right;">Monto</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml || '<tr><td colspan="6" class="print-empty">No hay movimientos financieros registrados.</td></tr>'}
          </tbody>
        </table>

        ${categoryRows ? `
          <h2 class="print-section-heading">Desglose por Categoría</h2>
          <table class="print-table">
            <thead>
              <tr>
                <th style="width:43%;">Categoría</th>
                <th style="width:19%; text-align:right;">Ingresos</th>
                <th style="width:19%; text-align:right;">Egresos</th>
                <th style="width:19%; text-align:right;">Balance</th>
              </tr>
            </thead>
            <tbody>${categoryRows}</tbody>
          </table>
        ` : ''}

        <div class="print-signatures">
          <div class="print-signature-box">
            <div class="print-signature-line">Coordinación de Pastoral</div>
          </div>
          <div class="print-signature-box">
            <div class="print-signature-line">V&deg;B&deg; Administración / Dirección</div>
          </div>
        </div>

        <footer class="print-doc-footer">
          <span>${escapeHtml(schoolName)}<span class="print-footer-dot">&middot;</span>Rendición de Finanzas y Colectas<span class="print-footer-dot">&middot;</span>${escapeHtml(today)}</span>
          <span>Organizador Pastoral</span>
        </footer>
      </div>
    `;
  }

  const PastoralFinance = {
    FINANCE_CATEGORIES,
    parsePositiveAmount,
    normalizeFinanceEntry,
    computeFinanceSummary,
    formatCurrencyAmount,
    buildFinanceCsv,
    buildFinancePrintHtml
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PastoralFinance;
  }
  if (global) {
    global.PastoralFinance = PastoralFinance;
  }
})(typeof window !== 'undefined' ? window : globalThis);
