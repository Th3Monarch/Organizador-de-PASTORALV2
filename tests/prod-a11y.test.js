'use strict';

/**
 * tests/prod-a11y.test.js
 * Pruebas unitarias y estructurales de accesibilidad WCAG 2.1 AA (IMP-PROD-14).
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let failed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}\n    ${err.stack || err.message}`);
  }
}

test('viewport de web/app/index.html permite zoom (sin user-scalable=no ni maximum-scale=1)', () => {
  const html = read('web/app/index.html');
  const vpMatch = html.match(/<meta[^>]+name=["']viewport["'][^>]*>/i);
  assert(vpMatch, 'Falta <meta name="viewport">');
  const vp = vpMatch[0];
  assert(!/user-scalable\s*=\s*no/i.test(vp), `Viewport no debe tener user-scalable=no: ${vp}`);
  assert(!/maximum-scale\s*=\s*1(\.0)?/i.test(vp), `Viewport no debe bloquear zoom con maximum-scale=1: ${vp}`);
});

test('styles-base.css no aplica user-select:none global sobre body y define sección /* === a11y === */ con :focus-visible', () => {
  const css = read('web/app/styles-base.css');
  const htmlBodyMatch = css.match(/html,\s*body\s*\{[\s\S]*?\}/);
  assert(htmlBodyMatch, 'Debe existir regla html, body');
  assert(!/user-select\s*:\s*none/i.test(htmlBodyMatch[0]), 'html, body no debe tener user-select: none global');

  assert(css.includes('/* === a11y === */'), 'Debe existir la sección /* === a11y === */ al final de styles.css');
  const a11ySection = css.slice(css.indexOf('/* === a11y === */'));
  assert(a11ySection.includes(':focus-visible'), 'Sección a11y debe definir reglas :focus-visible');
  assert(a11ySection.includes('.cloud-widget-name'), 'Sección a11y debe corregir contraste de .cloud-widget-name');
  assert(a11ySection.includes('--text-muted'), 'Sección a11y debe corregir contraste de --text-muted en light y dark');
  assert(css.includes('@media print'), 'Debe mantenerse @media print intacto');
});

test('todos los modales estáticos en web/app/index.html tienen role="dialog", aria-modal="true" y aria-labelledby/label', () => {
  const html = read('web/app/index.html');
  const backdrops = html.match(/<div\b[^>]*class="[^"]*modal-backdrop[^"]*"[^>]*>/g) || [];
  assert(backdrops.length >= 16, `Se esperaban >= 16 modales, encontrados ${backdrops.length}`);
  for (const tag of backdrops) {
    const idMatch = tag.match(/\bid="([^"]+)"/);
    const modalId = idMatch ? idMatch[1] : tag;
    assert(/role="dialog"/.test(tag), `Modal ${modalId} debe tener role="dialog"`);
    assert(/aria-modal="true"/.test(tag), `Modal ${modalId} debe tener aria-modal="true"`);
    const labelledBy = tag.match(/aria-labelledby="([^"]+)"/);
    const label = tag.match(/aria-label="([^"]+)"/);
    assert(labelledBy || label, `Modal ${modalId} debe tener aria-labelledby o aria-label`);
    if (labelledBy) {
      const refId = labelledBy[1];
      assert(html.includes(`id="${refId}"`), `Modal ${modalId} referencia id="${refId}" inexistente`);
    }
  }
  const drawerMatch = html.match(/<div\b[^>]*id="cal-day-drawer"[^>]*>/);
  assert(drawerMatch, 'Debe existir #cal-day-drawer');
  assert(/role="dialog"/.test(drawerMatch[0]) && /aria-modal="true"/.test(drawerMatch[0]), '#cal-day-drawer debe tener role="dialog" y aria-modal="true"');
});

