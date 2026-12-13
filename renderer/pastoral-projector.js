/**
 * pastoral-projector.js
 * Modo Misa (Proyector Asamblea + Atril con Auto-Scroll) e Impresión "Libro del Celebrante"
 * para Organizador de Pastoral 2.6.0.
 *
 * Autor: Manuel Guia
 */

(function (global) {
  'use strict';

  const SECTION_LINE_RE = /^\s*\[([^\]]+)\]\s*$/;
  const INLINE_CHORD_RE = /\[([^\]]+)\]/g;
  const NOTE_ROOT_SRC = '(?:Do|Re|Mi|Fa|Sol|La|Si|DO|RE|MI|FA|SOL|LA|SI|[A-G])[b#]?';
  const CHORD_SUFFIX_SRC = '(?:maj|min|dim|aug|mMaj|sus(?:[24])?|add(?:2|4|6|9|11|13)|[mM+°ø]|6\\/9|(?:11|13|[245679])|[b#+-](?:5|9|11|13)|\\((?:maj7|add(?:2|4|6|9|11|13)|[b#+-]?(?:5|7|9|11|13))\\))*';
  const CHORD_EXACT_RE = new RegExp(`^(${NOTE_ROOT_SRC})(${CHORD_SUFFIX_SRC})(?:\\/(${NOTE_ROOT_SRC}))?$`);

  const CHROMATIC_SHARPS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const CHROMATIC_FLATS  = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  const LOCAL_ANGLO_TO_LATIN = { C: 'Do', D: 'Re', E: 'Mi', F: 'Fa', G: 'Sol', A: 'La', B: 'Si' };
  const LOCAL_LATIN_TO_ANGLO = { do: 'C', re: 'D', mi: 'E', fa: 'F', sol: 'G', la: 'A', si: 'B' };
  const LOCAL_ENHARMONIC = { Cb: 11, 'B#': 0, 'E#': 5, Fb: 4 };

  const sessionCapoMap = new Map();
  let activeProjectorCleanup = null;
  const PROJECTOR_CHANNEL_NAME = 'pastoral-projector-v1';

  function buildExternalLines(lyricsWithChords) {
    const cleanText = stripSongChords(lyricsWithChords || '');
    if (!cleanText) return [];
    return cleanText.split('\n').map((rawLine) => {
      const trimmed = rawLine.trim();
      if (!trimmed) return { type: 'empty', text: '' };
      const secMatch = trimmed.match(SECTION_LINE_RE);
      if (secMatch) {
        return { type: 'section', text: secMatch[1].trim() };
      }
      return { type: 'line', text: trimmed };
    });
  }

  function clampCapo(val) {
    const n = parseInt(val, 10);
    return Number.isFinite(n) ? Math.max(0, Math.min(7, n)) : 0;
  }

  function getSongSessionKey(song) {
    if (!song) return '__default__';
    return String(song.id || song.title || '__default__');
  }

  function parseChordPartsFallback(chord) {
    if (!chord || typeof chord !== 'string') return null;
    const m = chord.trim().match(CHORD_EXACT_RE);
    if (!m) return null;
    return { root: m[1], suffix: m[2] || '', bass: m[3] || '' };
  }

  function normalizeRootFallback(rootStr) {
    if (!rootStr) return null;
    const m = String(rootStr).trim().match(/^(Do|Re|Mi|Fa|Sol|La|Si|DO|RE|MI|FA|SOL|LA|SI|[A-G])([b#]?)$/);
    if (!m) return null;
    const base = m[1];
    const acc = m[2] || '';
    if (base.length === 1) return { anglo: base + acc, isLatin: false };
    const angloBase = LOCAL_LATIN_TO_ANGLO[base.toLowerCase()];
    return angloBase ? { anglo: angloBase + acc, isLatin: true } : null;
  }

  function transposeNoteFallback(noteStr, semitones) {
    const norm = normalizeRootFallback(noteStr);
    if (!norm || !semitones) return noteStr;
    const anglo = norm.anglo;
    let idx = CHROMATIC_SHARPS.indexOf(anglo);
    if (idx === -1) idx = CHROMATIC_FLATS.indexOf(anglo);
    if (idx === -1 && anglo in LOCAL_ENHARMONIC) idx = LOCAL_ENHARMONIC[anglo];
    if (idx === -1) return noteStr;
    let next = (idx + semitones) % 12;
    if (next < 0) next += 12;
    const useFlat = anglo.includes('b') || (!anglo.includes('#') && ['F', 'Bb', 'Eb', 'Ab'].includes(CHROMATIC_FLATS[next]));
    const transposedAnglo = useFlat ? CHROMATIC_FLATS[next] : CHROMATIC_SHARPS[next];
    if (!norm.isLatin) return transposedAnglo;
    return (LOCAL_ANGLO_TO_LATIN[transposedAnglo[0]] || transposedAnglo[0]) + transposedAnglo.slice(1);
  }

  function transposeChordFallback(chord, semitones) {
    if (!chord || !semitones) return chord;
    const parts = parseChordPartsFallback(chord);
    if (!parts) return chord;
    const newRoot = transposeNoteFallback(parts.root, semitones);
    if (parts.bass) {
      return `${newRoot}${parts.suffix}/${transposeNoteFallback(parts.bass, semitones)}`;
    }
    return `${newRoot}${parts.suffix}`;
  }

  function isValidChordToken(token, lib) {
    if (!token) return false;
    if (lib && typeof lib.isValidChord === 'function') {
      return lib.isValidChord(token);
    }
    return CHORD_EXACT_RE.test(String(token).trim());
  }

  function transposeTextFallback(text, semitones) {
    if (!text || !semitones) return text || '';
    return String(text).replace(INLINE_CHORD_RE, (full, inner) => {
      const clean = inner.trim();
      if (/^(CORO|ESTRIBILLO|ESTROFA\s*\d*|PUENTE|INTRO|FINAL)$/i.test(clean)) return full;
      return CHORD_EXACT_RE.test(clean) ? `[${transposeChordFallback(clean, semitones)}]` : full;
    });
  }

  function formatNotationFallback(chord, notation = 'anglo') {
    if (!chord) return '';
    const parts = parseChordPartsFallback(chord);
    if (!parts) return chord;
    const fmt = (noteStr) => {
      const norm = normalizeRootFallback(noteStr);
      if (!norm) return noteStr;
      if (notation === 'anglo') return norm.anglo;
      return (LOCAL_ANGLO_TO_LATIN[norm.anglo[0]] || norm.anglo[0]) + norm.anglo.slice(1);
    };
    return `${fmt(parts.root)}${parts.suffix}${parts.bass ? '/' + fmt(parts.bass) : ''}`;
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  /**
   * Extrae únicamente la letra limpia preservando encabezados de sección ([CORO], [ESTROFA 1])
   * y removiendo exclusivamente los acordes cifrados ([C], [Am7], [Sol]).
   */
  function stripSongChords(lyricsWithChords) {
    if (!lyricsWithChords || typeof lyricsWithChords !== 'string') return '';
    return lyricsWithChords
      .split(/\r?\n/)
      .map(line => {
        const sec = line.match(SECTION_LINE_RE);
        if (sec) return `[${sec[1].trim()}]`;
        return line
          .replace(INLINE_CHORD_RE, (full, inner) => {
            const clean = inner.trim();
            return CHORD_EXACT_RE.test(clean) ? '' : full;
          })
          .replace(/\s{2,}/g, ' ')
          .trimEnd();
      })
      .join('\n');
  }

  function tokenizeLineToWords(rawLine, { semitones = 0, notation = 'anglo', lib = null } = {}) {
    const segments = [];
    const re = new RegExp(INLINE_CHORD_RE.source, 'g');
    let lastIndex = 0;
    let m;

    while ((m = re.exec(rawLine)) !== null) {
      const candidate = m[1].trim();
      if (isValidChordToken(candidate, lib)) {
        if (m.index > lastIndex) {
          segments.push({ type: 'text', text: rawLine.slice(lastIndex, m.index) });
        }
        const transposed = (lib && typeof lib.transposeChord === 'function')
          ? lib.transposeChord(candidate, semitones)
          : transposeChordFallback(candidate, semitones);
        const formatted = (lib && typeof lib.formatChordNotation === 'function')
          ? lib.formatChordNotation(transposed, notation)
          : formatNotationFallback(transposed, notation);
        segments.push({ type: 'chord', chord: formatted });
        lastIndex = re.lastIndex;
      }
    }
    if (lastIndex < rawLine.length) {
      segments.push({ type: 'text', text: rawLine.slice(lastIndex) });
    }

    const words = [];
    let currentWord = null;
    let pendingChord = null;

    const flushWord = () => {
      if (currentWord && currentWord.length > 0) {
        words.push(currentWord);
        currentWord = null;
      }
    };
    const ensureWord = () => {
      if (!currentWord) currentWord = [];
    };

    for (const seg of segments) {
      if (seg.type === 'chord') {
        if (pendingChord !== null) {
          ensureWord();
          currentWord.push({ chord: pendingChord, text: '\u00A0' });
        }
        pendingChord = seg.chord;
      } else {
        const parts = seg.text.split(/(\s+)/);
        for (const part of parts) {
          if (!part) continue;
          if (/^\s+$/.test(part)) {
            if (currentWord !== null && pendingChord !== null) {
              currentWord.push({ chord: pendingChord, text: '\u00A0' });
              pendingChord = null;
              flushWord();
            } else if (currentWord !== null) {
              flushWord();
            }
          } else {
            ensureWord();
            currentWord.push({ chord: pendingChord, text: part });
            pendingChord = null;
          }
        }
      }
    }

    if (pendingChord !== null) {
      ensureWord();
      currentWord.push({ chord: pendingChord, text: '\u00A0' });
      pendingChord = null;
    }
    flushWord();
    return words;
  }

  function renderLyricsLinesHtml(lyricsText, { showChords = false, semitones = 0, capo = 0, notation = 'anglo', songDataLib = null } = {}) {
    const lib = songDataLib || (global && global.PastoralSongData) || null;
    const safeCapo = clampCapo(capo);
    const effectiveSemitones = (Number(semitones) || 0) - (showChords ? safeCapo : 0);
    let working = String(lyricsText || '');

    if (!showChords) {
      working = stripSongChords(working);
    }

    const lines = working.split(/\r?\n/);
    const linesHtml = lines.map(raw => {
      const secMatch = raw.match(SECTION_LINE_RE);
      if (secMatch && !isValidChordToken(secMatch[1].trim(), lib)) {
        return `<div class="proj-section-label">${escapeHtml(secMatch[1].trim())}</div>`;
      }
      if (!raw.trim()) {
        return '<div class="proj-spacer"></div>';
      }
      if (!showChords) {
        return `<div class="proj-lyric-line">${escapeHtml(raw.trim())}</div>`;
      }

      // Modo Atril: acordes apilados sobre la sílaba exacta en columnas inline-block sin partir palabras
      const words = tokenizeLineToWords(raw, {
        semitones: effectiveSemitones,
        notation,
        lib
      });
      if (words.length === 0) {
        return '<div class="proj-spacer"></div>';
      }
      const wordsHtml = words.map(wordCols => {
        const colsHtml = wordCols.map(col => (
          `<span class="proj-chord-col"><span class="proj-chord${col.chord ? ' has-chord' : ''}">${col.chord ? escapeHtml(col.chord) : '&nbsp;'}</span><span class="proj-syllable">${escapeHtml(col.text)}</span></span>`
        )).join('');
        return `<span class="proj-word">${colsHtml}</span>`;
      }).join(' ');

      return `<div class="proj-lyric-line proj-lyric-with-chords">${wordsHtml}</div>`;
    }).join('');

    if (showChords && safeCapo > 0) {
      return `<div class="proj-capo-banner">🎸 Cejilla ${safeCapo}</div>${linesHtml}`;
    }
    return linesHtml;
  }

  /**
   * Genera el HTML completo en letra grande ("Libro del Celebrante y Lectores") para imprimir o guardar PDF.
   */
  function buildCelebrantBookHtml(script, state = {}, options = {}) {
    const s = script || {};
    const schoolName = state?.settings?.schoolName || options.schoolName || 'Comunidad Educativa Pastoral';
    const songs = Array.isArray(state?.songs) ? state.songs : [];

    const findSongLyricsBlock = (songTitle) => {
      if (!songTitle) return '';
      const q = String(songTitle).trim().toLowerCase();
      const found = songs.find(sg => (sg.title || '').trim().toLowerCase() === q)
        || songs.find(sg => (sg.title || '').toLowerCase().includes(q) && q.length >= 4);
      if (!found) {
        return `<p class="celeb-song-name">♪ Canto sugerido: <strong>${escapeHtml(songTitle)}</strong></p>`;
      }
      const cleanLyrics = escapeHtml(stripSongChords(found.lyricsWithChords || '')).replace(/\n/g, '<br>');
      return `
        <div class="celeb-song-box">
          <div class="celeb-song-header">♪ ${escapeHtml(found.title)} <small>(${escapeHtml(found.category || 'Misa')})</small></div>
          <div class="celeb-song-lyrics">${cleanLyrics}</div>
        </div>
      `;
    };

    const block = (roleLabel, title, text) => {
      if (!text || !String(text).trim()) return '';
      return `
        <div class="celeb-block">
          <div class="celeb-role-badge">${escapeHtml(roleLabel)}${title ? ' · ' + escapeHtml(title) : ''}</div>
          <div class="celeb-text">${escapeHtml(text).replace(/\r\n|\r|\n/g, '<br>')}</div>
        </div>
      `;
    };

    const petitionsHtml = Array.isArray(s.petitions) && s.petitions.length > 0
      ? `
        <div class="celeb-block">
          <div class="celeb-role-badge">LECTORES Y ASAMBLEA · Oración de los Fieles</div>
          <ol class="celeb-petitions">
            ${s.petitions.map((p, i) => `
              <li>
                <div class="celeb-text"><strong>${i + 1}.</strong> ${escapeHtml(p.intention || p.text || '')}</div>
                <div class="celeb-response"><em>R/. ${escapeHtml(p.response || 'Te lo pedimos, Señor.')}</em></div>
              </li>
            `).join('')}
          </ol>
        </div>
      `
      : '';

    const offeringsHtml = (s.offertory?.offerings && s.offertory.offerings.length > 0)
      ? `
        <div class="celeb-block">
          <div class="celeb-role-badge">MONITOR / OFRENDAS · Procesión de Dones</div>
          <ul class="celeb-offerings">
            ${s.offertory.offerings.map(o => `<li><strong>${escapeHtml(o.item || '')}:</strong> ${escapeHtml(o.meaning || '')}</li>`).join('')}
          </ul>
        </div>
      `
      : '';

    const emblemSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="#e5c88c" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v18"/><path d="M6 9h12"/></svg>';
    const metaPills = [
      s.type ? `<span class="print-tag-pill print-tag-pill--accent">${escapeHtml(s.type)}</span>` : '',
      s.date ? `<span class="print-tag-pill">Fecha: ${escapeHtml(s.date)}</span>` : '',
      s.course ? `<span class="print-tag-pill">Curso: ${escapeHtml(s.course)}</span>` : '',
      s.celebrant ? `<span class="print-tag-pill">Celebrante: ${escapeHtml(s.celebrant)}</span>` : ''
    ].filter(Boolean);

    const sec1Body = [
      block('MONICIÓN', 'Entrada', s.initialRites?.entranceCommentary),
      findSongLyricsBlock(s.initialRites?.entranceSong),
      block('CELEBRANTE', 'Acto Penitencial', s.initialRites?.penitentialAct)
    ].filter(Boolean).join('');

    const sec2Body = [
      block('MONICIÓN', 'A la Palabra', s.wordLiturgy?.wordCommentary),
      block('LECTOR 1', 'Primera Lectura', s.wordLiturgy?.firstReading),
      block('SALMISTA', 'Salmo Responsorial', s.wordLiturgy?.psalm),
      block('CELEBRANTE / DIÁCONO', 'Santo Evangelio', s.wordLiturgy?.gospel),
      block('NOTAS', 'Guía de Homilía', s.wordLiturgy?.homilyNotes),
      petitionsHtml
    ].filter(Boolean).join('');

    const sec3Body = [
      block('MONICIÓN', 'Ofertorio', s.offertory?.offertoryCommentary),
      offeringsHtml,
      findSongLyricsBlock(s.offertory?.offertorySong),
      block('MONICIÓN', 'Comunión', s.communion?.communionCommentary),
      findSongLyricsBlock(s.communion?.communionSong),
      block('CELEBRANTE', 'Oración de Acción de Gracias', s.concludingRites?.thanksgivingPrayer),
      findSongLyricsBlock(s.concludingRites?.recessionalSong)
    ].filter(Boolean).join('');

    const sections = [
      { title: 'I. Ritos Iniciales', body: sec1Body },
      { title: 'II. Liturgia de la Palabra', body: sec2Body },
      { title: 'III. Liturgia Eucarística y Despedida', body: sec3Body }
    ].filter(sec => sec.body.trim().length > 0);

    const sectionsHtml = sections.length > 0
      ? sections.map((sec, idx) => `
          <section class="celeb-section${idx > 0 ? ' celeb-page-break' : ''}">
            <h2 class="celeb-section-title">${sec.title}</h2>
            ${sec.body}
          </section>
        `).join('')
      : '<p class="print-empty">No hay contenido litúrgico registrado en este guión.</p>';

    const today = new Date().toLocaleDateString('es-ES');

    return `
      <article class="celebrant-book-doc">
        <div class="print-top-bar print-top-bar--crimson"></div>
        <header class="print-masthead">
          <div class="print-masthead-brand">
            <div class="print-emblem print-emblem--crimson" aria-hidden="true">${emblemSvg}</div>
            <div class="print-brand-text">
              <div class="print-institution">${escapeHtml(schoolName)}</div>
              <h1 class="celeb-title">${escapeHtml(s.title || 'Celebración Litúrgica')}</h1>
            </div>
          </div>
          <div class="print-masthead-meta">
            <span class="print-doc-badge print-doc-badge--crimson">Libro del Celebrante</span>
            ${s.date ? `<div class="print-doc-meta">Celebración: ${escapeHtml(s.date)}</div>` : ''}
          </div>
        </header>

        ${(metaPills.length > 0 || s.theme) ? `
          <div class="print-note-hero print-note-hero--crimson">
            ${s.theme ? `<div class="print-note-eyebrow">Lema Pastoral</div><p class="celeb-theme">&laquo;${escapeHtml(s.theme)}&raquo;</p>` : ''}
            ${metaPills.length ? `<div class="print-meta-bar">${metaPills.join('')}</div>` : ''}
          </div>
        ` : ''}

        ${sectionsHtml}

        <footer class="print-doc-footer">
          <span>${escapeHtml(schoolName)}<span class="print-footer-dot">&middot;</span>Libro del Celebrante y Lectores<span class="print-footer-dot">&middot;</span>${escapeHtml(today)}</span>
          <span>Organizador Pastoral</span>
        </footer>
      </article>
    `;
  }

  /**
   * Abre la vista inmersiva Proyector / Atril para 1 canto o una lista de Misa.
   */
  function openProjector(itemsOrSong, options = {}) {
    if (typeof document === 'undefined') return null;

    const rawList = Array.isArray(itemsOrSong) ? itemsOrSong : [itemsOrSong];
    const items = rawList
      .filter(Boolean)
      .map((entry, idx) => {
        if (entry.song) {
          return { role: entry.role || `Canto ${idx + 1}`, song: entry.song };
        }
        return { role: entry.category || 'Canto', song: entry };
      })
      .filter(e => e.song);

    if (items.length === 0) return null;

    if (typeof activeProjectorCleanup === 'function') {
      activeProjectorCleanup();
    }
    const existing = document.getElementById('pastoral-projector-overlay');
    if (existing) {
      if (typeof existing._pastoralCleanup === 'function') {
        existing._pastoralCleanup();
      } else if (typeof existing.remove === 'function') {
        existing.remove();
      }
    }

    let currentIndex = Math.min(Math.max(0, Number(options.initialIndex) || 0), items.length - 1);
    let mode = options.initialMode === 'atril' ? 'atril' : 'projector'; // 'projector' | 'atril'
    let semitones = Number(options.semitones) || 0;
    let notation = options.notation === 'latin' ? 'latin' : 'anglo';
    let fontScale = mode === 'projector' ? 1.35 : 1.05;
    let blackout = false;
    let externalScreenOpen = false;
    let syncSeq = 0;
    let broadcastCh = null;
    let unsubscribeExtClosed = null;
    let scrollSyncRaf = null;

    function resolveInitialCapo(song, allowOptionsCapo) {
      if (allowOptionsCapo && options.capo !== undefined && options.capo !== null) {
        return clampCapo(options.capo);
      }
      const key = getSongSessionKey(song);
      if (sessionCapoMap.has(key)) {
        return sessionCapoMap.get(key);
      }
      return clampCapo(song && song.capo);
    }

    let capo = resolveInitialCapo(items[currentIndex].song, true);
    let autoScroll = false;
    let scrollSpeed = 2; // 1..5
    let scrollRafId = null;
    let lastTs = null;
    let scrollAccum = 0;
    let capoSaveTimer = null;

    const overlay = document.createElement('div');
    overlay.id = 'pastoral-projector-overlay';
    overlay.className = 'projector-overlay';
    if (typeof overlay.setAttribute === 'function') {
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
      overlay.setAttribute('aria-labelledby', 'proj-song-title');
    }
    overlay.innerHTML = `
      <div class="projector-topbar">
        <div class="projector-brand">
          <span class="projector-mode-badge" id="proj-mode-badge"></span>
          <div class="projector-song-meta">
            <strong id="proj-song-title"></strong>
            <small id="proj-song-sub"></small>
          </div>
        </div>
        <div class="projector-controls">
          <div class="projector-btn-group">
            <button type="button" class="proj-btn" id="proj-mode-projector">📽️ Proyector</button>
            <button type="button" class="proj-btn" id="proj-mode-atril">🎸 Atril</button>
          </div>
          <div class="projector-btn-group" id="proj-chord-controls">
            <button type="button" class="proj-btn" id="proj-trans-down" title="Bajar medio tono">♭ -½</button>
            <span class="proj-key-pill" id="proj-key-pill">0</span>
            <button type="button" class="proj-btn" id="proj-trans-up" title="Subir medio tono">♯ +½</button>
            <button type="button" class="proj-btn" id="proj-notation-btn" title="Alternar Do Re Mi / C D E">Do/C</button>
            <span class="proj-capo-group">
              <label class="proj-capo-label" for="proj-capo-select">Cejilla:</label>
              <select class="proj-select proj-capo-select" id="proj-capo-select" title="Cejilla en traste 0 a 7">
                <option value="0">Cejilla 0</option>
                <option value="1">Cejilla 1</option>
                <option value="2">Cejilla 2</option>
                <option value="3">Cejilla 3</option>
                <option value="4">Cejilla 4</option>
                <option value="5">Cejilla 5</option>
                <option value="6">Cejilla 6</option>
                <option value="7">Cejilla 7</option>
              </select>
              <button type="button" class="proj-btn proj-capo-save-btn" id="proj-capo-save" aria-label="Guardar cejilla en esta canción" title="Guardar cejilla en esta canción">💾</button>
            </span>
          </div>
          <div class="projector-btn-group">
            <button type="button" class="proj-btn" id="proj-font-down" title="Reducir letra">A-</button>
            <button type="button" class="proj-btn" id="proj-font-up" title="Aumentar letra">A+</button>
          </div>
          <div class="projector-btn-group">
            <button type="button" class="proj-btn" id="proj-autoscroll-toggle" title="Auto-desplazamiento (Barra espaciadora)">▶ Auto</button>
            <select class="proj-select" id="proj-autoscroll-speed" aria-label="Velocidad de auto-desplazamiento" title="Velocidad de lectura">
              <option value="1">1x</option>
              <option value="2" selected>2x</option>
              <option value="3">3x</option>
              <option value="4">4x</option>
              <option value="5">5x</option>
            </select>
          </div>
          <button type="button" class="proj-btn" id="proj-blackout-btn" title="Pantalla negra para asamblea (Tecla B)">⬛ Negro</button>
          <button type="button" class="proj-btn" id="proj-external-btn" title="Abrir proyector sincronizado en segunda pantalla">🖥️ 2ª Pantalla</button>
          <button type="button" class="proj-btn" id="proj-fullscreen-btn" aria-label="Pantalla completa" title="Pantalla completa">⛶</button>
          <button type="button" class="proj-btn proj-btn-close" id="proj-close-btn" title="Cerrar (Esc)">✕ Cerrar</button>
        </div>
      </div>

      ${items.length > 1 ? '<div class="projector-setlist-bar" id="proj-setlist-bar"></div>' : ''}

      <div class="projector-stage" id="proj-stage">
        <div class="projector-lyrics-canvas" id="proj-lyrics-canvas"></div>
      </div>

      <div class="projector-bottombar">
        <div class="projector-hint">Atajos: ← / → cambiar canto &bull; Espacio auto-scroll &bull; M Proyector/Atril &bull; B pantalla negra &bull; Esc salir</div>
        ${items.length > 1 ? `
          <div class="projector-nav-btns">
            <button type="button" class="proj-btn" id="proj-prev-btn">← Anterior</button>
            <span id="proj-counter"></span>
            <button type="button" class="proj-btn" id="proj-next-btn">Siguiente →</button>
          </div>
        ` : ''}
      </div>
    `;

    document.body.appendChild(overlay);

    const stage = overlay.querySelector('#proj-stage');
    const canvas = overlay.querySelector('#proj-lyrics-canvas');
    const titleEl = overlay.querySelector('#proj-song-title');
    const subEl = overlay.querySelector('#proj-song-sub');
    const badgeEl = overlay.querySelector('#proj-mode-badge');
    const chordControls = overlay.querySelector('#proj-chord-controls');
    const keyPill = overlay.querySelector('#proj-key-pill');
    const notationBtn = overlay.querySelector('#proj-notation-btn');
    const capoSelect = overlay.querySelector('#proj-capo-select');
    const capoSaveBtn = overlay.querySelector('#proj-capo-save');
    const autoBtn = overlay.querySelector('#proj-autoscroll-toggle');
    const speedSel = overlay.querySelector('#proj-autoscroll-speed');
    const blackoutBtn = overlay.querySelector('#proj-blackout-btn');
    const externalBtn = overlay.querySelector('#proj-external-btn');
    const setlistBar = overlay.querySelector('#proj-setlist-bar');
    const counterEl = overlay.querySelector('#proj-counter');

    function getStageScrollRatio() {
      if (!stage) return 0;
      const maxScroll = Math.max(0, (stage.scrollHeight || 0) - (stage.clientHeight || 0));
      if (maxScroll <= 0) return 0;
      return Math.max(0, Math.min(1, (stage.scrollTop || 0) / maxScroll));
    }

    function buildExternalSyncPayload(active = true) {
      const current = items[currentIndex] || items[0];
      const song = current?.song || {};
      return {
        type: 'projector-state',
        active,
        seq: ++syncSeq,
        title: song.title || 'Canto Litúrgico',
        role: current?.role || '',
        lines: active ? buildExternalLines(song.lyricsWithChords || '') : [],
        fontScale,
        blackout,
        scrollRatio: getStageScrollRatio()
      };
    }

    function updateExternalBtnUI() {
      if (!externalBtn) return;
      externalBtn.classList.toggle('active', externalScreenOpen);
      externalBtn.textContent = externalScreenOpen ? '🖥️ 2ª Pantalla ✓' : '🖥️ 2ª Pantalla';
    }

    function broadcastExternalState(active = true) {
      const payload = buildExternalSyncPayload(active);
      try {
        broadcastCh?.postMessage(payload);
      } catch (_) {}
      if (global.pastoral && global.pastoral.projector && typeof global.pastoral.projector.sendState === 'function') {
        try {
          global.pastoral.projector.sendState(payload);
        } catch (_) {}
      }
      return payload;
    }

    if (typeof global.BroadcastChannel === 'function') {
      try {
        broadcastCh = new global.BroadcastChannel(PROJECTOR_CHANNEL_NAME);
        broadcastCh.onmessage = (ev) => {
          if (ev?.data?.type === 'projector-hello' && !isClosed) {
            externalScreenOpen = true;
            updateExternalBtnUI();
            broadcastExternalState(true);
          }
        };
      } catch (_) {}
    }

    if (global.pastoral && global.pastoral.projector && typeof global.pastoral.projector.onClosed === 'function') {
      unsubscribeExtClosed = global.pastoral.projector.onClosed(() => {
        externalScreenOpen = false;
        updateExternalBtnUI();
      });
    }

    function stopAutoScroll() {
      autoScroll = false;
      if (scrollRafId) {
        cancelAnimationFrame(scrollRafId);
        scrollRafId = null;
      }
      lastTs = null;
      if (autoBtn) {
        autoBtn.textContent = '▶ Auto';
        autoBtn.classList.remove('active');
      }
    }

    function stepAutoScroll(ts) {
      if (!autoScroll || !document.body.contains(overlay)) {
        stopAutoScroll();
        return;
      }
      if (lastTs !== null) {
        const dt = Math.min(0.1, (ts - lastTs) / 1000);
        const pxPerSec = 14 * scrollSpeed;
        scrollAccum += pxPerSec * dt;
        const whole = Math.floor(scrollAccum);
        if (whole >= 1) {
          stage.scrollTop += whole;
          scrollAccum -= whole;
        }
        if (stage.scrollTop + stage.clientHeight >= stage.scrollHeight - 2) {
          stopAutoScroll();
          return;
        }
      }
      lastTs = ts;
      scrollRafId = requestAnimationFrame(stepAutoScroll);
    }

    function toggleAutoScroll() {
      if (autoScroll) {
        stopAutoScroll();
      } else {
        autoScroll = true;
        scrollAccum = 0;
        lastTs = null;
        if (autoBtn) {
          autoBtn.textContent = '⏸ Pausar';
          autoBtn.classList.add('active');
        }
        scrollRafId = requestAnimationFrame(stepAutoScroll);
      }
    }

    function renderView(resetScroll = false) {
      const current = items[currentIndex];
      const song = current.song;
      const lib = global.PastoralSongData || options.songDataLib;

      overlay.classList.toggle('mode-projector', mode === 'projector');
      overlay.classList.toggle('mode-atril', mode === 'atril');
      overlay.querySelector('#proj-mode-projector')?.classList.toggle('active', mode === 'projector');
      overlay.querySelector('#proj-mode-atril')?.classList.toggle('active', mode === 'atril');

      if (badgeEl) {
        badgeEl.textContent = mode === 'projector' ? 'PROYECTOR ASAMBLEA' : 'ATRIL MÚSICO';
      }
      if (chordControls) {
        chordControls.style.display = mode === 'atril' ? 'flex' : 'none';
      }

      if (titleEl) titleEl.textContent = song.title || 'Canto Litúrgico';
      const transposedKey = song.key
        ? ((lib && typeof lib.transposeChord === 'function') ? lib.transposeChord(song.key, semitones) : transposeChordFallback(song.key, semitones))
        : '';
      const formattedKey = transposedKey
        ? ((lib && typeof lib.formatChordNotation === 'function') ? lib.formatChordNotation(transposedKey, notation) : formatNotationFallback(transposedKey, notation))
        : '';
      const playedKey = (capo > 0 && song.key)
        ? ((lib && typeof lib.transposeChord === 'function') ? lib.transposeChord(song.key, semitones - capo) : transposeChordFallback(song.key, semitones - capo))
        : '';
      const formattedPlayedKey = playedKey
        ? ((lib && typeof lib.formatChordNotation === 'function') ? lib.formatChordNotation(playedKey, notation) : formatNotationFallback(playedKey, notation))
        : '';

      if (subEl) {
        const parts = [current.role];
        if (song.author) parts.push(song.author);
        if (mode === 'atril' && formattedKey) parts.push(`Tono: ${formattedKey}`);
        if (mode === 'atril' && capo > 0) parts.push(`Cejilla ${capo}${formattedPlayedKey ? ` (pos. ${formattedPlayedKey})` : ''}`);
        if (song.tempo) parts.push(song.tempo);
        subEl.textContent = parts.filter(Boolean).join(' • ');
      }
      if (keyPill) {
        keyPill.textContent = formattedKey || `${semitones >= 0 ? '+' : ''}${semitones}`;
      }
      if (notationBtn) {
        notationBtn.textContent = notation === 'latin' ? 'Do Re Mi' : 'C D E';
      }
      if (capoSelect) {
        capoSelect.value = String(capo);
      }

      canvas.style.fontSize = `${(1.15 * fontScale).toFixed(2)}rem`;
      canvas.innerHTML = renderLyricsLinesHtml(song.lyricsWithChords || '', {
        showChords: mode === 'atril',
        semitones,
        capo,
        notation,
        songDataLib: lib
      });

      if (setlistBar) {
        setlistBar.innerHTML = items.map((it, idx) => `
          <button type="button" class="proj-setlist-pill ${idx === currentIndex ? 'active' : ''}" data-idx="${idx}">
            <small>${escapeHtml(it.role)}</small>
            <span>${escapeHtml(it.song.title)}</span>
          </button>
        `).join('');
        setlistBar.querySelectorAll('.proj-setlist-pill').forEach(btn => {
          btn.addEventListener('click', () => {
            currentIndex = parseInt(btn.dataset.idx, 10);
            semitones = 0;
            capo = resolveInitialCapo(items[currentIndex].song, false);
            renderView(true);
          });
        });
      }

      if (counterEl) {
        counterEl.textContent = `${currentIndex + 1} / ${items.length}`;
      }
      if (blackoutBtn) {
        blackoutBtn.classList.toggle('active', blackout);
        blackoutBtn.textContent = blackout ? '⬛ Negro (ON)' : '⬛ Negro';
      }
      overlay.classList.toggle('is-blackout', blackout && mode === 'projector');
      if (resetScroll && stage) {
        stage.scrollTop = 0;
      }
      broadcastExternalState(true);
    }

    function isEditableTarget(el) {
      if (!el) return false;
      const tag = (el.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
      if (el.isContentEditable) return true;
      if (typeof el.getAttribute === 'function') {
        const ce = el.getAttribute('contenteditable');
        if (ce !== null && ce !== 'false') return true;
      }
      if (typeof el.closest === 'function' && el.closest('[contenteditable]:not([contenteditable="false"])')) {
        return true;
      }
      return false;
    }

    function parseZIndex(el, fallback) {
      if (!el) return fallback;
      if (typeof global.getComputedStyle === 'function') {
        try {
          const z = parseInt(global.getComputedStyle(el).zIndex, 10);
          if (Number.isFinite(z)) return z;
        } catch (_) {}
      }
      const inlineZ = parseInt(el.style && el.style.zIndex, 10);
      return Number.isFinite(inlineZ) ? inlineZ : fallback;
    }

    function isDialogVisible(el) {
      if (!el) return false;
      if (el.hidden) return false;
      if (el.style && el.style.display === 'none') return false;
      if (typeof global.getComputedStyle === 'function') {
        try {
          const st = global.getComputedStyle(el);
          if (st && (st.display === 'none' || st.visibility === 'hidden')) return false;
        } catch (_) {}
      }
      return true;
    }

    function hasModalAboveOverlay() {
      const activeEl = document.activeElement;
      if (activeEl && typeof activeEl.closest === 'function') {
        const activeDialog = activeEl.closest('.modal-backdrop, [role="dialog"][aria-modal="true"]');
        if (activeDialog && activeDialog !== overlay && isDialogVisible(activeDialog)) {
          return true;
        }
      }
      if (typeof document.querySelectorAll !== 'function') return false;
      const overlayZ = parseZIndex(overlay, 3000);
      const dialogs = document.querySelectorAll('.modal-backdrop, [role="dialog"][aria-modal="true"]');
      for (const dlg of dialogs) {
        if (!dlg || dlg === overlay || !isDialogVisible(dlg)) continue;
        const dlgZ = parseZIndex(dlg, 100);
        if (dlgZ > overlayZ) return true;
        if (
          dlgZ === overlayZ &&
          typeof overlay.compareDocumentPosition === 'function' &&
          dlg.parentNode === overlay.parentNode &&
          (overlay.compareDocumentPosition(dlg) & 4)
        ) {
          return true;
        }
      }
      return false;
    }

    let isClosed = false;
    function cleanupAndClose() {
      if (isClosed) return;
      isClosed = true;
      if (activeProjectorCleanup === cleanupAndClose) {
        activeProjectorCleanup = null;
      }
      stopAutoScroll();
      if (scrollSyncRaf && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(scrollSyncRaf);
        scrollSyncRaf = null;
      }
      broadcastExternalState(false);
      if (typeof unsubscribeExtClosed === 'function') {
        try { unsubscribeExtClosed(); } catch (_) {}
        unsubscribeExtClosed = null;
      }
      try { broadcastCh?.close(); } catch (_) {}
      broadcastCh = null;
      if (capoSaveTimer) {
        clearTimeout(capoSaveTimer);
        capoSaveTimer = null;
      }
      document.removeEventListener('keydown', onKeyDown);
      if (document.fullscreenElement === overlay && typeof document.exitFullscreen === 'function') {
        document.exitFullscreen().catch(() => {});
      }
      if (overlay && typeof overlay.remove === 'function') {
        overlay.remove();
      }
    }

    function onKeyDown(e) {
      if (isClosed || (document.body && typeof document.body.contains === 'function' && !document.body.contains(overlay))) {
        cleanupAndClose();
        return;
      }
      if (!e || e.defaultPrevented) return;
      if (hasModalAboveOverlay()) return;
      if (isEditableTarget(e.target) || isEditableTarget(document.activeElement)) return;

      if (e.key === 'Escape') {
        e.preventDefault();
        cleanupAndClose();
      } else if (e.key === 'ArrowRight' && items.length > 1) {
        e.preventDefault();
        currentIndex = (currentIndex + 1) % items.length;
        semitones = 0;
        capo = resolveInitialCapo(items[currentIndex].song, false);
        renderView(true);
      } else if (e.key === 'ArrowLeft' && items.length > 1) {
        e.preventDefault();
        currentIndex = (currentIndex - 1 + items.length) % items.length;
        semitones = 0;
        capo = resolveInitialCapo(items[currentIndex].song, false);
        renderView(true);
      } else if (e.key === ' ' || e.code === 'Space') {
        e.preventDefault();
        toggleAutoScroll();
      } else if (e.key && e.key.toLowerCase() === 'm') {
        e.preventDefault();
        mode = mode === 'projector' ? 'atril' : 'projector';
        fontScale = mode === 'projector' ? 1.35 : 1.05;
        renderView(false);
      } else if (e.key && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        blackout = !blackout;
        renderView(false);
      }
    }

    overlay._pastoralCleanup = cleanupAndClose;
    activeProjectorCleanup = cleanupAndClose;
    document.addEventListener('keydown', onKeyDown);

    overlay.querySelector('#proj-close-btn')?.addEventListener('click', cleanupAndClose);
    overlay.querySelector('#proj-mode-projector')?.addEventListener('click', () => {
      mode = 'projector';
      fontScale = Math.max(fontScale, 1.3);
      renderView(false);
    });
    overlay.querySelector('#proj-mode-atril')?.addEventListener('click', () => {
      mode = 'atril';
      fontScale = Math.min(fontScale, 1.15);
      renderView(false);
    });
    overlay.querySelector('#proj-trans-down')?.addEventListener('click', () => { semitones--; renderView(false); });
    overlay.querySelector('#proj-trans-up')?.addEventListener('click', () => { semitones++; renderView(false); });
    overlay.querySelector('#proj-notation-btn')?.addEventListener('click', () => {
      notation = notation === 'latin' ? 'anglo' : 'latin';
      renderView(false);
    });
    capoSelect?.addEventListener('change', (e) => {
      capo = clampCapo(e.target.value);
      const currentSong = items[currentIndex].song;
      sessionCapoMap.set(getSongSessionKey(currentSong), capo);
      if (typeof options.onCapoChange === 'function') {
        options.onCapoChange(currentSong, capo);
      }
      renderView(false);
    });
    capoSaveBtn?.addEventListener('click', () => {
      const currentSong = items[currentIndex].song;
      currentSong.capo = capo;
      sessionCapoMap.set(getSongSessionKey(currentSong), capo);
      if (typeof options.onSaveCapo === 'function') {
        options.onSaveCapo(currentSong, capo);
      }
      capoSaveBtn.textContent = '✓';
      if (capoSaveTimer) clearTimeout(capoSaveTimer);
      capoSaveTimer = setTimeout(() => {
        capoSaveTimer = null;
        if (typeof document !== 'undefined' && document.body && document.body.contains(capoSaveBtn)) {
          capoSaveBtn.textContent = '💾';
        }
      }, 1200);
    });
    overlay.querySelector('#proj-font-down')?.addEventListener('click', () => {
      fontScale = Math.max(0.75, +(fontScale - 0.1).toFixed(2));
      renderView(false);
    });
    overlay.querySelector('#proj-font-up')?.addEventListener('click', () => {
      fontScale = Math.min(2.4, +(fontScale + 0.1).toFixed(2));
      renderView(false);
    });
    autoBtn?.addEventListener('click', toggleAutoScroll);
    speedSel?.addEventListener('change', (e) => {
      scrollSpeed = Math.min(5, Math.max(1, parseInt(e.target.value, 10) || 2));
    });
    blackoutBtn?.addEventListener('click', () => {
      blackout = !blackout;
      renderView(false);
    });
    externalBtn?.addEventListener('click', async () => {
      if (!global.pastoral || !global.pastoral.projector || typeof global.pastoral.projector.openExternal !== 'function') {
        return;
      }
      const payload = buildExternalSyncPayload(true);
      const res = await global.pastoral.projector.openExternal(payload);
      if (res && res.success) {
        externalScreenOpen = true;
        updateExternalBtnUI();
        broadcastExternalState(true);
      }
    });
    stage?.addEventListener('scroll', () => {
      if (!externalScreenOpen || scrollSyncRaf) return;
      if (typeof requestAnimationFrame === 'function') {
        scrollSyncRaf = requestAnimationFrame(() => {
          scrollSyncRaf = null;
          if (!isClosed) broadcastExternalState(true);
        });
      } else {
        broadcastExternalState(true);
      }
    });
    overlay.querySelector('#proj-fullscreen-btn')?.addEventListener('click', () => {
      if (document.fullscreenElement === overlay) {
        document.exitFullscreen?.().catch(() => {});
      } else {
        overlay.requestFullscreen?.().catch(() => {});
      }
    });
    overlay.querySelector('#proj-prev-btn')?.addEventListener('click', () => {
      currentIndex = (currentIndex - 1 + items.length) % items.length;
      semitones = 0;
      capo = resolveInitialCapo(items[currentIndex].song, false);
      renderView(true);
    });
    overlay.querySelector('#proj-next-btn')?.addEventListener('click', () => {
      currentIndex = (currentIndex + 1) % items.length;
      semitones = 0;
      capo = resolveInitialCapo(items[currentIndex].song, false);
      renderView(true);
    });

    renderView(true);
    return { close: cleanupAndClose };
  }

  const PastoralProjector = {
    PROJECTOR_CHANNEL_NAME,
    stripSongChords,
    buildExternalLines,
    renderLyricsLinesHtml,
    buildCelebrantBookHtml,
    openProjector
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PastoralProjector;
  }
  if (global) {
    global.PastoralProjector = PastoralProjector;
  }
})(typeof window !== 'undefined' ? window : globalThis);
