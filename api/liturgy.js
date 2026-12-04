/**
 * api/liturgy.js
 * Función Serverless de Vercel (CommonJS) para consultar lecturas litúrgicas y santoral del día
 * sin depender de CORS del navegador ni exponer un proxy abierto.
 */

'use strict';

const ALLOWED_HOSTS = Object.freeze([
  'feed.evangelizo.org',
  'es.wikipedia.org',
  'upload.wikimedia.org'
]);
const ALLOWED_HOST_SET = new Set(ALLOWED_HOSTS);
const UPSTREAM_TIMEOUT_MS = 8000;
const CACHE_CONTROL_HEADER = 's-maxage=21600, stale-while-revalidate=86400';

const HTML_ENTITIES_MAP = {
  iquest: '¿', iexcl: '¡',
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú',
  Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú',
  ntilde: 'ñ', Ntilde: 'Ñ',
  uuml: 'ü', Uuml: 'Ü',
  laquo: '«', raquo: '»',
  ldquo: '“', rdquo: '”',
  lsquo: '‘', rsquo: '’',
  ndash: '–', mdash: '—',
  hellip: '…', bull: '•', middot: '·',
  quot: '"', apos: "'",
  lt: '<', gt: '>',
  nbsp: ' ',
  ordm: 'º', orda: 'ª',
  amp: '&'
};

function decodeHtmlEntities(str) {
  if (!str) return '';
  let s = String(str);
  s = s.replace(/&#([0-9]{1,7});/g, (_, code) => {
    try { return String.fromCharCode(parseInt(code, 10)); } catch (_) { return ''; }
  });
  s = s.replace(/&#x([0-9a-fA-F]{1,6});/g, (_, hex) => {
    try { return String.fromCharCode(parseInt(hex, 16)); } catch (_) { return ''; }
  });
  s = s.replace(/&([a-zA-Z]+);/g, (match, entity) => (
    HTML_ENTITIES_MAP[entity] !== undefined ? HTML_ENTITIES_MAP[entity] : match
  ));
  return s
    .replace(/&iquest;?/gi, '¿')
    .replace(/&iexcl;?/gi, '¡')
    .replace(/&nbsp;?/gi, ' ')
    .replace(/&laquo;?/gi, '«')
    .replace(/&raquo;?/gi, '»')
    .replace(/&amp;/gi, '&');
}

function cleanEvangelizoText(html) {
  if (!html) return '';
  const plain = decodeHtmlEntities(
    String(html)
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|tr|h[1-6])>/gi, '\n\n')
      .replace(/<\/td>/gi, ' ')
      .replace(/<[^>]+>/g, '')
  );

  return plain
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => {
      const l = line.toLowerCase();
      if (!l) return false;
      if (l.includes('evangeliodeldia.org') || l.includes('evangelizo.org')) return false;
      if (l.includes('para recibir cada mañana') || l.includes('para recibir el evangelio')) return false;
      if (l.includes('extraído de la biblia') || l.includes('libro del pueblo de dios')) return false;
      if (l.includes('registrarse:') || l.includes('por correo electrónico, registrarse') || /^registrarse\b/.test(l)) return false;
      if (l.startsWith('fuente:') || l.includes('copyright') || l.includes('todos los derechos reservados')) return false;
      return true;
    })
    .join('\n\n')
    .trim();
}

function isAllowedUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    return ALLOWED_HOST_SET.has(parsed.hostname.toLowerCase());
  } catch (_) {
    return false;
  }
}

function assertAllowedUrl(rawUrl) {
  if (!isAllowedUrl(rawUrl)) {
    const err = new Error('Host bloqueado: fuera de la lista blanca permitida.');
    err.statusCode = 403;
    err.code = 'HOST_NOT_ALLOWED';
    throw err;
  }
}

function parseValidDate(dateInput) {
  if (typeof dateInput !== 'string') return null;
  const trimmed = dateInput.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }

  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() + 1 !== month ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }

  return {
    year,
    month,
    day,
    dateKey: trimmed,
    dateStr: `${match[1]}${match[2]}${match[3]}`,
    utcDate: dt
  };
}

