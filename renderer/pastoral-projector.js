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
  const CHORD_TOKEN_RE = /^([A-G]|Do|Re|Mi|Fa|Sol|La|Si)[b#]?(?:(?:maj|min|dim|aug|sus[24]?|add[0-9]+|[mM]|[0-9]+|[b#][59])*)(?:\/([A-G]|Do|Re|Mi|Fa|Sol|La|Si)[b#]?)?$/i;

  const CHROMATIC_SHARPS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const CHROMATIC_FLATS  = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  const LOCAL_ANGLO_TO_LATIN = { C: 'Do', D: 'Re', E: 'Mi', F: 'Fa', G: 'Sol', A: 'La', B: 'Si' };

  function transposeChordFallback(chord, semitones) {
    if (!chord || !semitones) return chord;
    const match = String(chord).match(/^([A-G][b#]?)(.*)$/);
    if (!match) return chord;
    const root = match[1];
    const suffix = match[2] || '';
    let idx = CHROMATIC_SHARPS.indexOf(root);
    if (idx === -1) idx = CHROMATIC_FLATS.indexOf(root);
    if (idx === -1) return chord;
    let next = (idx + semitones) % 12;
    if (next < 0) next += 12;
    const useFlat = root.includes('b') || ['F', 'Bb', 'Eb', 'Ab'].includes(CHROMATIC_FLATS[next]);
    const newRoot = useFlat ? CHROMATIC_FLATS[next] : CHROMATIC_SHARPS[next];
    if (suffix.includes('/')) {
      const parts = suffix.split('/');
      return `${newRoot}${parts[0]}/${transposeChordFallback(parts[1], semitones)}`;
    }
    return `${newRoot}${suffix}`;
  }

  function transposeTextFallback(text, semitones) {
    if (!text || !semitones) return text || '';
    return String(text).replace(INLINE_CHORD_RE, (full, inner) => {
      const clean = inner.trim();
      if (/^(CORO|ESTRIBILLO|ESTROFA\s*\d*|PUENTE|INTRO|FINAL)$/i.test(clean)) return full;
      return CHORD_TOKEN_RE.test(clean) ? `[${transposeChordFallback(clean, semitones)}]` : full;
    });
  }

  function formatNotationFallback(chord, notation = 'anglo') {
    if (!chord || notation === 'anglo') return chord || '';
    return String(chord).replace(/([A-G])([b#]?)/g, (_, n, acc) => (LOCAL_ANGLO_TO_LATIN[n] || n) + acc);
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
            return CHORD_TOKEN_RE.test(clean) ? '' : full;
          })
          .replace(/\s{2,}/g, ' ')
          .trimEnd();
      })
      .join('\n');
  }

  function renderLyricsLinesHtml(lyricsText, { showChords = false, semitones = 0, notation = 'anglo', songDataLib = null } = {}) {
    const lib = songDataLib || (global && global.PastoralSongData) || null;
    let working = String(lyricsText || '');

    if (showChords && semitones !== 0) {
      working = (lib && typeof lib.transposeText === 'function')
        ? lib.transposeText(working, semitones)
        : transposeTextFallback(working, semitones);
    } else if (!showChords) {
      working = stripSongChords(working);
    }

    const lines = working.split(/\r?\n/);
    return lines.map(raw => {
      const secMatch = raw.match(SECTION_LINE_RE);
      if (secMatch) {
        return `<div class="proj-section-label">${escapeHtml(secMatch[1].trim())}</div>`;
      }
      if (!raw.trim()) {
        return '<div class="proj-spacer"></div>';
      }
      if (!showChords) {
        return `<div class="proj-lyric-line">${escapeHtml(raw.trim())}</div>`;
      }

      // Renderizado con acordes destacados en dorado sobre la sílaba/posición
      let html = '';
      let lastIndex = 0;
      const re = new RegExp(INLINE_CHORD_RE.source, 'g');
      let m;
      while ((m = re.exec(raw)) !== null) {
        if (m.index > lastIndex) {
          html += escapeHtml(raw.slice(lastIndex, m.index));
        }
        const token = m[1].trim();
        const formatted = (lib && typeof lib.formatChordNotation === 'function')
          ? lib.formatChordNotation(token, notation)
          : formatNotationFallback(token, notation);
        html += `<span class="proj-chord-badge">${escapeHtml(formatted)}</span>`;
        lastIndex = re.lastIndex;
      }
      if (lastIndex < raw.length) {
        html += escapeHtml(raw.slice(lastIndex));
      }
      return `<div class="proj-lyric-line proj-lyric-with-chords">${html}</div>`;
    }).join('');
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

    return `
      <article class="celebrant-book-doc">
        <header class="celeb-cover-header">
          <div class="celeb-school">${escapeHtml(schoolName)} &bull; Libro del Celebrante y Lectores</div>
          <h1 class="celeb-title">${escapeHtml(s.title || 'Celebración Litúrgica')}</h1>
          <div class="celeb-meta-row">
            ${s.type ? `<span>📜 ${escapeHtml(s.type)}</span>` : ''}
            ${s.date ? `<span>📅 ${escapeHtml(s.date)}</span>` : ''}
            ${s.course ? `<span>🎓 ${escapeHtml(s.course)}</span>` : ''}
            ${s.celebrant ? `<span>✝️ Celebrante: ${escapeHtml(s.celebrant)}</span>` : ''}
          </div>
          ${s.theme ? `<p class="celeb-theme"><strong>Lema Pastoral:</strong> «${escapeHtml(s.theme)}»</p>` : ''}
        </header>

        <section class="celeb-section">
          <h2 class="celeb-section-title">I. Ritos Iniciales</h2>
          ${block('MONICIÓN', 'Entrada', s.initialRites?.entranceCommentary)}
          ${findSongLyricsBlock(s.initialRites?.entranceSong)}
          ${block('CELEBRANTE', 'Acto Penitencial', s.initialRites?.penitentialAct)}
        </section>

        <section class="celeb-section celeb-page-break">
          <h2 class="celeb-section-title">II. Liturgia de la Palabra</h2>
          ${block('MONICIÓN', 'A la Palabra', s.wordLiturgy?.wordCommentary)}
          ${block('LECTOR 1', 'Primera Lectura', s.wordLiturgy?.firstReading)}
          ${block('SALMISTA', 'Salmo Responsorial', s.wordLiturgy?.psalm)}
          ${block('CELEBRANTE / DIÁCONO', 'Santo Evangelio', s.wordLiturgy?.gospel)}
          ${block('NOTAS', 'Guía de Homilía', s.wordLiturgy?.homilyNotes)}
          ${petitionsHtml}
        </section>

        <section class="celeb-section celeb-page-break">
          <h2 class="celeb-section-title">III. Liturgia Eucarística y Despedida</h2>
          ${block('MONICIÓN', 'Ofertorio', s.offertory?.offertoryCommentary)}
          ${offeringsHtml}
          ${findSongLyricsBlock(s.offertory?.offertorySong)}
          ${block('MONICIÓN', 'Comunión', s.communion?.communionCommentary)}
          ${findSongLyricsBlock(s.communion?.communionSong)}
          ${block('CELEBRANTE', 'Oración de Acción de Gracias', s.concludingRites?.thanksgivingPrayer)}
          ${findSongLyricsBlock(s.concludingRites?.recessionalSong)}
        </section>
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

    const existing = document.getElementById('pastoral-projector-overlay');
    if (existing) existing.remove();

    let currentIndex = Math.min(Math.max(0, Number(options.initialIndex) || 0), items.length - 1);
    let mode = options.initialMode === 'atril' ? 'atril' : 'projector'; // 'projector' | 'atril'
    let semitones = Number(options.semitones) || 0;
    let notation = options.notation === 'latin' ? 'latin' : 'anglo';
    let fontScale = mode === 'projector' ? 1.35 : 1.05;
    let autoScroll = false;
    let scrollSpeed = 2; // 1..5
    let scrollRafId = null;
    let lastTs = null;
    let scrollAccum = 0;

    const overlay = document.createElement('div');
    overlay.id = 'pastoral-projector-overlay';
    overlay.className = 'projector-overlay';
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
          </div>
          <div class="projector-btn-group">
            <button type="button" class="proj-btn" id="proj-font-down" title="Reducir letra">A-</button>
            <button type="button" class="proj-btn" id="proj-font-up" title="Aumentar letra">A+</button>
          </div>
          <div class="projector-btn-group">
            <button type="button" class="proj-btn" id="proj-autoscroll-toggle" title="Auto-desplazamiento (Barra espaciadora)">▶ Auto</button>
            <select class="proj-select" id="proj-autoscroll-speed" title="Velocidad de lectura">
              <option value="1">1x</option>
              <option value="2" selected>2x</option>
              <option value="3">3x</option>
              <option value="4">4x</option>
              <option value="5">5x</option>
            </select>
          </div>
          <button type="button" class="proj-btn" id="proj-fullscreen-btn" title="Pantalla completa">⛶</button>
          <button type="button" class="proj-btn proj-btn-close" id="proj-close-btn" title="Cerrar (Esc)">✕ Cerrar</button>
        </div>
      </div>

      ${items.length > 1 ? '<div class="projector-setlist-bar" id="proj-setlist-bar"></div>' : ''}

      <div class="projector-stage" id="proj-stage">
        <div class="projector-lyrics-canvas" id="proj-lyrics-canvas"></div>
      </div>

      <div class="projector-bottombar">
        <div class="projector-hint">Atajos: ← / → cambiar canto &bull; Espacio auto-scroll &bull; M alternar Proyector/Atril &bull; Esc salir</div>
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
    const autoBtn = overlay.querySelector('#proj-autoscroll-toggle');
    const speedSel = overlay.querySelector('#proj-autoscroll-speed');
    const setlistBar = overlay.querySelector('#proj-setlist-bar');
    const counterEl = overlay.querySelector('#proj-counter');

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

      if (subEl) {
        const parts = [current.role];
        if (song.author) parts.push(song.author);
        if (mode === 'atril' && formattedKey) parts.push(`Tono: ${formattedKey}`);
        if (song.tempo) parts.push(song.tempo);
        subEl.textContent = parts.filter(Boolean).join(' • ');
      }
      if (keyPill) {
        keyPill.textContent = formattedKey || `${semitones >= 0 ? '+' : ''}${semitones}`;
      }
      if (notationBtn) {
        notationBtn.textContent = notation === 'latin' ? 'Do Re Mi' : 'C D E';
      }

      canvas.style.fontSize = `${(1.15 * fontScale).toFixed(2)}rem`;
      canvas.innerHTML = renderLyricsLinesHtml(song.lyricsWithChords || '', {
        showChords: mode === 'atril',
        semitones,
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
            renderView(true);
          });
        });
      }

      if (counterEl) {
        counterEl.textContent = `${currentIndex + 1} / ${items.length}`;
      }
      if (resetScroll && stage) {
        stage.scrollTop = 0;
      }
    }

    function cleanupAndClose() {
      stopAutoScroll();
      document.removeEventListener('keydown', onKeyDown);
      if (document.fullscreenElement === overlay && typeof document.exitFullscreen === 'function') {
        document.exitFullscreen().catch(() => {});
      }
      overlay.remove();
    }

    function onKeyDown(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        cleanupAndClose();
      } else if (e.key === 'ArrowRight' && items.length > 1) {
        e.preventDefault();
        currentIndex = (currentIndex + 1) % items.length;
        semitones = 0;
        renderView(true);
      } else if (e.key === 'ArrowLeft' && items.length > 1) {
        e.preventDefault();
        currentIndex = (currentIndex - 1 + items.length) % items.length;
        semitones = 0;
        renderView(true);
      } else if (e.key === ' ' || e.code === 'Space') {
        e.preventDefault();
        toggleAutoScroll();
      } else if (e.key.toLowerCase() === 'm') {
        e.preventDefault();
        mode = mode === 'projector' ? 'atril' : 'projector';
        fontScale = mode === 'projector' ? 1.35 : 1.05;
        renderView(false);
      }
    }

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
      renderView(true);
    });
    overlay.querySelector('#proj-next-btn')?.addEventListener('click', () => {
      currentIndex = (currentIndex + 1) % items.length;
      semitones = 0;
      renderView(true);
    });

    renderView(true);
    return { close: cleanupAndClose };
  }

  const PastoralProjector = {
    stripSongChords,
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