test('controles sin etiqueta visible e icon-buttons en web/app/index.html tienen aria-label', () => {
  const html = read('web/app/index.html');
  const requiredIds = [
    'notes-search-input', 'events-search-input', 'tasks-search-input',
    'tasks-priority-filter', 'community-search-input', 'scripts-search-input',
    'songs-search-input', 'chat-image-input', 'chat-textarea',
    'omnisearch-input', 'models-filter-input', 'note-editor-input-body',
    'modal-close-btn', 'cloud-sync-modal-close-btn', 'repertoire-modal-close-btn',
    'cal-prev-btn', 'cal-next-btn', 'chat-btn-send'
  ];
  for (const id of requiredIds) {
    const tagMatch = html.match(new RegExp(`<[^>]+id="${id}"[^>]*>`));
    assert(tagMatch, `Falta elemento id="${id}"`);
    assert(/aria-label="[^"]+"/.test(tagMatch[0]), `Elemento #${id} debe tener aria-label`);
  }

  for (const id of ['sidebar-cloud-widget', 'saint-image-container', 'image-upload-dropzone']) {
    const tagMatch = html.match(new RegExp(`<[^>]+id="${id}"[^>]*>`));
    assert(tagMatch, `Falta elemento id="${id}"`);
    assert(/role="button"/.test(tagMatch[0]) && /tabindex="0"/.test(tagMatch[0]), `#${id} debe tener role="button" y tabindex="0"`);
  }
});

test('app-core.js implementa gestor de foco de modales, Escape universal, teclado en tarjetas y aria-label en tareas', () => {
  const appJs = read('web/app/app-core.js');
  assert(appJs.includes('setupModalAccessibility'), 'app.js debe definir setupModalAccessibility');
  assert(appJs.includes('getModalFocusables'), 'app.js debe implementar focus trap con getModalFocusables');
  assert(appJs.includes('makeKeyboardClickable'), 'app.js debe definir makeKeyboardClickable para tarjetas/ítems');
  assert(appJs.includes("e.key === 'Tab'"), 'app.js debe interceptar Tab/Shift+Tab en modales');
  assert(appJs.includes('cloud-sync-modal'), 'app.js debe cerrar cloud-sync-modal con Escape');
  assert(appJs.includes('mass-repertoire-modal'), 'app.js debe cerrar mass-repertoire-modal con Escape');
  assert(appJs.includes('pastoral-batch-preview-modal'), 'app.js debe soportar cierre de pastoral-batch-preview-modal con Escape');
  assert(!appJs.includes("'cloud-auth-modal'"), 'No debe quedar el id erróneo cloud-auth-modal en Escape');
  assert(/data-task-id="\$\{t\.id\}"[^>]*aria-label=/.test(appJs), 'Checkbox de tareas del dashboard debe incluir aria-label');
  assert(/class="task-checkbox"\s+aria-label=/.test(appJs), 'Checkbox de vista Tareas debe incluir aria-label');
});

test('módulos dinámicos de modal (pastoral-batch-import.js y pastoral-projector.js) tienen atributos dialog y paridad', () => {
  const batchWeb = read('web/app/pastoral-batch-import.js');
  const batchDesk = read('renderer/pastoral-batch-import.js');
  assert.strictEqual(batchWeb.replace(/\r\n/g, '\n'), batchDesk.replace(/\r\n/g, '\n'), 'pastoral-batch-import.js debe ser idéntico entre web/app y renderer');
  assert(batchWeb.includes("'role', 'dialog'") && batchWeb.includes("'aria-modal', 'true'"), 'pastoral-batch-preview-modal debe declarar role="dialog" y aria-modal="true"');
  assert(batchWeb.includes("e.key === 'Escape'"), 'pastoral-batch-import.js debe cerrar con Escape');

  const projWeb = read('web/app/pastoral-projector.js');
  const projDesk = read('renderer/pastoral-projector.js');
  assert.strictEqual(projWeb.replace(/\r\n/g, '\n'), projDesk.replace(/\r\n/g, '\n'), 'pastoral-projector.js debe ser idéntico entre web/app y renderer');
  assert(projWeb.includes("'role', 'dialog'") && projWeb.includes("'aria-modal', 'true'"), 'pastoral-projector-overlay debe declarar role="dialog" y aria-modal="true"');
});

test('axe-known-critical.json sin excepciones y a11y.spec.js valida critical y serious', () => {
  const known = JSON.parse(read('tests/e2e/axe-known-critical.json'));
  assert.deepStrictEqual(known, [], 'axe-known-critical.json debe quedar vacío ([])');
  const spec = read('tests/e2e/a11y.spec.js');
  assert(spec.includes("'serious'") && spec.includes("'critical'"), 'a11y.spec.js debe validar violaciones serious y critical');
});

if (failed > 0) {
  console.error(`${failed} prueba(s) de a11y fallaron`);
  process.exit(1);
}
console.log('prod-a11y: OK');