function extractQuery(req) {
  if (req && req.query && typeof req.query === 'object') {
    return req.query;
  }
  const out = {};
  try {
    const u = new URL((req && req.url) || '/', 'https://localhost');
    u.searchParams.forEach((value, key) => {
      out[key] = value;
    });
  } catch (_) {}
  return out;
}

function sendJson(res, statusCode, payload, cacheControl = 'no-store') {
  if (typeof res.setHeader === 'function') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', cacheControl);
  }
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    return res.status(statusCode).json(payload);
  }
  res.statusCode = statusCode;
  res.end(JSON.stringify(payload));
  return undefined;
}

async function safeFetch(rawUrl, options = {}, redirectCount = 0) {
  assertAllowedUrl(rawUrl);
  if (redirectCount > 3) {
    throw new Error('Demasiadas redirecciones externas.');
  }

  const controller = new AbortController();
  const timeoutMs = typeof options.timeoutMs === 'number' ? options.timeoutMs : UPSTREAM_TIMEOUT_MS;
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(rawUrl, {
      method: 'GET',
      headers: {
        'User-Agent': 'OrganizadorPastoral/2.6 (pastoral-pwa; Catholic school pastoral assistant)',
        ...(options.headers || {})
      },
      redirect: 'manual',
      signal: controller.signal
    });

    if (res && [301, 302, 303, 307, 308].includes(res.status)) {
      const location = res.headers && typeof res.headers.get === 'function'
        ? res.headers.get('location')
        : (res.headers && res.headers.location);
      if (!location) return res;
      const nextUrl = new URL(location, rawUrl).toString();
      assertAllowedUrl(nextUrl);
      return safeFetch(nextUrl, options, redirectCount + 1);
    }

    return res;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function fetchEvangelizoParam(dateStr, type, content = '') {
  const q = content
    ? `date=${encodeURIComponent(dateStr)}&lang=SP&type=${encodeURIComponent(type)}&content=${encodeURIComponent(content)}`
    : `date=${encodeURIComponent(dateStr)}&lang=SP&type=${encodeURIComponent(type)}`;
  const url = `https://feed.evangelizo.org/v2/reader.php?${q}`;
  const res = await safeFetch(url);
  if (!res || !res.ok) return '';
  const txt = await res.text();
  if (!txt || txt.includes('Error : wrong param') || txt.includes('<title>Reader Evangelizo</title>')) {
    return '';
  }
  return cleanEvangelizoText(txt);
}

async function handleReadings(parsedDate) {
  const { dateStr, dateKey } = parsedDate;
  const [litT, frT, frC, psT, psC, gspT, gspC] = await Promise.all([
    fetchEvangelizoParam(dateStr, 'liturgic_t').catch((err) => {
      if (err && err.code === 'HOST_NOT_ALLOWED') throw err;
      return '';
    }),
    fetchEvangelizoParam(dateStr, 'reading_lt', 'FR').catch((err) => {
      if (err && err.code === 'HOST_NOT_ALLOWED') throw err;
      return '';
    }),
    fetchEvangelizoParam(dateStr, 'reading', 'FR').catch((err) => {
      if (err && err.code === 'HOST_NOT_ALLOWED') throw err;
      return '';
    }),
    fetchEvangelizoParam(dateStr, 'reading_lt', 'PS').catch((err) => {
      if (err && err.code === 'HOST_NOT_ALLOWED') throw err;
      return '';
    }),
    fetchEvangelizoParam(dateStr, 'reading', 'PS').catch((err) => {
      if (err && err.code === 'HOST_NOT_ALLOWED') throw err;
      return '';
    }),
    fetchEvangelizoParam(dateStr, 'reading_lt', 'GSP').catch((err) => {
      if (err && err.code === 'HOST_NOT_ALLOWED') throw err;
      return '';
    }),
    fetchEvangelizoParam(dateStr, 'reading', 'GSP').catch((err) => {
      if (err && err.code === 'HOST_NOT_ALLOWED') throw err;
      return '';
    })
  ]);

  if (!gspC && !frC && !psC && !litT) {
    return { status: 502, body: { success: false, error: 'No se pudieron obtener las lecturas desde Evangelizo.' } };
  }

  const sentences = (gspC || '')
    .split(/[.\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 25);
  let shortText = sentences[0] || (gspC || '').slice(0, 160);
  if (shortText && !shortText.endsWith('.')) shortText += '.';

  return {
    status: 200,
    body: {
      success: true,
      type: 'readings',
      dateKey,
      readings: {
        dateKey,
        timestamp: Date.now(),
        liturgicTitle: litT || 'Tiempo Ordinario de la Iglesia',
        gospel: {
          title: gspT || 'Santo Evangelio',
          text: gspC || '',
          shortText
        },
        firstReading: {
          title: frT || 'Primera Lectura',
          text: frC || ''
        },
        psalm: {
          title: psT || 'Salmo Responsorial',
          text: psC || ''
        }
      }
    }
  };
}

async function fetchSaintImageFromWikipedia(saintName) {
  if (!saintName || typeof saintName !== 'string') return null;
  const cleanName = saintName.replace(/^(san|santa|santos|santas|beato|beata|santo)\s+/i, '').trim();
  const variants = [saintName.trim(), cleanName, `San ${cleanName}`, `Santa ${cleanName}`]
    .filter((v, idx, arr) => v && arr.indexOf(v) === idx);

  for (const variant of variants) {
    try {
      const url = `https://es.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(variant)}`;
      const res = await safeFetch(url);
      if (res && res.ok) {
        const data = await res.json();
        const img = (data && data.thumbnail && data.thumbnail.source) || (data && data.originalimage && data.originalimage.source) || null;
        if (img && isAllowedUrl(img)) {
          return img;
        }
      }
    } catch (err) {
      if (err && err.code === 'HOST_NOT_ALLOWED') throw err;
    }
  }
  return null;
}

function abbreviateSaintParagraphs(paragraphs) {
  if (!Array.isArray(paragraphs) || paragraphs.length === 0) return '';
  const selected = [];
  let total = 0;
  for (const raw of paragraphs) {
    const p = decodeHtmlEntities(raw).trim();
    const lower = p.toLowerCase();
    if (!p || p.length <= 30) continue;
    if (lower.startsWith('fuente:') || lower.includes('©') || lower.includes('evangelizo.org') || lower.includes('vidas de los santos')) continue;
    selected.push(p);
    total += p.length;
    if (selected.length >= 3 || total >= 900) break;
  }
  return selected.join('\n\n');
}

async function handleSaint(parsedDate, requestedName = '') {
  const { dateStr, dateKey, utcDate } = parsedDate;
  const monthNames = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  const feastDate = `${utcDate.getUTCDate()} de ${monthNames[utcDate.getUTCMonth()]}`;

  let saint = null;

  if (!requestedName) {
    try {
      const listUrl = `https://feed.evangelizo.org/v2/reader.php?date=${encodeURIComponent(dateStr)}&lang=SP&type=saint`;
      const listRes = await safeFetch(listUrl);
      if (listRes && listRes.ok) {
        const listHtml = await listRes.text();
        const match = /<a\s+href="([^"]*display_saint\.php[^"]*)"[^>]*>([\s\S]*?)<\/a>/i.exec(listHtml);
        if (match) {
          const rawHref = match[1].replace(/&amp;/g, '&');
          const detailUrl = new URL(rawHref, 'https://feed.evangelizo.org/v2/').toString();
          const detailRes = await safeFetch(detailUrl);
          if (detailRes && detailRes.ok) {
            const detailHtml = await detailRes.text();
            const cleaned = cleanEvangelizoText(detailHtml);
            const paragraphs = cleaned.split('\n\n').filter((p) => p.length > 5);
            const saintName = decodeHtmlEntities(match[2].replace(/<[^>]+>/g, '').trim()) || paragraphs[0] || '';
            if (saintName && paragraphs.length > 0) {
              const martIdx = paragraphs.findIndex((p) => /^(Memoria|Fiesta|Solemnidad|Conmemoración)\b/.test(p));
              const martirology = martIdx !== -1 ? paragraphs[martIdx] : paragraphs[0];
              const history = abbreviateSaintParagraphs(martIdx !== -1 ? paragraphs.slice(martIdx + 1) : paragraphs.slice(1)) || martirology;
              const imgMatch = /<img[^>]+src=["'](https?:\/\/[^"']+\.(?:jpg|jpeg|png|webp))["']/i.exec(detailHtml);
              const candidateImg = imgMatch ? imgMatch[1] : null;
              saint = {
                name: saintName,
                title: 'Santo del Día',
                feastDate,
                martirology,
                history,
                imageUrl: candidateImg && isAllowedUrl(candidateImg) ? candidateImg : '',
                dateKey,
                timestamp: Date.now(),
                source: 'evangelizo'
              };
            }
          }
        }
      }
    } catch (err) {
      if (err && err.code === 'HOST_NOT_ALLOWED') throw err;
    }
  }

  const nameForImage = requestedName || (saint && saint.name) || '';
  let imageUrl = (saint && saint.imageUrl) || null;
  if (!imageUrl && nameForImage) {
    imageUrl = await fetchSaintImageFromWikipedia(nameForImage);
    if (saint && imageUrl) {
      saint.imageUrl = imageUrl;
    }
  }

  return {
    status: 200,
    body: {
      success: true,
      type: 'saint',
      dateKey,
      saint,
      imageUrl: imageUrl || null
    }
  };
}

async function liturgyHandler(req, res) {
  const method = req && req.method ? String(req.method).toUpperCase() : 'GET';
  if (method !== 'GET') {
    return sendJson(res, 405, { success: false, error: 'Método no permitido. Usa GET.' });
  }

  const query = extractQuery(req);

  // Bloqueo estricto contra intentos de usar el endpoint como proxy abierto
  const forbiddenProxyKeys = ['url', 'target', 'host', 'endpoint', 'proxyUrl'];
  for (const key of forbiddenProxyKeys) {
    if (query[key] !== undefined && String(query[key]).trim() !== '') {
      const candidate = String(query[key]).trim();
      if (!isAllowedUrl(candidate)) {
        return sendJson(res, 403, { success: false, error: 'Host bloqueado: no está en la lista blanca.' });
      }
      return sendJson(res, 400, { success: false, error: 'Proxy genérico no permitido. Usa ?type=readings|saint&date=YYYY-MM-DD.' });
    }
  }

  const type = typeof query.type === 'string' ? query.type.trim().toLowerCase() : '';
  if (type !== 'readings' && type !== 'saint') {
    return sendJson(res, 400, { success: false, error: 'Parámetro type inválido. Usa readings o saint.' });
  }

  const parsedDate = parseValidDate(query.date);
  if (!parsedDate) {
    return sendJson(res, 400, { success: false, error: 'Parámetro date inválido. Usa formato YYYY-MM-DD.' });
  }

  try {
    const result = type === 'readings'
      ? await handleReadings(parsedDate)
      : await handleSaint(parsedDate, typeof query.name === 'string' ? query.name.trim().slice(0, 120) : '');

    const cacheHeader = result.status === 200 ? CACHE_CONTROL_HEADER : 'no-store';
    return sendJson(res, result.status, result.body, cacheHeader);
  } catch (err) {
    if (err && err.code === 'HOST_NOT_ALLOWED') {
      return sendJson(res, 403, { success: false, error: err.message });
    }
    const isTimeout = err && err.name === 'AbortError';
    return sendJson(res, isTimeout ? 504 : 502, {
      success: false,
      error: isTimeout ? 'Tiempo de espera agotado al consultar el servicio litúrgico.' : 'Error consultando el servicio litúrgico.'
    });
  }
}

liturgyHandler.ALLOWED_HOSTS = ALLOWED_HOSTS;
liturgyHandler.isAllowedUrl = isAllowedUrl;
liturgyHandler.assertAllowedUrl = assertAllowedUrl;
liturgyHandler.parseValidDate = parseValidDate;
liturgyHandler.safeFetch = safeFetch;

module.exports = liturgyHandler;
