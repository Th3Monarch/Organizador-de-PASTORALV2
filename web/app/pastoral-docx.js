/**
 * pastoral-docx.js
 * Extractor ligero de archivos .docx en el navegador y Node (sin dependencias externas).
 * Lee el directorio central del ZIP, descomprime word/document.xml con DecompressionStream('deflate-raw')
 * (o una función inflate inyectable) y convierte párrafos, estilos Heading y tablas a texto/Markdown.
 */

(function (global) {
  'use strict';

  const EOCD_SIGNATURE = 0x06054b50;
  const CD_SIGNATURE = 0x02014b50;
  const LFH_SIGNATURE = 0x04034b50;

  function toUint8Array(input) {
    if (input instanceof Uint8Array) return input;
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) {
      return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    }
    throw new Error('Se esperaba un ArrayBuffer o Uint8Array para leer el archivo .docx.');
  }

  function readUint16LE(bytes, offset) {
    return bytes[offset] | (bytes[offset + 1] << 8);
  }

  function readUint32LE(bytes, offset) {
    return (
      (bytes[offset]) |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)
    ) >>> 0;
  }

  function decodeUtf8(bytes) {
    if (typeof TextDecoder !== 'undefined') {
      return new TextDecoder('utf-8').decode(bytes);
    }
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(bytes).toString('utf8');
    }
    let out = '';
    for (let i = 0; i < bytes.length; i++) {
      out += String.fromCharCode(bytes[i]);
    }
    return out;
  }

  /**
   * Lee las entradas del directorio central de un archivo ZIP.
   * @param {ArrayBuffer|Uint8Array} buffer
   * @returns {Array<Object>}
   */
  function readZipCentralDirectory(buffer) {
    const bytes = toUint8Array(buffer);
    if (bytes.length < 22) {
      throw new Error('El archivo .docx está vacío o dañado.');
    }

    const minOffset = Math.max(0, bytes.length - 65557);
    let eocdOffset = -1;
    for (let i = bytes.length - 22; i >= minOffset; i--) {
      if (readUint32LE(bytes, i) === EOCD_SIGNATURE) {
        const commentLen = readUint16LE(bytes, i + 20);
        if (i + 22 + commentLen <= bytes.length) {
          eocdOffset = i;
          break;
        }
      }
    }

    if (eocdOffset === -1) {
      throw new Error('El archivo .docx no es un ZIP válido (no se encontró el directorio central).');
    }

    const totalEntries = readUint16LE(bytes, eocdOffset + 10);
    const cdSize = readUint32LE(bytes, eocdOffset + 12);
    const cdOffset = readUint32LE(bytes, eocdOffset + 16);

    if (cdOffset + cdSize > bytes.length) {
      throw new Error('El directorio central del archivo .docx está corrupto o truncado.');
    }

    const entries = [];
    let pos = cdOffset;
    const cdEnd = cdOffset + cdSize;

    for (let idx = 0; idx < totalEntries && pos + 46 <= cdEnd; idx++) {
      if (readUint32LE(bytes, pos) !== CD_SIGNATURE) {
        throw new Error('Entrada inválida en el directorio central del archivo .docx.');
      }

      const compressionMethod = readUint16LE(bytes, pos + 10);
      const compressedSize = readUint32LE(bytes, pos + 20);
      const uncompressedSize = readUint32LE(bytes, pos + 24);
      const fileNameLen = readUint16LE(bytes, pos + 28);
      const extraLen = readUint16LE(bytes, pos + 30);
      const commentLen = readUint16LE(bytes, pos + 32);
      const localHeaderOffset = readUint32LE(bytes, pos + 42);

      const nameStart = pos + 46;
      const nameEnd = nameStart + fileNameLen;
      if (nameEnd > cdEnd) {
        throw new Error('Nombre de archivo truncado en el directorio central del .docx.');
      }

      const name = decodeUtf8(bytes.subarray(nameStart, nameEnd));
      entries.push({
        name,
        compressionMethod,
        compressedSize,
        uncompressedSize,
        localHeaderOffset
      });

      pos = nameEnd + extraLen + commentLen;
    }

    return entries;
  }

  /**
   * Descomprime bytes deflate-raw usando una función inyectada o DecompressionStream('deflate-raw').
   * @param {Uint8Array} compressedBytes
   * @param {Function} [customInflate]
   * @returns {Promise<Uint8Array>}
   */
  async function inflateRawBytes(compressedBytes, customInflate) {
    if (typeof customInflate === 'function') {
      const result = await customInflate(compressedBytes);
      return toUint8Array(result);
    }

    const DS = global && global.DecompressionStream
      ? global.DecompressionStream
      : (typeof DecompressionStream !== 'undefined' ? DecompressionStream : null);

    if (typeof DS !== 'function') {
      throw new Error('Tu navegador no soporta DecompressionStream("deflate-raw") para leer archivos .docx. Actualiza tu navegador o convierte el documento a PDF.');
    }

    let ds;
    try {
      ds = new DS('deflate-raw');
    } catch (err) {
      throw new Error('Este navegador no soporta el formato deflate-raw en DecompressionStream para leer .docx. Convierte el documento a PDF o TXT.');
    }

    try {
      const writer = ds.writable.getWriter();
      const writePromise = writer.write(compressedBytes).then(() => writer.close());
      const reader = ds.readable.getReader();
      const chunks = [];
      let totalLen = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength) {
          chunks.push(value);
          totalLen += value.byteLength;
        }
      }

      await writePromise;
      const out = new Uint8Array(totalLen);
      let offset = 0;
      for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return out;
    } catch (err) {
      throw new Error(`No se pudo descomprimir el contenido del archivo .docx: ${err?.message || 'error interno'}`);
    }
  }

  /**
   * Extrae los bytes descomprimidos de una entrada del ZIP.
   * @param {ArrayBuffer|Uint8Array} buffer
   * @param {Object} entry
   * @param {Object} [options]
   * @returns {Promise<Uint8Array>}
   */
  async function extractZipEntry(buffer, entry, options = {}) {
    const bytes = toUint8Array(buffer);
    const lfh = entry.localHeaderOffset;
    if (lfh + 30 > bytes.length || readUint32LE(bytes, lfh) !== LFH_SIGNATURE) {
      throw new Error(`Cabecera local inválida para "${entry.name}" en el archivo .docx.`);
    }

    const localNameLen = readUint16LE(bytes, lfh + 26);
    const localExtraLen = readUint16LE(bytes, lfh + 28);
    const dataStart = lfh + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + entry.compressedSize;

    if (dataEnd > bytes.length) {
      throw new Error(`Datos comprimidos truncados para "${entry.name}" en el archivo .docx.`);
    }

    const slice = bytes.subarray(dataStart, dataEnd);
    if (entry.compressionMethod === 0) {
      return slice;
    }
    if (entry.compressionMethod === 8) {
      return inflateRawBytes(slice, options.inflate);
    }
    throw new Error(`Método de compresión ZIP no soportado (${entry.compressionMethod}) en el archivo .docx.`);
  }

  function decodeXmlEntities(text) {
    if (!text) return '';
    return String(text)
      .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
        const code = parseInt(hex, 16);
        return Number.isFinite(code) ? String.fromCodePoint(code) : '';
      })
      .replace(/&#(\d+);/g, (_m, dec) => {
        const code = parseInt(dec, 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : '';
      })
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, '\'')
      .replace(/&amp;/g, '&');
  }

  function getAttr(attrStr, name) {
    if (!attrStr) return '';
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
    const m = attrStr.match(re);
    return m ? decodeXmlEntities(m[1] !== undefined ? m[1] : m[2]) : '';
  }

  /**
   * Lee estilos definidos en word/styles.xml para mapear styleId -> nombre de estilo.
   */
  function parseStylesXml(stylesXml) {
    const map = {};
    if (!stylesXml || typeof stylesXml !== 'string') return map;
    const styleRe = /<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/gi;
    let m;
    while ((m = styleRe.exec(stylesXml)) !== null) {
      const styleId = getAttr(m[1], 'w:styleId');
      const body = m[2] || '';
      const nameMatch = body.match(/<w:name\b([^>]*)\/?\s*>/i);
      const nameVal = nameMatch ? getAttr(nameMatch[1], 'w:val') : '';
      if (styleId && nameVal) {
        map[styleId] = nameVal;
      }
    }
    return map;
  }

  function detectHeadingLevel(styleVal, styleMap = {}) {
    if (!styleVal) return 0;
    const resolved = styleMap[styleVal] || styleVal;
    const candidates = [styleVal, resolved];
    for (const raw of candidates) {
      const norm = String(raw || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim();
      const numMatch = norm.match(/^(?:heading|titulo|encabezado)\s*([1-6])$/);
      if (numMatch) return parseInt(numMatch[1], 10);
      if (norm === 'title') return 1;
      if (norm === 'subtitle') return 2;
    }
    return 0;
  }

  /**
   * Extrae texto y nivel de título de un bloque <w:p>...</w:p>.
   */
  function parseParagraphXml(pXml, styleMap = {}) {
    let headingLevel = 0;
    const pStyleMatch = pXml.match(/<w:pStyle\b([^>]*)\/?\s*>/i);
    if (pStyleMatch) {
      const styleVal = getAttr(pStyleMatch[1], 'w:val');
      headingLevel = detectHeadingLevel(styleVal, styleMap);
    }

    // Limpiar texto borrado (track changes) e instrucciones de campos
    const cleaned = pXml
      .replace(/<w:delText\b[^>]*>[\s\S]*?<\/w:delText>/gi, '')
      .replace(/<w:instrText\b[^>]*>[\s\S]*?<\/w:instrText>/gi, '');

    const tokenRe = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:(tab|br|cr)\b[^>]*\/?>/gi;
    let out = '';
    let tok;
    while ((tok = tokenRe.exec(cleaned)) !== null) {
      if (tok[1] !== undefined) {
        out += decodeXmlEntities(tok[1]);
      } else if (tok[2]) {
        const tag = tok[2].toLowerCase();
        out += tag === 'tab' ? '\t' : '\n';
      }
    }

    const text = out.replace(/[ \t]+\n/g, '\n').trim();
    if (!text) return '';
    if (headingLevel > 0) {
      const prefix = '#'.repeat(Math.min(6, headingLevel));
      return `${prefix} ${text.replace(/\s*\n+\s*/g, ' ')}`;
    }
    return text;
  }

  /**
   * Extrae todos los bloques (<w:p> y <w:tbl>) usando un escáner de profundidad para soportar tablas anidadas.
   */
  function extractTopLevelBlocks(bodyXml) {
    const blocks = [];
    const tagRe = /<\/?w:(p|tbl)\b[^>]*\/?>/gi;
    let tblDepth = 0;
    let pDepth = 0;
    let blockStart = -1;
    let blockType = '';
    let m;

    while ((m = tagRe.exec(bodyXml)) !== null) {
      const fullTag = m[0];
      const tagName = m[1].toLowerCase();
      const isClose = fullTag.startsWith('</');
      const isSelfClosing = fullTag.endsWith('/>');

      if (isSelfClosing) continue;

      if (tagName === 'tbl') {
        if (!isClose) {
          if (tblDepth === 0 && pDepth === 0) {
            blockStart = m.index;
            blockType = 'tbl';
          }
          tblDepth++;
        } else if (tblDepth > 0) {
          tblDepth--;
          if (tblDepth === 0 && blockType === 'tbl') {
            blocks.push({ type: 'tbl', xml: bodyXml.slice(blockStart, m.index + fullTag.length) });
            blockType = '';
            blockStart = -1;
          }
        }
      } else if (tagName === 'p' && tblDepth === 0) {
        if (!isClose) {
          if (pDepth === 0) {
            blockStart = m.index;
            blockType = 'p';
          }
          pDepth++;
        } else if (pDepth > 0) {
          pDepth--;
          if (pDepth === 0 && blockType === 'p') {
            blocks.push({ type: 'p', xml: bodyXml.slice(blockStart, m.index + fullTag.length) });
            blockType = '';
            blockStart = -1;
          }
        }
      }
    }

    return blocks;
  }

  function extractNestedTags(xml, tagName) {
    const results = [];
    const re = new RegExp(`<\\/?w:${tagName}\\b[^>]*\\/?>`, 'gi');
    let depth = 0;
    let start = -1;
    let m;

    while ((m = re.exec(xml)) !== null) {
      const full = m[0];
      if (full.endsWith('/>')) continue;
      if (!full.startsWith('</')) {
        if (depth === 0) start = m.index;
        depth++;
      } else if (depth > 0) {
        depth--;
        if (depth === 0) {
          results.push(xml.slice(start, m.index + full.length));
          start = -1;
        }
      }
    }
    return results;
  }

  function parseTableXml(tblXml, styleMap = {}) {
    const trList = extractNestedTags(tblXml, 'tr');
    if (trList.length === 0) return '';

    const rows = [];
    let maxCols = 0;

    for (const trXml of trList) {
      const tcList = extractNestedTags(trXml, 'tc');
      if (tcList.length === 0) continue;
      const cells = tcList.map(tcXml => {
        const pList = extractNestedTags(tcXml, 'p');
        const cellLines = pList
          .map(p => parseParagraphXml(p, styleMap).replace(/^#{1,6}\s+/, ''))
          .filter(Boolean);
        return cellLines
          .join(' ')
          .replace(/\r?\n+/g, ' ')
          .replace(/\|/g, '\\|')
          .trim();
      });
      if (cells.length > maxCols) maxCols = cells.length;
      rows.push(cells);
    }

    if (rows.length === 0 || maxCols === 0) return '';

    const padRow = (cells) => {
      const padded = cells.slice();
      while (padded.length < maxCols) padded.push('');
      return `| ${padded.join(' | ')} |`;
    };

    const mdLines = [
      padRow(rows[0]),
      `| ${Array(maxCols).fill('---').join(' | ')} |`
    ];
    for (let i = 1; i < rows.length; i++) {
      mdLines.push(padRow(rows[i]));
    }
    return mdLines.join('\n');
  }

  /**
   * Convierte el contenido XML de word/document.xml a texto/Markdown legible.
   * @param {string} documentXml
   * @param {Object} [styleMap]
   * @returns {string}
   */
  function parseDocumentXml(documentXml, styleMap = {}) {
    if (!documentXml || typeof documentXml !== 'string') return '';

    const bodyMatch = documentXml.match(/<w:body\b[^>]*>([\s\S]*?)<\/w:body>/i);
    const bodyXml = bodyMatch ? bodyMatch[1] : documentXml;
    const blocks = extractTopLevelBlocks(bodyXml);

    const outputParts = [];
    for (const block of blocks) {
      if (block.type === 'p') {
        const line = parseParagraphXml(block.xml, styleMap);
        if (line) outputParts.push({ type: 'p', text: line });
      } else if (block.type === 'tbl') {
        const mdTable = parseTableXml(block.xml, styleMap);
        if (mdTable) outputParts.push({ type: 'tbl', text: mdTable });
      }
    }

    let result = '';
    for (let i = 0; i < outputParts.length; i++) {
      const cur = outputParts[i];
      const prev = i > 0 ? outputParts[i - 1] : null;
      if (prev) {
        if (cur.type === 'tbl' || prev.type === 'tbl' || cur.text.startsWith('#')) {
          result += '\n\n';
        } else {
          result += '\n';
        }
      }
      result += cur.text;
    }

    return result.trim();
  }

  /**
   * Extrae el texto completo (párrafos, encabezados y tablas en Markdown) de un archivo .docx.
   * @param {ArrayBuffer|Uint8Array} arrayBuffer
   * @param {Object} [options]
   * @param {Function} [options.inflate] Función inflate(Uint8Array) => Uint8Array|Buffer (útil en Node)
   * @returns {Promise<string>}
   */
  async function extractTextFromDocx(arrayBuffer, options = {}) {
    const entries = readZipCentralDirectory(arrayBuffer);
    const docEntry = entries.find(e => e.name === 'word/document.xml')
      || entries.find(e => e.name.toLowerCase() === 'word/document.xml');

    if (!docEntry) {
      throw new Error('El archivo no contiene word/document.xml y no es un documento .docx válido.');
    }

    let styleMap = {};
    const stylesEntry = entries.find(e => e.name === 'word/styles.xml')
      || entries.find(e => e.name.toLowerCase() === 'word/styles.xml');
    if (stylesEntry) {
      try {
        const stylesBytes = await extractZipEntry(arrayBuffer, stylesEntry, options);
        styleMap = parseStylesXml(decodeUtf8(stylesBytes));
      } catch (_err) {
        styleMap = {};
      }
    }

    const xmlBytes = await extractZipEntry(arrayBuffer, docEntry, options);
    const documentXml = decodeUtf8(xmlBytes);
    return parseDocumentXml(documentXml, styleMap);
  }

  const PastoralDocx = {
    extractTextFromDocx,
    readZipCentralDirectory,
    extractZipEntry,
    parseDocumentXml,
    parseStylesXml,
    inflateRawBytes
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PastoralDocx;
  }
  if (global) {
    global.PastoralDocx = PastoralDocx;
  }
})(typeof window !== 'undefined' ? window : globalThis);
