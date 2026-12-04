/**
 * pastoral-chat-extract.js
 * Funciones puras para convertir respuestas Markdown del Asistente IA en:
 * 1) Objeto de Guión Litúrgico (para openScriptEditorModal)
 * 2) Objeto de Oración Matutina (para el modal de Oración de la Mañana)
 *
 * Compatible con navegador y Node (UMD, sin lookbehind en regex).
 */

(function (global) {
  'use strict';

  const DEFAULT_SIGN_OF_CROSS = 'En el nombre del Padre, y del Hijo y del Espíritu Santo. Amén.';
  const DEFAULT_PETITION_RESPONSE = 'Te lo pedimos, Señor.';

  function normalizeText(str) {
    return String(str || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim();
  }

  function stripInlineMarkdown(str) {
    return String(str || '')
      .replace(/^\s*#{1,6}\s+/, '')
      .replace(/^\s*>\s?/, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/\*([^*\n]+)\*/g, '$1')
      .replace(/_([^_\n]+)_/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .trim();
  }

  function cleanHeadingTitle(raw) {
    return stripInlineMarkdown(raw)
      .replace(/^[\u2600-\u27BF\uD83C-\uDBFF\uDC00-\uDFFF\s]+/, '')
      .replace(/^(?:[IVXLCDM]+|\d+)\s*[.):\-–]\s*/i, '')
      .replace(/:\s*$/, '')
      .trim();
  }

  /**
   * Clasifica un encabezado Markdown en la sección litúrgica correspondiente.
   */
  function classifyScriptHeading(rawHeading) {
    const clean = cleanHeadingTitle(rawHeading);
    const norm = normalizeText(clean);
    if (!norm) return null;

    if (/canto\s+de\s+entrada|canto\s+inicial/.test(norm)) return 'entranceSong';
    if (/canto\s+(?:de\s+)?ofertorio|canto\s+(?:de\s+)?ofrendas/.test(norm)) return 'offertorySong';
    if (/canto\s+de\s+comunion/.test(norm)) return 'communionSong';
    if (/canto\s+(?:de\s+)?(?:salida|envio|final|despedida)/.test(norm)) return 'recessionalSong';

    if (/monicion\s+(?:de\s+)?entrada|monicion\s+inicial|saludo\s+inicial/.test(norm)) return 'entranceCommentary';
    if (/acto\s+penitencial|rito\s+penitencial|peticion\s+de\s+perdon|senor\s+ten\s+piedad/.test(norm)) return 'penitentialAct';
    if (/monicion\s+(?:a\s+las\s+|de\s+)?lecturas/.test(norm)) return 'wordCommentary';
    if (/primera\s+lectura|1ra\s+lectura|1a\s+lectura|lectura\s+biblica/.test(norm)) return 'firstReading';
    if (/salmo/.test(norm)) return 'psalm';
    if (/evangelio/.test(norm)) return 'gospel';
    if (/homilia|puntos\s+clave|guia\s+de\s+homilia|reflexion/.test(norm)) return 'homilyNotes';
    if (/peticiones|oracion\s+de\s+los\s+fieles|oracion\s+universal|intenciones/.test(norm)) return 'petitions';
    if (/ofrendas|presentacion\s+de\s+(?:los\s+)?dones|ofertorio/.test(norm)) return 'offertory';
    if (/comunion/.test(norm)) return 'communion';
    if (/accion\s+de\s+gracias|oracion\s+final|oracion\s+postcomunion|despedida|envio/.test(norm)) return 'thanksgivingPrayer';

    // Encabezados contenedores generales
    if (/^ritos\s+iniciales$/.test(norm)) return 'initialRitesContainer';
    if (/^liturgia\s+de\s+la\s+palabra$/.test(norm)) return 'wordLiturgyContainer';
    if (/^liturgia\s+eucaristica$/.test(norm)) return 'eucharisticContainer';
    if (/^(?:ritos\s+de\s+)?conclusion$/.test(norm)) return 'concludingContainer';

    return null;
  }

  /**
   * Detecta si una línea es un encabezado de sección (Markdown # o línea en negrita independiente).
   */
  function parseSectionHeaderLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return null;

    const hashMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (hashMatch) {
      return {
        level: hashMatch[1].length,
        rawTitle: hashMatch[2].trim(),
        inlineRest: ''
      };
    }

    // Encabezado independiente en negrita: **Monición de Entrada:** o **1. Primera Lectura**
    const boldOnlyMatch = trimmed.match(/^\*\*([^*]+?)\*\*\s*:?\s*$/);
    if (boldOnlyMatch) {
      return {
        level: 3,
        rawTitle: boldOnlyMatch[1].trim(),
        inlineRest: ''
      };
    }

    // Línea con etiqueta en negrita + texto en la misma línea si coincide con una sección conocida
    const boldInlineMatch = trimmed.match(/^\*\*([^:*]+?):?\*\*\s*:?\s+(.+)$/);
    if (boldInlineMatch && classifyScriptHeading(boldInlineMatch[1])) {
      return {
        level: 3,
        rawTitle: boldInlineMatch[1].trim(),
        inlineRest: boldInlineMatch[2].trim()
      };
    }

    return null;
  }

  function extractInlineSongLines(lines, targetSongs) {
    const remaining = [];
    for (const line of lines) {
      const clean = stripInlineMarkdown(line).replace(/^[-•*]\s+/, '');
      const m = clean.match(/^canto\s+(?:de\s+)?(entrada|inicial|ofertorio|ofrendas|comuni[oó]n|salida|env[ií]o|final)\s*:\s*(.+)$/i);
      if (m) {
        const kind = normalizeText(m[1]);
        const songName = m[2].trim();
        if ((kind === 'entrada' || kind === 'inicial') && !targetSongs.entranceSong) {
          targetSongs.entranceSong = songName;
        } else if ((kind === 'ofertorio' || kind === 'ofrendas') && !targetSongs.offertorySong) {
          targetSongs.offertorySong = songName;
        } else if (kind === 'comunion' && !targetSongs.communionSong) {
          targetSongs.communionSong = songName;
        } else if ((kind === 'salida' || kind === 'envio' || kind === 'final') && !targetSongs.recessionalSong) {
          targetSongs.recessionalSong = songName;
        }
        continue;
      }
      remaining.push(line);
    }
    return remaining;
  }

  function cleanSectionBody(lines) {
    return lines
      .map(l => stripInlineMarkdown(l))
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function parsePetitionsSection(lines) {
    let defaultResponse = DEFAULT_PETITION_RESPONSE;
    const rawItems = [];
    let current = '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;

      const clean = stripInlineMarkdown(line);
      const sharedRespMatch = clean.match(/^(?:respuesta(?:\s+comunitaria|\s+general)?|a\s+cada\s+intenci[oó]n\s+respondemos|r\/?)\s*:\s*(.+)$/i);
      if (sharedRespMatch && !current && rawItems.length === 0) {
        defaultResponse = sharedRespMatch[1].replace(/^["«]|["»]$/g, '').trim() || DEFAULT_PETITION_RESPONSE;
        continue;
      }

      const itemStart = line.match(/^(?:[-*•]|\d+[.)])\s+(.+)$/);
      if (itemStart) {
        if (current) rawItems.push(current);
        current = itemStart[1].trim();
      } else if (current) {
        // Línea de continuación (posiblemente la respuesta en segunda línea)
        current += ' ' + line;
      } else {
        rawItems.push(line);
      }
    }
    if (current) rawItems.push(current);

    const petitions = [];
    for (const raw of rawItems) {
      let clean = stripInlineMarkdown(raw);
      if (!clean) continue;

      let response = defaultResponse;
      // Buscar respuesta al final: "R: ...", "(R: ...)", "R/. ...", "Respuesta: ..."
      const respMatch = clean.match(/^(.*?)\s*(?:\(\s*)?(?:r\/?\.?|respuesta)\s*:\s*([^)]+?)\s*\)?\.?$/i);
      if (respMatch && respMatch[1].trim()) {
        clean = respMatch[1].replace(/[—–\-]\s*$/, '').trim();
        response = respMatch[2].replace(/^["«]|["»]$/g, '').trim() || defaultResponse;
      } else {
        const parenResp = clean.match(/^(.*?)\s*\(\s*([^()]*?(?:te lo pedimos|esc[uú]chanos|se[ñn]or)[^()]*)\s*\)\s*$/i);
        if (parenResp && parenResp[1].trim()) {
          clean = parenResp[1].trim();
          response = parenResp[2].trim();
        }
      }

      if (clean) {
        petitions.push({ intention: clean, response });
      }
    }

    return petitions;
  }

  function parseOffertorySection(lines, songTargets) {
    const bodyLines = extractInlineSongLines(lines, songTargets);
    const offerings = [];
    const commentaryLines = [];

    for (const rawLine of bodyLines) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;

      const listMatch = trimmed.match(/^(?:[-*•]|\d+[.)])\s+(.+)$/);
      if (listMatch) {
        const cleanItem = stripInlineMarkdown(listMatch[1]);
        const splitMatch = cleanItem.match(/^([^:—–\-]{2,70}?)\s*(?::|—|–|\s-\s)\s*(.+)$/);
        if (splitMatch) {
          offerings.push({
            item: splitMatch[1].trim(),
            meaning: splitMatch[2].trim()
          });
        } else if (cleanItem) {
          offerings.push({ item: cleanItem, meaning: '' });
        }
      } else {
        const clean = stripInlineMarkdown(trimmed)
          .replace(/^monici[oó]n(?:\s+de\s+ofrendas|\s+de\s+ofertorio)?\s*:\s*/i, '');
        if (clean) commentaryLines.push(clean);
      }
    }

    return {
      offertoryCommentary: commentaryLines.join('\n').trim(),
      offerings
    };
  }

  function inferScriptType(title, markdown) {
    const norm = normalizeText(`${title} ${markdown.slice(0, 300)}`);
    if (norm.includes('primer viernes')) return 'Primer Viernes';
    if (norm.includes('graduacion') || norm.includes('licenciatura')) return 'Graduación';
    if (norm.includes('liturgia de la palabra')) return 'Liturgia de la Palabra';
    if (norm.includes('misa de curso')) return 'Misa de Curso';
    return 'Misa Escolar';
  }

  /**
   * Convierte una respuesta Markdown de la IA en un objeto de Guión Litúrgico compatible con openScriptEditorModal.
   * @param {string} markdown
   * @returns {Object}
   */
  function extractLiturgicalScriptFromMarkdown(markdown) {
    const src = String(markdown || '').trim();
    const lines = src.split(/\r?\n/);

    const sections = [];
    const preamble = [];
    let currentSection = null;
    let detectedTitle = '';

    for (const line of lines) {
      const header = parseSectionHeaderLine(line);
      if (header) {
        const sectionKey = classifyScriptHeading(header.rawTitle);
        if (!sectionKey && !detectedTitle && header.level <= 2) {
          detectedTitle = cleanHeadingTitle(header.rawTitle)
            .replace(/^guion\s+liturgico\s*:\s*/i, '')
            .replace(/^guión\s+litúrgico\s*:\s*/i, '')
            .trim();
          continue;
        }
        if (sectionKey) {
          if (currentSection) sections.push(currentSection);
          currentSection = {
            key: sectionKey,
            lines: header.inlineRest ? [header.inlineRest] : []
          };
          continue;
        }
      }

      if (currentSection) {
        currentSection.lines.push(line);
      } else {
        preamble.push(line);
      }
    }
    if (currentSection) sections.push(currentSection);

    // Extraer metadatos del preámbulo
    let theme = '';
    let course = '';
    let celebrant = '';
    let explicitType = '';

    for (const rawLine of preamble) {
      const clean = stripInlineMarkdown(rawLine).replace(/^[-*•]\s+/, '');
      if (!clean) continue;
      let m;
      if ((m = clean.match(/^(?:t[ií]tulo|celebraci[oó]n)\s*:\s*(.+)$/i)) && !detectedTitle) {
        detectedTitle = m[1].trim();
      } else if ((m = clean.match(/^(?:lema|tema|eje\s+pastoral)\s*:\s*(.+)$/i))) {
        theme = m[1].replace(/^["«]|["»]$/g, '').trim();
      } else if ((m = clean.match(/^(?:curso|destinatarios|participantes)\s*:\s*(.+)$/i))) {
        course = m[1].trim();
      } else if ((m = clean.match(/^(?:celebrante|sacerdote|preside)\s*:\s*(.+)$/i))) {
        celebrant = m[1].trim();
      } else if ((m = clean.match(/^tipo\s*:\s*(.+)$/i))) {
        explicitType = m[1].trim();
      }
    }

    if (!detectedTitle) {
      const firstLine = preamble.map(stripInlineMarkdown).find(Boolean) || '';
      detectedTitle = firstLine.slice(0, 80) || 'Guión Litúrgico desde IA';
    }

    const result = {
      title: detectedTitle,
      type: explicitType || inferScriptType(detectedTitle, src),
      theme,
      course,
      celebrant,
      initialRites: {
        entranceCommentary: '',
        entranceSong: '',
        penitentialAct: ''
      },
      wordLiturgy: {
        wordCommentary: '',
        firstReading: '',
        psalm: '',
        gospel: '',
        homilyNotes: ''
      },
      petitions: [],
      offertory: {
        offertoryCommentary: '',
        offerings: [],
        offertorySong: ''
      },
      communion: {
        communionCommentary: '',
        communionSong: ''
      },
      concludingRites: {
        thanksgivingPrayer: '',
        recessionalSong: ''
      }
    };

    const songTargets = {
      entranceSong: '',
      offertorySong: '',
      communionSong: '',
      recessionalSong: ''
    };

    let matchedCount = 0;

    for (const sec of sections) {
      const contentLines = extractInlineSongLines(sec.lines, songTargets);
      const text = cleanSectionBody(contentLines);

      switch (sec.key) {
        case 'entranceCommentary':
          if (text) { result.initialRites.entranceCommentary = text; matchedCount++; }
          break;
        case 'entranceSong':
          if (text) { songTargets.entranceSong = text; matchedCount++; }
          break;
        case 'penitentialAct':
          if (text) { result.initialRites.penitentialAct = text; matchedCount++; }
          break;
        case 'wordCommentary':
          if (text) { result.wordLiturgy.wordCommentary = text; matchedCount++; }
          break;
        case 'firstReading':
          if (text) { result.wordLiturgy.firstReading = text; matchedCount++; }
          break;
        case 'psalm':
          if (text) { result.wordLiturgy.psalm = text; matchedCount++; }
          break;
        case 'gospel':
          if (text) { result.wordLiturgy.gospel = text; matchedCount++; }
          break;
        case 'homilyNotes':
          if (text) { result.wordLiturgy.homilyNotes = text; matchedCount++; }
          break;
        case 'petitions': {
          const parsedPets = parsePetitionsSection(contentLines);
          if (parsedPets.length > 0) {
            result.petitions = parsedPets;
            matchedCount++;
          }
          break;
        }
        case 'offertory': {
          const off = parseOffertorySection(contentLines, songTargets);
          if (off.offertoryCommentary) result.offertory.offertoryCommentary = off.offertoryCommentary;
          if (off.offerings.length > 0) result.offertory.offerings = off.offerings;
          if (off.offertoryCommentary || off.offerings.length > 0) matchedCount++;
          break;
        }
        case 'offertorySong':
          if (text) { songTargets.offertorySong = text; matchedCount++; }
          break;
        case 'communion':
          if (text) { result.communion.communionCommentary = text; matchedCount++; }
          break;
        case 'communionSong':
          if (text) { songTargets.communionSong = text; matchedCount++; }
          break;
        case 'thanksgivingPrayer':
          if (text) { result.concludingRites.thanksgivingPrayer = text; matchedCount++; }
          break;
        case 'recessionalSong':
          if (text) { songTargets.recessionalSong = text; matchedCount++; }
          break;
        case 'initialRitesContainer':
          if (text && !result.initialRites.entranceCommentary) {
            result.initialRites.entranceCommentary = text;
          }
          break;
        case 'wordLiturgyContainer':
          if (text && !result.wordLiturgy.wordCommentary) {
            result.wordLiturgy.wordCommentary = text;
          }
          break;
        default:
          break;
      }
    }

    if (songTargets.entranceSong) result.initialRites.entranceSong = songTargets.entranceSong;
    if (songTargets.offertorySong) result.offertory.offertorySong = songTargets.offertorySong;
    if (songTargets.communionSong) result.communion.communionSong = songTargets.communionSong;
    if (songTargets.recessionalSong) result.concludingRites.recessionalSong = songTargets.recessionalSong;

    if (matchedCount === 0 && src) {
      result.initialRites.entranceCommentary = stripInlineMarkdown(src);
    }

    return result;
  }

  function classifyPrayerHeading(rawHeading) {
    const norm = normalizeText(cleanHeadingTitle(rawHeading));
    if (!norm) return null;
    if (/senal\s+de\s+la\s+cruz|inicio/.test(norm)) return 'signOfCross';
    if (/palabra\s+de\s+hoy|evangelio|cita\s+biblica|texto\s+biblico|eco\s+del\s+evangelio|lectura/.test(norm)) return 'gospelEcho';
    if (/peticiones|intenciones|suplicas|oracion\s+de\s+los\s+fieles|oracion\s+comunitaria/.test(norm)) return 'petitions';
    if (/cierre|oracion\s+final|conclusion|despedida|envio|bendicion/.test(norm)) return 'closing';
    if (/^(?:reflexion|meditacion|desarrollo)$/.test(norm) || /reflexion|meditacion/.test(norm)) return 'reflection';
    return null;
  }

  /**
   * Convierte una respuesta Markdown de la IA en un objeto de Oración Matutina:
   * { title, signOfCross, gospelEcho, reflection, petitions, closing }
   * @param {string} markdown
   * @returns {Object}
   */
  function extractMorningPrayerFromMarkdown(markdown) {
    const src = String(markdown || '').trim();
    const lines = src.split(/\r?\n/);

    let title = '';
    let signOfCross = '';
    let gospelEcho = '';
    let closing = '';
    const reflectionParts = [];
    const petitions = [];
    const looseParagraphs = [];

    let currentKey = null;
    let currentLines = [];

    const flushPrayerSection = () => {
      if (!currentKey || currentLines.length === 0) {
        currentLines = [];
        return;
      }
      if (currentKey === 'petitions') {
        const parsed = parsePetitionsSection(currentLines);
        for (const p of parsed) {
          if (p.intention) petitions.push(p.intention);
        }
      } else {
        const text = cleanSectionBody(currentLines);
        if (text) {
          if (currentKey === 'signOfCross' && !signOfCross) signOfCross = text;
          else if (currentKey === 'gospelEcho' && !gospelEcho) gospelEcho = text;
          else if (currentKey === 'closing') closing = closing ? `${closing}\n${text}` : text;
          else if (currentKey === 'reflection') reflectionParts.push(text);
        }
      }
      currentLines = [];
    };

    for (const line of lines) {
      const header = parseSectionHeaderLine(line);
      if (header) {
        if (header.level === 1 && !title) {
          title = cleanHeadingTitle(header.rawTitle);
          continue;
        }
        const pKey = classifyPrayerHeading(header.rawTitle);
        if (!pKey && !title && header.level <= 2) {
          title = cleanHeadingTitle(header.rawTitle);
          continue;
        }
        if (pKey) {
          flushPrayerSection();
          currentKey = pKey;
          if (header.inlineRest) currentLines.push(header.inlineRest);
          continue;
        }
      }

      if (currentKey) {
        currentLines.push(line);
      } else {
        const trimmed = line.trim();
        if (!trimmed) {
          looseParagraphs.push('');
          continue;
        }
        const clean = stripInlineMarkdown(trimmed);
        if (!signOfCross && /en\s+el\s+nombre\s+del\s+padre/i.test(normalizeText(clean))) {
          signOfCross = clean;
          continue;
        }
        if (!gospelEcho && trimmed.startsWith('>')) {
          gospelEcho = clean.replace(/^[«"]|[»"]$/g, '').trim();
          continue;
        }
        // Detectar lista de peticiones sin encabezado explícito
        if (/^(?:[-*•]|\d+[.)])\s+/.test(trimmed)) {
          const itemTxt = stripInlineMarkdown(trimmed.replace(/^(?:[-*•]|\d+[.)])\s+/, ''));
          if (itemTxt) petitions.push(itemTxt);
          continue;
        }
        looseParagraphs.push(clean);
      }
    }
    flushPrayerSection();

    const looseJoined = looseParagraphs
      .join('\n')
      .split(/\n{2,}/)
      .map(p => p.trim())
      .filter(Boolean);

    if (!title) {
      if (looseJoined.length > 0 && looseJoined[0].length <= 90 && !looseJoined[0].endsWith('.')) {
        title = looseJoined.shift();
      } else {
        title = 'Oración de la Mañana';
      }
    }

    if (reflectionParts.length === 0 && looseJoined.length > 0) {
      // Si la última línea/párrafo suelto es un cierre breve tipo "Amén."
      const last = looseJoined[looseJoined.length - 1];
      if (!closing && looseJoined.length > 1 && /\bamen\.?$/i.test(normalizeText(last)) && last.length <= 160) {
        closing = looseJoined.pop();
      }
      reflectionParts.push(...looseJoined);
    }

    return {
      title: title || 'Oración de la Mañana',
      signOfCross: signOfCross || DEFAULT_SIGN_OF_CROSS,
      gospelEcho: gospelEcho || '',
      reflection: reflectionParts.join('\n\n').trim(),
      petitions,
      closing: closing || 'Amén.'
    };
  }

  const PastoralChatExtract = {
    extractLiturgicalScriptFromMarkdown,
    extractMorningPrayerFromMarkdown,
    classifyScriptHeading,
    stripInlineMarkdown
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PastoralChatExtract;
  }
  if (global) {
    global.PastoralChatExtract = PastoralChatExtract;
  }
})(typeof window !== 'undefined' ? window : globalThis);
