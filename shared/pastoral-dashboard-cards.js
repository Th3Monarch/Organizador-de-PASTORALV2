/**
 * pastoral-dashboard-cards.js
 * Módulo de Tarjetas Espirituales del Dashboard:
 * - Santoral y Santo del Día (caché 24h, arte sacro, martirologio y reseña)
 * - Evangelio y Lecturas de la Misa (1ª Lectura, Salmo, Evangelio)
 * - Oración de la Mañana Escolar (audiencias, regeneración IA, copia e impresión PDF)
 */
(function (global) {
  'use strict';

  function cleanSaintText(str) {
    if (!str) return '';
    return String(str)
      .replace(/&iquest;?/gi, '¿')
      .replace(/&iexcl;?/gi, '¡')
      .replace(/&laquo;?/gi, '«')
      .replace(/&raquo;?/gi, '»')
      .replace(/&nbsp;?/gi, ' ')
      .replace(/&aacute;?/gi, 'á')
      .replace(/&eacute;?/gi, 'é')
      .replace(/&iacute;?/gi, 'í')
      .replace(/&oacute;?/gi, 'ó')
      .replace(/&uacute;?/gi, 'ú')
      .replace(/&ntilde;?/gi, 'ñ')
      .replace(/&Aacute;?/gi, 'Á')
      .replace(/&Eacute;?/gi, 'É')
      .replace(/&Iacute;?/gi, 'Í')
      .replace(/&Oacute;?/gi, 'Ó')
      .replace(/&Uacute;?/gi, 'Ú')
      .replace(/&Ntilde;?/gi, 'Ñ')
      .replace(/&#191;/g, '¿')
      .replace(/&#161;/g, '¡')
      .replace(/&#([0-9]{1,7});/g, (_, code) => {
        try { return String.fromCharCode(parseInt(code, 10)); } catch (_) { return ''; }
      });
  }

  function cleanScriptureText(str) {
    if (!str) return '';
    const cleaned = cleanSaintText(str);
    return cleaned
      .split(/\r?\n/)
      .filter((line) => {
        const l = line.trim().toLowerCase();
        if (!l) return true;
        if (l.includes('evangeliodeldia.org') || l.includes('evangelizo.org')) return false;
        if (l.includes('para recibir cada mañana') || l.includes('para recibir el evangelio')) return false;
        if (l.includes('extraído de la biblia') || l.includes('libro del pueblo de dios')) return false;
        if (l.includes('registrarse:') || l.includes('por correo electrónico, registrarse') || l.includes('registrarse')) return false;
        if (l.startsWith('fuente:') || l.includes('copyright') || l.includes('todos los derechos reservados')) return false;
        return true;
      })
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function getTodayDateKey(now = new Date()) {
    const d = now instanceof Date ? now : new Date(now);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function isSaintCacheValid(cache, now = Date.now()) {
    if (!cache || !cache.dateKey || !cache.name || !cache.history) return false;
    if (cache.imageUrl === undefined) return false;
    if (cache.history.includes('&iquest;') || cache.martirology?.includes('&iquest;')) return false;
    const todayKey = getTodayDateKey(new Date(now));
    if (cache.dateKey !== todayKey) return false;
    const ageMs = now - (cache.timestamp || 0);
    const ONE_DAY_MS = 24 * 60 * 60 * 1000;
    return ageMs >= 0 && ageMs < ONE_DAY_MS;
  }

  function isReadingCacheValid(cache, now = Date.now()) {
    if (!cache || !cache.dateKey) return false;
    const gText = typeof cache.gospel === 'string' ? cache.gospel : cache.gospel?.text;
    const frText = typeof cache.firstReading === 'string' ? cache.firstReading : cache.firstReading?.text;
    const psText = typeof cache.psalm === 'string' ? cache.psalm : cache.psalm?.text;
    if (!gText || !frText || !psText || frText === 'No disponible' || psText === 'No disponible') {
      return false;
    }
    const todayKey = getTodayDateKey(new Date(now));
    if (cache.dateKey !== todayKey) return false;
    const ageMs = now - (cache.timestamp || 0);
    const ONE_DAY_MS = 24 * 60 * 60 * 1000;
    return ageMs >= 0 && ageMs < ONE_DAY_MS;
  }

  function createController(deps = {}) {
    const {
      getState,
      getCurrentView,
      escapeHtml,
      showToast,
      switchView,
      openGenericModal,
      getGenericModalButtons,
      makeKeyboardClickable,
      exportPrintAreaToPdf
    } = deps;

    let isSaintLoading = false;
    let isGospelLoading = false;
    let activePrayerAudience = 'juvenil';
    let currentPrayerData = null;
    let morningPrayerReqSeq = 0;

    async function loadSaintOfTheDay(force = false) {
      const state = getState();
      const cached = state.saintOfTheDay;

      if (!force && isSaintCacheValid(cached)) {
        renderSaintCard(cached, true);
        return;
      }

      if (isSaintLoading) return;
      isSaintLoading = true;

      const historyElem = document.getElementById('saint-history-content');
      if (!cached || force) {
        if (historyElem) historyElem.innerHTML = '<p class="saint-loading-text" style="color:var(--text-muted); font-style:italic;">Consultando santoral del día...</p>';
      }

      try {
        const res = await window.pastoral.saints.getSaintOfTheDay({ force });
        if (res && res.success && res.saint) {
          state.saintOfTheDay = res.saint;
          window.pastoral.saveData(state, false);
          renderSaintCard(res.saint, res.cached);
        } else if (cached) {
          renderSaintCard(cached, true);
        } else if (historyElem) {
          historyElem.innerHTML = '<p style="color:var(--text-muted); font-style:italic;">No se pudo sincronizar el santoral. Haz clic en "Actualizar" para reintentar.</p>';
        }
      } catch (err) {
        console.warn('[app] Error cargando santo del día:', err);
        if (cached) {
          renderSaintCard(cached, true);
        } else if (historyElem) {
          historyElem.innerHTML = '<p style="color:var(--text-muted); font-style:italic;">No se pudo conectar con el servicio litúrgico. Haz clic en "Actualizar" para reintentar.</p>';
        }
      } finally {
        isSaintLoading = false;
      }
    }

    function renderSaintCard(saint, fromCache = true) {
      if (!saint) return;

      const nameElem = document.getElementById('saint-name');
      const titleElem = document.getElementById('saint-title-rank');
      const dateElem = document.getElementById('saint-card-date');
      const cacheBadge = document.getElementById('saint-card-cache-badge');
      const martirologyBox = document.getElementById('saint-martirology-box');
      const martirologyElem = document.getElementById('saint-martirology');
      const historyElem = document.getElementById('saint-history-content');
      const quoteBanner = document.getElementById('saint-quote-banner');
      const quoteElem = document.getElementById('saint-quote-text');
      const toggleBtn = document.getElementById('btn-toggle-saint-history');
      const imgContainer = document.getElementById('saint-image-container');
      const portraitImg = document.getElementById('saint-portrait-img');
      const avatarFallback = document.getElementById('saint-avatar-fallback');
      const viewImgBtn = document.getElementById('btn-view-saint-image');

      if (portraitImg && avatarFallback) {
        if (saint.imageUrl) {
          const showImage = () => {
            portraitImg.style.display = 'block';
            avatarFallback.style.display = 'none';
            if (viewImgBtn) viewImgBtn.style.display = 'inline-flex';
            if (imgContainer) {
              imgContainer.style.cursor = 'pointer';
              imgContainer.title = 'Haz clic para ampliar la imagen sagrada';
            }
          };

          portraitImg.onload = showImage;
          portraitImg.onerror = () => {
            portraitImg.style.display = 'none';
            avatarFallback.style.display = 'flex';
            if (viewImgBtn) viewImgBtn.style.display = 'none';
            if (imgContainer) {
              imgContainer.style.cursor = 'default';
              imgContainer.title = cleanSaintText(saint.name || 'Santo del Día');
            }
          };
          portraitImg.referrerPolicy = 'no-referrer';
          portraitImg.src = saint.imageUrl;

          if (portraitImg.complete && portraitImg.naturalWidth > 0) {
            showImage();
          }
        } else {
          portraitImg.style.display = 'none';
          avatarFallback.style.display = 'flex';
          if (viewImgBtn) viewImgBtn.style.display = 'none';
          if (imgContainer) {
            imgContainer.style.cursor = 'default';
            imgContainer.title = cleanSaintText(saint.name || 'Santo del Día');
          }
        }
      }

      if (nameElem) nameElem.textContent = cleanSaintText(saint.name || 'Santo del Día');
      if (titleElem) titleElem.textContent = cleanSaintText(saint.title || 'Liturgia de la Iglesia Católica');

      if (dateElem) {
        const now = new Date();
        dateElem.textContent = now.toLocaleDateString('es-ES', { day: 'numeric', month: 'long' });
      }

      if (cacheBadge) {
        if (fromCache) {
          cacheBadge.textContent = '✓ Guardado (ciclo 24h)';
          cacheBadge.style.color = 'var(--success)';
          cacheBadge.title = 'Datos guardados. No se volverá a consultar hasta transcurrir 24 horas.';
        } else {
          cacheBadge.textContent = '✨ Recién actualizado';
          cacheBadge.style.color = 'var(--primary)';
          cacheBadge.title = 'Actualizado ahora. Válido por 24 horas.';
        }
      }

      if (martirologyElem && martirologyBox) {
        const martText = cleanSaintText(saint.martirology || '');
        if (martText.trim()) {
          martirologyElem.textContent = martText;
          martirologyBox.style.display = 'block';
        } else {
          martirologyBox.style.display = 'none';
        }
      }

      if (historyElem) {
        const historyText = cleanSaintText(saint.history || saint.martirology || 'No se dispone de reseña histórica detallada para este día.');
        const paragraphs = historyText.split('\n\n').filter((p) => p.trim());
        historyElem.innerHTML = paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('');
        historyElem.classList.add('collapsed');
        if (toggleBtn) {
          toggleBtn.innerHTML = '<span>📖 Leer historia completa</span>';
        }
      }

      if (quoteBanner && quoteElem) {
        const qText = cleanSaintText(saint.quote || '');
        if (qText.trim()) {
          quoteElem.textContent = `«${qText}»`;
          quoteBanner.style.display = 'flex';
        } else {
          quoteBanner.style.display = 'none';
        }
      }
    }

    function showSaintImageModal(saint) {
      if (!saint || !saint.imageUrl) return;
      const cleanName = cleanSaintText(saint.name || 'Santo del Día');
      const cleanTitle = cleanSaintText(saint.title || 'Santoral Católico');
      const bodyHtml = `
        <div style="text-align: center; padding: 6px 0;">
          <div style="max-height: 440px; overflow: hidden; border-radius: 12px; margin-bottom: 14px; background: rgba(0,0,0,0.3); box-shadow: 0 8px 24px rgba(0,0,0,0.3); display: flex; align-items: center; justify-content: center; border: 1px solid var(--border-color);">
            <img id="saint-modal-preview-img" src="${escapeHtml(saint.imageUrl)}" referrerpolicy="no-referrer" alt="${escapeHtml(cleanName)}" style="max-width: 100%; max-height: 440px; object-fit: contain; display: block; border-radius: 12px;" />
          </div>
          <h4 style="margin: 0 0 6px 0; color: var(--text-primary); font-size: 1.15rem; font-weight: 700;">${escapeHtml(cleanName)}</h4>
          <p style="margin: 0; color: var(--text-muted); font-size: 0.88rem; font-style: italic;">${escapeHtml(cleanTitle)}</p>
        </div>
      `;
      openGenericModal({
        title: 'Arte Sacro - Retrato del Santo',
        bodyHtml,
        onSave: () => true
      });
      const modalImg = document.getElementById('saint-modal-preview-img');
      if (modalImg) {
        modalImg.addEventListener('error', () => {
          if (modalImg.parentElement) {
            modalImg.parentElement.innerHTML = '<p style="color:var(--text-muted); padding:30px;">No se pudo cargar la imagen en alta resolución.</p>';
          }
        });
      }
      const { saveBtn, cancelBtn } = typeof getGenericModalButtons === 'function' ? getGenericModalButtons() : {};
      if (saveBtn) saveBtn.style.display = 'none';
      if (cancelBtn) cancelBtn.textContent = 'Cerrar';
    }

    async function loadDailyReadings(force = false) {
      const state = getState();
      const cached = state.dailyReadings;

      if (!force && isReadingCacheValid(cached)) {
        renderGospelCard(cached, true);
        return;
      }

      if (isGospelLoading) return;
      isGospelLoading = true;

      const contentElem = document.getElementById('gospel-text-content');
      if (!cached || force) {
        if (contentElem) contentElem.innerHTML = '<p class="saint-loading-text" style="color:var(--text-muted); font-style:italic;">Consultando lecturas litúrgicas de hoy...</p>';
      }

      try {
        const res = await window.pastoral.readings.getDailyReadings({ force });
        if (res && res.success && res.readings) {
          state.dailyReadings = res.readings;
          window.pastoral.saveData(state, false);
          renderGospelCard(res.readings, res.cached);
        } else if (cached) {
          renderGospelCard(cached, true);
        }
      } catch (err) {
        console.warn('[app] Error cargando lecturas de hoy:', err);
        if (cached) {
          renderGospelCard(cached, true);
        }
      } finally {
        isGospelLoading = false;
      }
    }

    function renderGospelCard(readings, fromCache = true) {
      if (!readings) return;

      const gObj = (typeof readings.gospel === 'object' && readings.gospel !== null)
        ? readings.gospel
        : { title: 'Evangelio del Día', text: readings.gospel || '', shortText: '' };

      const litTitleElem = document.getElementById('gospel-liturgic-title');
      const titleElem = document.getElementById('gospel-title');
      const quoteSnippetElem = document.getElementById('gospel-quote-snippet');
      const textContentElem = document.getElementById('gospel-text-content');
      const cacheBadge = document.getElementById('gospel-cached-badge');
      const toggleBtn = document.getElementById('btn-toggle-gospel-text');

      if (litTitleElem) litTitleElem.textContent = cleanScriptureText(readings.liturgicTitle || 'Tiempo Ordinario');
      if (titleElem) titleElem.textContent = cleanScriptureText(gObj.title || 'Evangelio del Día');
      if (quoteSnippetElem) quoteSnippetElem.textContent = cleanScriptureText(gObj.shortText || gObj.text?.slice(0, 150) || 'Palabra del Señor');

      if (cacheBadge) {
        if (fromCache) {
          cacheBadge.textContent = '✓ Guardado (ciclo 24h)';
          cacheBadge.style.color = 'var(--success)';
        } else {
          cacheBadge.textContent = '✨ Recién actualizado';
          cacheBadge.style.color = 'var(--primary)';
        }
      }

      if (textContentElem) {
        const text = cleanScriptureText(gObj.text || '');
        const paragraphs = text.split(/\n\s*\n/).filter((p) => p.trim());
        if (paragraphs.length > 0) {
          textContentElem.innerHTML = paragraphs.map((p) => `<p>${escapeHtml(p.trim())}</p>`).join('');
        } else {
          textContentElem.innerHTML = '<p style="color:var(--text-muted); font-style:italic;">No se pudo cargar el texto del Evangelio.</p>';
        }
        textContentElem.classList.add('collapsed');
        if (toggleBtn) toggleBtn.innerHTML = '<span>📖 Leer Evangelio completo</span>';
      }
    }

    function openAllReadingsModal() {
      const state = getState();
      const readings = state.dailyReadings;
      if (!readings) {
        showToast('Cargando lecturas...', 'info');
        return;
      }

      const modal = document.getElementById('daily-readings-modal');
      if (!modal) return;

      const firstTitle = document.getElementById('readings-first-title');
      const firstText = document.getElementById('readings-first-text');
      const psalmTitle = document.getElementById('readings-psalm-title');
      const psalmText = document.getElementById('readings-psalm-text');
      const gospelTitle = document.getElementById('readings-gospel-title');
      const gospelText = document.getElementById('readings-gospel-text');

      const fObj = (typeof readings.firstReading === 'object' && readings.firstReading !== null)
        ? readings.firstReading
        : { title: 'Primera Lectura', text: readings.firstReading || '' };

      const pObj = (typeof readings.psalm === 'object' && readings.psalm !== null)
        ? readings.psalm
        : { title: 'Salmo Responsorial', text: readings.psalm || '' };

      const gObj = (typeof readings.gospel === 'object' && readings.gospel !== null)
        ? readings.gospel
        : { title: 'Santo Evangelio', text: readings.gospel || '' };

      if (firstTitle) firstTitle.textContent = cleanScriptureText(fObj.title || 'Primera Lectura');
      if (firstText) {
        const cleanFirst = cleanScriptureText(fObj.text || 'Palabra de Dios');
        firstText.innerHTML = cleanFirst.split(/\n\s*\n/).filter(Boolean).map((p) => `<p>${escapeHtml(p.trim())}</p>`).join('');
      }

      if (psalmTitle) psalmTitle.textContent = cleanScriptureText(pObj.title || 'Salmo Responsorial');
      if (psalmText) {
        const cleanPs = cleanScriptureText(pObj.text || 'Palabra de Dios');
        psalmText.innerHTML = cleanPs.split(/\n\s*\n/).filter(Boolean).map((p) => `<p>${escapeHtml(p.trim())}</p>`).join('');
      }

      if (gospelTitle) gospelTitle.textContent = cleanScriptureText(gObj.title || 'Santo Evangelio');
      if (gospelText) {
        const cleanGsp = cleanScriptureText(gObj.text || '');
        gospelText.innerHTML = cleanGsp.split(/\n\s*\n/).filter(Boolean).map((p) => `<p>${escapeHtml(p.trim())}</p>`).join('');
      }

      modal.style.display = 'flex';
    }

    function renderMorningPrayerCard(p) {
      if (!p || typeof p !== 'object') return;
      currentPrayerData = p;
      const cardTitle = document.getElementById('prayer-card-title');
      const cardSign = document.getElementById('prayer-card-sign');
      const cardEcho = document.getElementById('prayer-card-gospel-echo');
      const cardRefl = document.getElementById('prayer-card-reflection');
      const cardPetitions = document.getElementById('prayer-card-petitions-list');
      const cardClosing = document.getElementById('prayer-card-closing');

      if (cardTitle) cardTitle.textContent = cleanSaintText(p.title || 'Oración de la Mañana');
      if (cardSign) cardSign.textContent = cleanSaintText(p.signOfCross || 'En el nombre del Padre, y del Hijo y del Espíritu Santo. Amén.');
      if (cardEcho) {
        const echo = cleanSaintText(p.gospelEcho || '');
        cardEcho.textContent = echo;
        cardEcho.style.display = echo ? '' : 'none';
      }
      if (cardRefl) {
        const paragraphs = (p.reflection || '').split(/\n\s*\n/).filter(Boolean);
        cardRefl.innerHTML = paragraphs.map((para) => `<p>${escapeHtml(cleanSaintText(para))}</p>`).join('');
      }
      if (cardPetitions) {
        const list = Array.isArray(p.petitions) ? p.petitions : [];
        cardPetitions.innerHTML = list.map((item) => `<li>${escapeHtml(cleanSaintText(item))}</li>`).join('');
      }
      if (cardClosing) cardClosing.textContent = cleanSaintText(p.closing || 'Amén.');
    }

    function openMorningPrayerWithData(prayerData) {
      const modal = document.getElementById('morning-prayer-modal');
      if (!modal || !prayerData) return;
      morningPrayerReqSeq++;
      modal.style.display = 'flex';
      document.querySelectorAll('#prayer-audience-tabs .segmented-btn').forEach((btn) => {
        btn.classList.remove('active');
      });
      renderMorningPrayerCard(prayerData);
    }

    async function openMorningPrayerModal(audience = activePrayerAudience, forceRegen = false) {
      activePrayerAudience = audience;
      const reqSeq = ++morningPrayerReqSeq;
      const modal = document.getElementById('morning-prayer-modal');
      if (!modal) return;

      modal.style.display = 'flex';

      document.querySelectorAll('#prayer-audience-tabs .segmented-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.audience === audience);
      });

      const cardTitle = document.getElementById('prayer-card-title');
      const cardRefl = document.getElementById('prayer-card-reflection');

      if (cardTitle) cardTitle.textContent = 'Preparando oración para el colegio...';
      if (cardRefl) cardRefl.innerHTML = '<p style="color:var(--text-muted); font-style:italic;">Consultando con el Evangelio de hoy...</p>';

      try {
        const state = getState();
        const res = await window.pastoral.readings.generateMorningPrayer({
          audience,
          gospel: state.dailyReadings?.gospel,
          force: forceRegen
        });

        if (reqSeq !== morningPrayerReqSeq) return;

        if (res && res.success && res.prayer && typeof res.prayer === 'object') {
          renderMorningPrayerCard(res.prayer);
        }
      } catch (err) {
        console.warn('[app] Error generando oración matutina:', err);
        if (cardRefl) cardRefl.textContent = 'Señor Jesús, bendice nuestra jornada escolar. Haznos instrumentos de tu paz y sabiduría. Amén.';
      }
    }

    function bindEvents() {
      document.getElementById('btn-toggle-saint-history')?.addEventListener('click', () => {
        const historyElem = document.getElementById('saint-history-content');
        const toggleBtn = document.getElementById('btn-toggle-saint-history');
        if (!historyElem || !toggleBtn) return;

        const isCollapsed = historyElem.classList.toggle('collapsed');
        toggleBtn.innerHTML = isCollapsed
          ? '<span>📖 Leer historia completa</span>'
          : '<span>▲ Ver menos</span>';
      });

      document.getElementById('btn-copy-saint-history')?.addEventListener('click', () => {
        const saint = getState().saintOfTheDay;
        if (!saint) {
          showToast('No hay reseña disponible para copiar', 'warning');
          return;
        }
        const cleanName = cleanSaintText(saint.name);
        const cleanTitle = cleanSaintText(saint.title || 'Santoral Católico');
        const cleanMart = cleanSaintText(saint.martirology || '');
        const cleanHist = cleanSaintText(saint.history || '');
        const cleanQuote = cleanSaintText(saint.quote || '');

        const textToCopy = [
          `🕊️ SANTO DEL DÍA: ${cleanName} (${cleanTitle})`,
          cleanMart ? `\n📖 Martirologio Romano:\n${cleanMart}` : '',
          `\n📜 Reseña Histórica:\n${cleanHist}`,
          cleanQuote ? `\n💬 Frase espiritual: «${cleanQuote}»` : ''
        ].filter(Boolean).join('\n');

        navigator.clipboard.writeText(textToCopy).then(() => {
          showToast(`¡Reseña de ${cleanName} copiada al portapapeles!`, 'success');
        }).catch(() => {
          showToast('No se pudo copiar al portapapeles', 'error');
        });
      });

      const saintImgContainer = document.getElementById('saint-image-container');
      saintImgContainer?.addEventListener('click', () => {
        const saint = getState().saintOfTheDay;
        if (saint && saint.imageUrl) showSaintImageModal(saint);
      });
      if (typeof makeKeyboardClickable === 'function') {
        makeKeyboardClickable(saintImgContainer);
      }

      document.getElementById('btn-view-saint-image')?.addEventListener('click', () => {
        const saint = getState().saintOfTheDay;
        if (saint && saint.imageUrl) showSaintImageModal(saint);
      });

      document.getElementById('btn-ask-ai-saint')?.addEventListener('click', () => {
        const saint = getState().saintOfTheDay;
        const name = saint ? saint.name : 'los santos de hoy';
        const title = saint && saint.title ? ` (${saint.title})` : '';

        switchView('ai-chat');
        const textarea = document.getElementById('chat-textarea');
        if (textarea) {
          textarea.value = `Cuéntame sobre la vida y virtudes de ${name}${title}, y qué lecciones prácticas podemos reflexionar y enseñar hoy a nuestra comunidad escolar en la pastoral.`;
          textarea.focus();
        }
      });

      document.getElementById('btn-refresh-saint')?.addEventListener('click', () => {
        showToast('Actualizando santoral del día...', 'info');
        loadSaintOfTheDay(true);
      });

      document.getElementById('btn-toggle-gospel-text')?.addEventListener('click', () => {
        const contentElem = document.getElementById('gospel-text-content');
        const toggleBtn = document.getElementById('btn-toggle-gospel-text');
        if (!contentElem || !toggleBtn) return;

        const isCollapsed = contentElem.classList.toggle('collapsed');
        toggleBtn.innerHTML = isCollapsed
          ? '<span>📖 Leer Evangelio completo</span>'
          : '<span>▲ Ver menos</span>';
      });

      document.getElementById('btn-copy-gospel')?.addEventListener('click', () => {
        const readings = getState().dailyReadings;
        if (!readings || !readings.gospel) {
          showToast('No hay Evangelio disponible para copiar', 'warning');
          return;
        }
        const textToCopy = `📖 ${cleanScriptureText(readings.gospel.title)}\n\n${cleanScriptureText(readings.gospel.text)}\n\nPalabra del Señor. Gloria a Ti, Señor Jesús.`;
        navigator.clipboard.writeText(textToCopy).then(() => {
          showToast('¡Evangelio del día copiado al portapapeles!', 'success');
        }).catch(() => {
          showToast('Error al copiar al portapapeles', 'error');
        });
      });

      document.getElementById('btn-refresh-gospel')?.addEventListener('click', () => {
        showToast('Actualizando Evangelio y lecturas...', 'info');
        loadDailyReadings(true);
      });

      document.getElementById('btn-view-all-readings')?.addEventListener('click', () => {
        openAllReadingsModal();
      });

      document.getElementById('daily-readings-close-btn')?.addEventListener('click', () => {
        const modal = document.getElementById('daily-readings-modal');
        if (modal) modal.style.display = 'none';
      });

      document.getElementById('daily-readings-close-action-btn')?.addEventListener('click', () => {
        const modal = document.getElementById('daily-readings-modal');
        if (modal) modal.style.display = 'none';
      });

      document.getElementById('daily-readings-copy-btn')?.addEventListener('click', () => {
        const r = getState().dailyReadings;
        if (!r) return;
        const fObj = (typeof r.firstReading === 'object' && r.firstReading !== null) ? r.firstReading : { title: 'Primera Lectura', text: r.firstReading || '' };
        const pObj = (typeof r.psalm === 'object' && r.psalm !== null) ? r.psalm : { title: 'Salmo Responsorial', text: r.psalm || '' };
        const gObj = (typeof r.gospel === 'object' && r.gospel !== null) ? r.gospel : { title: 'Santo Evangelio', text: r.gospel || '' };

        const txt = [
          `🕊️ LECTURAS DE LA MISA: ${cleanScriptureText(r.liturgicTitle || 'Tiempo Ordinario')}`,
          `\n📖 ${cleanScriptureText(fObj.title)}:\n${cleanScriptureText(fObj.text)}`,
          `\n🎵 ${cleanScriptureText(pObj.title)}:\n${cleanScriptureText(pObj.text)}`,
          `\n✝️ ${cleanScriptureText(gObj.title)}:\n${cleanScriptureText(gObj.text)}`
        ].filter(Boolean).join('\n\n');

        navigator.clipboard.writeText(txt).then(() => {
          showToast('¡Lecturas de la misa copiadas al portapapeles!', 'success');
        });
      });

      document.getElementById('btn-open-morning-prayer-modal')?.addEventListener('click', () => {
        openMorningPrayerModal('juvenil');
      });

      document.getElementById('prayer-modal-close-btn')?.addEventListener('click', () => {
        const modal = document.getElementById('morning-prayer-modal');
        if (modal) modal.style.display = 'none';
      });

      document.querySelectorAll('#prayer-audience-tabs .segmented-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          openMorningPrayerModal(btn.dataset.audience);
        });
      });

      document.getElementById('prayer-modal-ai-regen-btn')?.addEventListener('click', () => {
        showToast('Regenerando oración con IA...', 'info');
        openMorningPrayerModal(activePrayerAudience, true);
      });

      document.getElementById('prayer-modal-copy-btn')?.addEventListener('click', () => {
        if (!currentPrayerData) {
          showToast('No hay oración disponible para copiar', 'warning');
          return;
        }
        const p = currentPrayerData;
        const petitionsTxt = (p.petitions || []).map((pet) => `• ${cleanSaintText(pet)}`).join('\n');
        const fullPrayer = [
          `🕊️ ${cleanSaintText(p.title)}`,
          p.signOfCross,
          p.gospelEcho ? `\n📖 Palabra de hoy:\n«${cleanSaintText(p.gospelEcho)}»` : '',
          `\n🙏 Reflexión para la sala de clases:\n${cleanSaintText(p.reflection)}`,
          petitionsTxt ? `\n🙌 Peticiones comunitarias:\n${petitionsTxt}` : '',
          `\n✨ Cierre:\n${cleanSaintText(p.closing)}`
        ].filter(Boolean).join('\n');

        navigator.clipboard.writeText(fullPrayer).then(() => {
          showToast('¡Oración de la mañana copiada al portapapeles!', 'success');
        });
      });

      document.getElementById('prayer-modal-print-btn')?.addEventListener('click', async () => {
        if (!currentPrayerData) return;
        const p = currentPrayerData;
        const html = window.PastoralExports
          ? window.PastoralExports.buildPrayerPrintHtml(p, {
              schoolName: getState().settings?.schoolName || 'Colegio Católico',
              cleanTextFn: cleanSaintText
            })
          : '';
        if (!html) return;
        const safeName = window.PastoralExports
          ? window.PastoralExports.sanitizePdfFilename('oracion-', p.title, 'manana')
          : 'oracion-manana.pdf';
        await exportPrintAreaToPdf(html, safeName, 'PDF de oración generado correctamente');
      });

      setInterval(() => {
        if (typeof getCurrentView === 'function' && getCurrentView() === 'dashboard') {
          const cached = getState().saintOfTheDay;
          if (!isSaintCacheValid(cached)) {
            loadSaintOfTheDay(false);
          }
        }
      }, 30 * 60 * 1000);
    }

    return {
      loadSaintOfTheDay,
      renderSaintCard,
      loadDailyReadings,
      renderGospelCard,
      openMorningPrayerModal,
      openMorningPrayerWithData,
      bindEvents
    };
  }

  const PastoralDashboardCards = {
    cleanSaintText,
    cleanScriptureText,
    getTodayDateKey,
    isSaintCacheValid,
    isReadingCacheValid,
    createController
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PastoralDashboardCards;
  }
  if (global) {
    global.PastoralDashboardCards = PastoralDashboardCards;
  }
})(typeof window !== 'undefined' ? window : globalThis);
