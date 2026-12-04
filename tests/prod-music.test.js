/**
 * tests/prod-music.test.js
 * Pruebas unitarias y de integración para Modo Atril profesional, cejilla y parser de acordes.
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SongData = require(path.join(ROOT, 'song-data.js'));
const Projector = require(path.join(ROOT, 'renderer/pastoral-projector.js'));
const Exports = require(path.join(ROOT, 'renderer/pastoral-exports.js'));

let passed = 0;
function check(label, fn) {
  fn();
  passed++;
  console.log(`  PASS  ${label}`);
}

console.log('\n=== Pruebas Music: Atril Profesional + Cejilla ===\n');

// 1. Acordes compuestos y raíces latinas en song-data.js
check('1. song-data.js transpone acordes compuestos, bajos con #/b y raíces latinas', () => {
  // Regresión test 6
  assert.strictEqual(SongData.transposeChord('C', 2), 'D');
  assert.strictEqual(SongData.transposeChord('D/F#', 1), 'Eb/G');
  assert.strictEqual(SongData.formatChordNotation('C#m7', 'latin'), 'Do#m7');

  // Bug GM7 -> SolMi7 corregido
  assert.strictEqual(SongData.formatChordNotation('GM7', 'latin'), 'SolM7');
  assert.strictEqual(SongData.formatChordNotation('Gmaj7', 'latin'), 'Solmaj7');
  assert.strictEqual(SongData.formatChordNotation('Badd9', 'latin'), 'Siadd9');
  assert.strictEqual(SongData.formatChordNotation('G7/B', 'latin'), 'Sol7/Si');
  assert.strictEqual(SongData.formatChordNotation('Ddim7', 'latin'), 'Redim7');
  assert.strictEqual(SongData.formatChordNotation('Eaug', 'latin'), 'Miaug');
  assert.strictEqual(SongData.formatChordNotation('Asus4/E', 'latin'), 'Lasus4/Mi');

  // Raíces latinas de entrada -> anglo y transposición
  assert.strictEqual(SongData.formatChordNotation('SolM7/Si', 'anglo'), 'GM7/B');
  assert.strictEqual(SongData.formatChordNotation('Do#m7', 'anglo'), 'C#m7');
  assert.strictEqual(SongData.transposeChord('Do', 2), 'Re');
  assert.strictEqual(SongData.transposeChord('SolM7', 2), 'LaM7');
  assert.strictEqual(SongData.transposeChord('Re/Fa#', 1), 'Mib/Sol');
  assert.strictEqual(SongData.transposeChord('Sibadd9', 2), 'Doadd9');
  assert.strictEqual(SongData.transposeChord('Lam7/Sol', -2), 'Solm7/Fa');
  assert.strictEqual(SongData.transposeChord('Cmaj7', 5), 'Fmaj7');
  assert.strictEqual(SongData.transposeChord('G7sus4', 2), 'A7sus4');
  assert.strictEqual(SongData.transposeChord('C6/9', 2), 'D6/9');
  assert.strictEqual(SongData.transposeChord('Bm7b5', 1), 'Cm7b5');
});

// 2. [Bis], [x2] y [CORO] no son acordes
check('2. [Bis], [x2] y [CORO] no se interpretan como acordes ni se deforman', () => {
  const input = '[CORO]\n[GM7]Alabemos al [D7/F#]Señor [Bis]\n[Solm7]Cantemos [Badd9]siempre [x2]';

  const transposed = SongData.transposeText(input, 2);
  assert(transposed.includes('[AM7]Alabemos'), 'GM7 debe transponerse a AM7');
  assert(transposed.includes('[E7/G#]Señor'), 'D7/F# debe transponerse a E7/G#');
  assert(transposed.includes('[Lam7]Cantemos'), 'Solm7 debe transponerse a Lam7');
  assert(transposed.includes('[C#add9]siempre'), 'Badd9 debe transponerse a C#add9');
  assert(transposed.includes('[CORO]') && transposed.includes('[Bis]') && transposed.includes('[x2]'));
  assert(!transposed.includes('Siis'), 'No debe convertir [Bis] en Siis');

  const stripped = SongData.stripChords(input);
  assert(stripped.includes('[CORO]') && stripped.includes('[Bis]') && stripped.includes('[x2]'));
  assert(!stripped.includes('[GM7]') && !stripped.includes('[D7/F#]') && !stripped.includes('[Solm7]'));

  const parsed = SongData.parseChordLyrics(input, 0, 'latin');
  assert.deepStrictEqual(parsed.chordsUsed, ['SolM7', 'Re7/Fa#', 'Solm7', 'Siadd9']);
  const fullLineText = parsed.sections[0].lines
    .filter(l => l.type === 'line')
    .map(l => l.tokens.map(t => t.text).join(''))
    .join('\n');
  assert(fullLineText.includes('[Bis]') && fullLineText.includes('[x2]'));
});

// 3. Modo Atril en pastoral-projector.js: columnas inline-block, sílaba exacta, sin partir palabras y sin [Bis]->Siis
check('3. Modo Atril apila acordes sobre la sílaba exacta sin partir palabras ni mutar [Bis]', () => {
  const lyrics = '[CORO]\nCanten a[D]le[A]lu[G]ya [GM7]siempre [Bis] [x2]';

  // Probar standalone (sin SongData) y con SongData explícito
  for (const lib of [null, SongData]) {
    const html = Projector.renderLyricsLinesHtml(lyrics, {
      showChords: true,
      semitones: 0,
      capo: 0,
      notation: 'latin',
      songDataLib: lib
    });

    assert(!html.includes('Siis'), 'Nunca debe producir Siis a partir de [Bis]');
    assert(!html.includes('SolMi7'), 'Nunca debe producir SolMi7 a partir de GM7');
    assert(html.includes('SolM7'), 'GM7 debe renderizarse como SolM7');
    assert(html.includes('[Bis]') && html.includes('[x2]'), 'Debe conservar [Bis] y [x2] en la letra');

    // Verificar que "aleluya" completa vive dentro de un único .proj-word sin separarse entre palabras
    const wordMatches = html.match(/<span class="proj-word">[\s\S]*?<\/span>(?=\s|$|<\/div>)/g) || [];
    const aleluyaWord = wordMatches.find(w => w.includes('le') && w.includes('lu') && w.includes('ya'));
    assert(aleluyaWord, 'La palabra "aleluya" completa debe estar agrupada dentro de un solo .proj-word');
    assert(aleluyaWord.includes('class="proj-chord-col"'), 'Debe usar columnas .proj-chord-col');
    assert(aleluyaWord.includes('>Re<') && aleluyaWord.includes('>le<'), 'Re debe ir apilado sobre "le"');
    assert(aleluyaWord.includes('>La<') && aleluyaWord.includes('>lu<'), 'La debe ir apilado sobre "lu"');
    assert(aleluyaWord.includes('>Sol<') && aleluyaWord.includes('>ya<'), 'Sol debe ir apilado sobre "ya"');
  }

  // stripSongChords también debe respetar [Bis], [x2] y compuestos/latinos
  const cleaned = Projector.stripSongChords('[CORO]\n[GM7]Cristo [Do#m7]vive [Bis] [x2]');
  assert(cleaned.includes('[CORO]') && cleaned.includes('[Bis]') && cleaned.includes('[x2]'));
  assert(!cleaned.includes('[GM7]') && !cleaned.includes('[Do#m7]'));
});

// 4. Cejilla en renderLyricsLinesHtml y openProjector (sesión + song.capo)
check('4. Selector de cejilla 0-7: muestra Cejilla N, transpone -N sin cambiar tono que suena y recuerda en sesión', () => {
  const htmlCapo = Projector.renderLyricsLinesHtml('[E]Santo [B7]es el [C#m7]Señor', {
    showChords: true,
    semitones: 0,
    capo: 2,
    notation: 'anglo',
    songDataLib: SongData
  });
  assert(htmlCapo.includes('Cejilla 2'), 'Debe mostrar "Cejilla 2"');
  assert(htmlCapo.includes('>D<') && htmlCapo.includes('>A7<') && htmlCapo.includes('>Bm7<'), 'Posiciones deben transponerse -2 semitonos');

  // Mock DOM mínimo para probar openProjector end-to-end
  function makeMockElement(tag) {
    const listeners = {};
    const children = [];
    const el = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      style: {},
      dataset: {},
      value: '0',
      textContent: '',
      _innerHTML: '',
      children,
      classList: {
        _set: new Set(),
        toggle(c, f) { if (f === undefined ? !this._set.has(c) : f) this._set.add(c); else this._set.delete(c); },
        add(c) { this._set.add(c); },
        remove(c) { this._set.delete(c); },
        contains(c) { return this._set.has(c); }
      },
      addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
      dispatchEvent(ev) {
        (listeners[ev.type] || []).forEach(fn => fn({ target: el, ...ev }));
      },
      querySelector(sel) {
        if (!sel.startsWith('#')) return null;
        const id = sel.slice(1);
        return findById(el, id);
      },
      querySelectorAll() { return []; },
      remove() { el._removed = true; }
    };
    Object.defineProperty(el, 'innerHTML', {
      get() { return el._innerHTML; },
      set(v) {
        el._innerHTML = String(v);
        // Construir nodos clave para querySelector
        el._byId = {};
        const ids = ['proj-mode-badge', 'proj-song-title', 'proj-song-sub', 'proj-mode-projector', 'proj-mode-atril', 'proj-chord-controls', 'proj-trans-down', 'proj-key-pill', 'proj-trans-up', 'proj-notation-btn', 'proj-capo-select', 'proj-capo-save', 'proj-font-down', 'proj-font-up', 'proj-autoscroll-toggle', 'proj-autoscroll-speed', 'proj-fullscreen-btn', 'proj-close-btn', 'proj-setlist-bar', 'proj-stage', 'proj-lyrics-canvas', 'proj-prev-btn', 'proj-counter', 'proj-next-btn'];
        ids.forEach(id => {
          if (el._innerHTML.includes(`id="${id}"`)) {
            const node = makeMockElement(id.includes('select') ? 'select' : 'div');
            node.id = id;
            el._byId[id] = node;
          }
        });
      }
    });
    return el;
  }

  function findById(root, id) {
    if (root.id === id) return root;
    if (root._byId && root._byId[id]) return root._byId[id];
    return null;
  }

  const bodyChildren = [];
  const docListeners = {};
  const prevDoc = global.document;
  const prevSongData = global.PastoralSongData;
  global.PastoralSongData = SongData;
  global.document = {
    body: {
      appendChild(n) { bodyChildren.push(n); },
      contains(n) { return bodyChildren.includes(n) && !n._removed; }
    },
    getElementById(id) {
      for (const c of bodyChildren) {
        if (!c._removed) {
          const found = findById(c, id);
          if (found) return found;
        }
      }
      return null;
    },
    createElement: (tag) => makeMockElement(tag),
    addEventListener(ev, fn) { (docListeners[ev] = docListeners[ev] || []).push(fn); },
    removeEventListener() {}
  };

  try {
    const song = { id: 'song-capo-test', title: 'Prueba Cejilla', key: 'E', lyricsWithChords: '[E]Gloria [B7]a [C#m7]Dios' };
    let savedEvent = null;
    const handle1 = Projector.openProjector(song, {
      initialMode: 'atril',
      notation: 'anglo',
      onSaveCapo: (s, c) => { savedEvent = { id: s.id, capo: c }; }
    });

    const overlay1 = bodyChildren[bodyChildren.length - 1];
    const subEl = overlay1.querySelector('#proj-song-sub');
    const capoSel = overlay1.querySelector('#proj-capo-select');
    const capoSave = overlay1.querySelector('#proj-capo-save');
    const canvas1 = overlay1.querySelector('#proj-lyrics-canvas');

    assert(subEl.textContent.includes('Tono: E'), 'Inicialmente debe mostrar Tono: E');
    assert(overlay1._innerHTML.includes('value="7">Cejilla 7</option>'), 'Selector de cejilla debe cubrir 0-7');

    // Cambiar cejilla a 2
    capoSel.value = '2';
    capoSel.dispatchEvent({ type: 'change' });

    assert(subEl.textContent.includes('Tono: E'), 'El tono que suena (Tono: E) NO debe cambiar con la cejilla');
    assert(subEl.textContent.includes('Cejilla 2'), 'Debe mostrar Cejilla 2 en subtítulo');
    assert(canvas1.innerHTML.includes('>D<') && canvas1.innerHTML.includes('>A7<') && canvas1.innerHTML.includes('>Bm7<'), 'Posiciones en canvas deben bajar -2 semitonos');

    handle1.close();

    // Reabrir sin pasar options.capo -> debe recordar Cejilla 2 en la sesión
    const handle2 = Projector.openProjector({ ...song }, { initialMode: 'atril', notation: 'anglo' });
    const overlay2 = bodyChildren[bodyChildren.length - 1];
    assert.strictEqual(overlay2.querySelector('#proj-capo-select').value, '2', 'Debe recordar cejilla 2 en la sesión');
    assert(overlay2.querySelector('#proj-song-sub').textContent.includes('Cejilla 2'));
    handle2.close();

    // Guardar opcionalmente en song.capo
    const handle3 = Projector.openProjector(song, {
      initialMode: 'atril',
      notation: 'anglo',
      onSaveCapo: (s, c) => { savedEvent = { id: s.id, capo: c }; }
    });
    const overlay3 = bodyChildren[bodyChildren.length - 1];
    overlay3.querySelector('#proj-capo-select').value = '4';
    overlay3.querySelector('#proj-capo-select').dispatchEvent({ type: 'change' });
    overlay3.querySelector('#proj-capo-save').dispatchEvent({ type: 'click' });
    assert.strictEqual(song.capo, 4, 'Guardar debe escribir song.capo = 4');
    assert.deepStrictEqual(savedEvent, { id: 'song-capo-test', capo: 4 });
    handle3.close();
  } finally {
    global.document = prevDoc;
    global.PastoralSongData = prevSongData;
  }
});

// 5. Hoja impresa con Cejilla, delegación en app.js, CSS, paridad y cero lookbehinds
check('5. Hoja impresa muestra "Tono: X (Cejilla N)", app.js delega y CSS/paridad válidos', () => {
  // Simular la lógica de printSongSheet con PastoralSongData + PastoralExports
  const song = { title: 'Canto con Cejilla', category: 'Entrada', key: 'E', capo: 2, lyricsWithChords: '[E]Santo [B7]Dios' };
  const semitones = 0;
  const capo = 2;
  const parsed = SongData.parseChordLyrics(song.lyricsWithChords, semitones - capo, 'latin');
  const soundingKey = SongData.formatChordNotation(SongData.transposeChord(song.key, semitones), 'latin');
  const html = Exports.buildSongSheetPrintHtml(song, {
    schoolName: 'Colegio Prueba',
    parsed,
    keyDisplay: `${soundingKey} (Cejilla ${capo})`,
    withChords: true
  });
  assert(html.includes('Tono: <strong>Mi (Cejilla 2)</strong>'), 'Hoja impresa debe mostrar Tono: X (Cejilla N)');
  assert(html.includes('>Re<') && html.includes('>La7<'), 'Hoja impresa debe mostrar posiciones transpuestas -2');

  // Verificar delegación y cejilla en web/app/app.js
  const appSrc = fs.readFileSync(path.join(ROOT, 'web/app/app-core.js'), 'utf8');
  assert(appSrc.includes('window.PastoralSongData.formatChordNotation'), 'formatChordNotationLocal debe delegar en PastoralSongData');
  assert(appSrc.includes('window.PastoralSongData.transposeChord'), 'transposeSingleChord debe delegar en PastoralSongData');
  assert(appSrc.includes('window.PastoralSongData.parseChordLyrics'), 'parseChordLyricsLocal debe delegar en PastoralSongData');
  assert(appSrc.includes('select-song-capo'), 'renderSongViewer debe incluir selector de cejilla');
  assert(appSrc.includes('(Cejilla ${safeCapo})'), 'printSongSheet debe formatear Tono: X (Cejilla N)');

  // Verificar CSS /* === music === */
  const cssSrc = fs.readFileSync(path.join(ROOT, 'web/app/styles-base.css'), 'utf8');
  assert(cssSrc.includes('/* === music === */'), 'styles.css debe incluir sección /* === music === */');
  assert(/\.proj-word\s*\{[^}]*white-space:\s*nowrap/.test(cssSrc), '.proj-word debe impedir partir palabras');
  assert(/\.proj-chord-col\s*\{[^}]*display:\s*inline-block/.test(cssSrc), '.proj-chord-col debe usar display: inline-block');

  // Verificar ausencia de lookbehinds en regex (Safari iOS)
  for (const rel of ['song-data.js', 'renderer/pastoral-projector.js']) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert(!/\(\?<[=!]/.test(src), `${rel} no debe usar regex lookbehind`);
  }
});

console.log(`\nResultado prod-music: ${passed} pasadas, 0 fallidas.\n`);
