/**
 * pastoral-undo.js
 * Administrador modular de Deshacer (Ctrl+Z + Toast interactivo de 7s)
 * para Organizador de Pastoral 2.6.0.
 *
 * Autor: Manuel Guia
 */

(function (global) {
  'use strict';

  function createUndoStack(maxItems = 20) {
    const entries = [];
    return {
      push(entry) {
        if (!entry || !entry.module || !entry.item) return null;
        const normalized = {
          id: 'undo_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
          module: entry.module,
          label: entry.label || entry.item.title || entry.item.name || 'Elemento',
          item: JSON.parse(JSON.stringify(entry.item)),
          index: typeof entry.index === 'number' ? entry.index : 0,
          extraDeletedIds: Array.isArray(entry.extraDeletedIds) ? [...entry.extraDeletedIds] : [],
          timestamp: Date.now()
        };
        entries.push(normalized);
        if (entries.length > maxItems) {
          entries.shift();
        }
        return normalized;
      },
      pop() {
        return entries.length > 0 ? entries.pop() : null;
      },
      peek() {
        return entries.length > 0 ? entries[entries.length - 1] : null;
      },
      size() {
        return entries.length;
      },
      clear() {
        entries.length = 0;
      }
    };
  }

  function escapeHtmlLocal(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function createUndoManager({ onRestore, notify, containerId = 'toast-container', durationMs = 7000, maxItems = 20 } = {}) {
    const stack = createUndoStack(maxItems);
    let activeToastEl = null;
    let activeTimer = null;

    function dismissActiveToast() {
      if (activeTimer) {
        clearTimeout(activeTimer);
        activeTimer = null;
      }
      if (activeToastEl && activeToastEl.parentNode) {
        activeToastEl.remove();
      }
      activeToastEl = null;
    }

    async function undoLatest() {
      const entry = stack.pop();
      if (!entry) return false;
      dismissActiveToast();
      if (typeof onRestore === 'function') {
        await onRestore(entry);
      }
      if (typeof notify === 'function') {
        notify(`Restaurado: "${entry.label}"`, 'success');
      }
      return true;
    }

    function showUndoToast(entry) {
      if (typeof document === 'undefined' || !entry) return;
      const container = document.getElementById(containerId);
      if (!container) return;

      dismissActiveToast();
      const toast = document.createElement('div');
      toast.className = 'toast toast-undo';
      toast.setAttribute('role', 'status');
      toast.innerHTML = `
        <span class="toast-undo-msg">Eliminado: <strong>${escapeHtmlLocal(entry.label)}</strong></span>
        <button type="button" class="toast-undo-btn" title="Ctrl+Z">Deshacer</button>
      `;

      const btn = toast.querySelector('.toast-undo-btn');
      if (btn) {
        btn.addEventListener('click', () => {
          undoLatest();
        });
      }

      container.appendChild(toast);
      activeToastEl = toast;

      activeTimer = setTimeout(() => {
        if (activeToastEl === toast) {
          toast.classList.add('removing');
          setTimeout(() => dismissActiveToast(), 250);
        }
      }, durationMs);
    }

    function pushAndNotify(entry) {
      const saved = stack.push(entry);
      if (saved) {
        showUndoToast(saved);
      }
      return saved;
    }

    function bindKeyboardShortcut() {
      if (typeof document === 'undefined') return () => {};
      const handler = (e) => {
        const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
        const isEditable = tag === 'input' || tag === 'textarea' || tag === 'select' || (e.target && e.target.isContentEditable);
        if (isEditable) return;
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
          if (stack.size() > 0) {
            e.preventDefault();
            undoLatest();
          }
        }
      };
      document.addEventListener('keydown', handler);
      return () => document.removeEventListener('keydown', handler);
    }

    return {
      pushAndNotify,
      undoLatest,
      canUndo: () => stack.size() > 0,
      size: () => stack.size(),
      clear: () => {
        dismissActiveToast();
        stack.clear();
      },
      bindKeyboardShortcut
    };
  }

  const PastoralUndo = {
    createUndoStack,
    createUndoManager
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PastoralUndo;
  }
  if (global) {
    global.PastoralUndo = PastoralUndo;
  }
})(typeof window !== 'undefined' ? window : globalThis);
