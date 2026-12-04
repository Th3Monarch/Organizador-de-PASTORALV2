/**
 * pastoral-undo.js
 * Administrador modular de Deshacer (Ctrl+Z + Toast interactivo de 7s)
 * para Organizador de Pastoral 2.6.0.
 *
 * Autor: Manuel Guia
 */

(function (global) {
  'use strict';

  function cloneUndoPayload(val) {
    if (val === null || typeof val !== 'object') return val;
    try {
      return JSON.parse(JSON.stringify(val));
    } catch (_) {
      if (Array.isArray(val)) return val.slice();
      return Object.assign({}, val);
    }
  }

  function createUndoStack(maxItems = 20) {
    const limit = (typeof maxItems === 'number' && Number.isFinite(maxItems) && maxItems > 0)
      ? Math.floor(maxItems)
      : 20;
    const entries = [];

    function normalizeEntry(entry) {
      if (!entry || typeof entry.module !== 'string' || !entry.module.trim() || entry.item === undefined || entry.item === null) {
        return null;
      }
      const mod = entry.module.trim();
      const rawIdx = entry.index;
      const safeIndex = (typeof rawIdx === 'number' && Number.isFinite(rawIdx) && rawIdx >= 0)
        ? Math.floor(rawIdx)
        : 0;
      const extraIds = Array.isArray(entry.extraDeletedIds)
        ? [...new Set(entry.extraDeletedIds.filter(Boolean).map(String))]
        : [];
      const normalized = {
        id: entry.id || ('undo_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6)),
        module: mod,
        label: entry.label || entry.item.title || entry.item.name || 'Elemento',
        item: cloneUndoPayload(entry.item),
        index: safeIndex,
        extraDeletedIds: extraIds,
        timestamp: typeof entry.timestamp === 'number' ? entry.timestamp : Date.now()
      };
      if (entry.meta && typeof entry.meta === 'object') {
        normalized.meta = cloneUndoPayload(entry.meta);
      }
      return normalized;
    }

    return {
      push(entry) {
        const normalized = normalizeEntry(entry);
        if (!normalized) return null;
        entries.push(normalized);
        while (entries.length > limit) {
          entries.shift();
        }
        return normalized;
      },
      restoreEntry(entry, position = entries.length) {
        if (!entry) return false;
        const pos = Math.min(Math.max(0, position), entries.length);
        entries.splice(pos, 0, entry);
        while (entries.length > limit) {
          entries.shift();
        }
        return true;
      },
      pop() {
        return entries.length > 0 ? entries.pop() : null;
      },
      peek() {
        return entries.length > 0 ? entries[entries.length - 1] : null;
      },
      peekByModule(moduleName) {
        const mod = String(moduleName || '').trim();
        if (!mod) return null;
        for (let i = entries.length - 1; i >= 0; i--) {
          if (entries[i].module === mod) return entries[i];
        }
        return null;
      },
      popByModule(moduleName) {
        const mod = String(moduleName || '').trim();
        if (!mod) return null;
        for (let i = entries.length - 1; i >= 0; i--) {
          if (entries[i].module === mod) {
            return entries.splice(i, 1)[0];
          }
        }
        return null;
      },
      size() {
        return entries.length;
      },
      sizeByModule(moduleName) {
        const mod = String(moduleName || '').trim();
        if (!mod) return 0;
        return entries.filter(e => e.module === mod).length;
      },
      list() {
        return entries.slice();
      },
      clear() {
        entries.length = 0;
      },
      clearModule(moduleName) {
        const mod = String(moduleName || '').trim();
        if (!mod) return 0;
        let removed = 0;
        for (let i = entries.length - 1; i >= 0; i--) {
          if (entries[i].module === mod) {
            entries.splice(i, 1);
            removed++;
          }
        }
        return removed;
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
    const safeDuration = (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0) ? durationMs : 7000;
    let activeToastEl = null;
    let activeTimer = null;
    let fadeTimer = null;
    let isRestoring = false;
    let unbindKeyboardFn = null;

    function dismissActiveToast() {
      if (activeTimer) {
        clearTimeout(activeTimer);
        activeTimer = null;
      }
      if (fadeTimer) {
        clearTimeout(fadeTimer);
        fadeTimer = null;
      }
      if (activeToastEl && activeToastEl.parentNode) {
        activeToastEl.remove();
      }
      activeToastEl = null;
    }

    async function executeRestore(entry, restorePos) {
      if (!entry || isRestoring) return false;
      isRestoring = true;
      dismissActiveToast();
      try {
        if (typeof onRestore === 'function') {
          await onRestore(entry);
        }
        if (typeof notify === 'function') {
          notify(`Restaurado: "${entry.label}"`, 'success');
        }
        return true;
      } catch (err) {
        stack.restoreEntry(entry, restorePos);
        if (typeof notify === 'function') {
          notify(`No se pudo deshacer "${entry.label}": ${err?.message || 'Error'}`, 'error');
        }
        return false;
      } finally {
        isRestoring = false;
      }
    }

    async function undoLatest() {
      if (isRestoring) return false;
      const pos = stack.size() - 1;
      const entry = stack.pop();
      if (!entry) return false;
      return executeRestore(entry, pos);
    }

    async function undoModule(moduleName) {
      if (isRestoring) return false;
      const all = stack.list();
      const target = stack.peekByModule(moduleName);
      if (!target) return false;
      const pos = all.lastIndexOf(target);
      const popped = stack.popByModule(moduleName);
      if (!popped) return false;
      return executeRestore(popped, pos >= 0 ? pos : stack.size());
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
          fadeTimer = setTimeout(() => {
            if (activeToastEl === toast) {
              dismissActiveToast();
            }
          }, 250);
        }
      }, safeDuration);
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
      if (typeof unbindKeyboardFn === 'function') {
        unbindKeyboardFn();
      }
      const handler = (e) => {
        if (!e || e.altKey || !e.key) return;
        const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
        const isEditable = tag === 'input' || tag === 'textarea' || tag === 'select' || (e.target && e.target.isContentEditable);
        if (isEditable) return;
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && String(e.key).toLowerCase() === 'z') {
          if (stack.size() > 0 && !isRestoring) {
            e.preventDefault();
            undoLatest();
          }
        }
      };
      document.addEventListener('keydown', handler);
      unbindKeyboardFn = () => {
        document.removeEventListener('keydown', handler);
        unbindKeyboardFn = null;
      };
      return unbindKeyboardFn;
    }

    return {
      pushAndNotify,
      undoLatest,
      undoModule,
      canUndo: () => stack.size() > 0,
      size: () => stack.size(),
      sizeByModule: (moduleName) => stack.sizeByModule(moduleName),
      peek: () => stack.peek(),
      clear: () => {
        dismissActiveToast();
        stack.clear();
      },
      clearModule: (moduleName) => {
        const top = stack.peek();
        if (top && top.module === String(moduleName || '').trim()) {
          dismissActiveToast();
        }
        return stack.clearModule(moduleName);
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
