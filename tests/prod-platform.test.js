/**
 * tests/prod-platform.test.js
 * Pruebas unitarias de plataforma: proxy /api/liturgy, fallback cliente, CSP estricta y Firebase config.
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

function createMockRes() {
  const headers = {};
  let statusCode = 200;
  let body = null;
  let rawText = '';
  const res = {
    setHeader(k, v) {
      headers[String(k).toLowerCase()] = v;
    },
    getHeader(k) {
      return headers[String(k).toLowerCase()];
    },
    status(code) {
      statusCode = code;
      return res;
    },
    json(obj) {
      body = obj;
      rawText = JSON.stringify(obj);
      return res;
    },
    end(txt) {
      rawText = txt || '';
      try { body = JSON.parse(rawText); } catch (_) {}
    },
    get _status() { return statusCode; },
    get _headers() { return headers; },
    get _body() { return body; },
    get _raw() { return rawText; }
  };
  return res;
}

function extractDirective(csp, name) {
  const parts = csp.split(';').map((s) => s.trim()).filter(Boolean);
  return parts.find((p) => p.toLowerCase().startsWith(name.toLowerCase() + ' ')) || '';
}

async function runTests() {
  const liturgyHandler = require(path.join(ROOT, 'api/liturgy.js'));
  const origFetch = global.fetch;

  try {
    // 1. Validación de parámetros en /api/liturgy
    {
      const resPost = createMockRes();
      await liturgyHandler({ method: 'POST', query: { type: 'readings', date: '2026-10-15' } }, resPost);
      assert.strictEqual(resPost._status, 405, 'POST debe responder 405');

      const resBadType = createMockRes();
      await liturgyHandler({ method: 'GET', query: { type: 'other', date: '2026-10-15' } }, resBadType);
      assert.strictEqual(resBadType._status, 400, 'type inválido debe responder 400');

      for (const badDate of ['', 'invalid', '2026-2-5', '2026-13-01', '2026-02-30', '2025-02-29']) {
        const resBadDate = createMockRes();
        await liturgyHandler({ method: 'GET', query: { type: 'readings', date: badDate } }, resBadDate);
        assert.strictEqual(resBadDate._status, 400, `Fecha inválida "${badDate}" debe responder 400`);
      }
    }

    // 2. Bloqueo de hosts fuera de la lista blanca (sin proxy abierto)
    {
      assert.strictEqual(liturgyHandler.isAllowedUrl('https://feed.evangelizo.org/v2/reader.php'), true);
      assert.strictEqual(liturgyHandler.isAllowedUrl('https://es.wikipedia.org/api/rest_v1/page/summary/San_Lucas'), true);
      assert.strictEqual(liturgyHandler.isAllowedUrl('https://upload.wikimedia.org/wikipedia/commons/a.jpg'), true);
      assert.strictEqual(liturgyHandler.isAllowedUrl('http://feed.evangelizo.org/v2/reader.php'), false, 'HTTP sin TLS debe bloquearse');
      assert.strictEqual(liturgyHandler.isAllowedUrl('https://evil.example/steal'), false, 'Host externo debe bloquearse');
      assert.strictEqual(liturgyHandler.isAllowedUrl('https://169.254.169.254/latest/meta-data'), false, 'IP interna debe bloquearse');

      let fetchCalled = false;
      global.fetch = async () => {
        fetchCalled = true;
        throw new Error('No debía invocar fetch');
      };

      const resProxyAttempt = createMockRes();
      await liturgyHandler({
        method: 'GET',
        query: { type: 'readings', date: '2026-10-15', url: 'https://evil.example/secret' }
      }, resProxyAttempt);
      assert.strictEqual(resProxyAttempt._status, 403, 'Intento de proxy abierto a host externo debe responder 403');
      assert.strictEqual(fetchCalled, false, 'No debe ejecutar fetch para host bloqueado');

      // También bloquear si Evangelizo devuelve enlace a un host fuera de lista blanca
      const calledUrls = [];
      global.fetch = async (url) => {
        calledUrls.push(url);
        return {
          ok: true,
          status: 200,
          text: async () => '<a href="https://evil.example/display_saint.php?id=1">Santo Malicioso</a>'
        };
      };
      const resEvilLink = createMockRes();
      await liturgyHandler({ method: 'GET', query: { type: 'saint', date: '2026-10-20' } }, resEvilLink);
      assert.strictEqual(resEvilLink._status, 403, 'Enlace HTML hacia host fuera de lista debe bloquearse con 403');
      assert(!calledUrls.some((u) => u.includes('evil.example')), 'Nunca debe hacer fetch a evil.example');

      // Y bloquear redirección HTTP hacia host fuera de lista blanca
      const redirectUrls = [];
      global.fetch = async (url) => {
        redirectUrls.push(url);
        return {
          ok: false,
          status: 302,
          headers: { get: (h) => (h.toLowerCase() === 'location' ? 'https://evil.example/redirected' : null) }
        };
      };
      const resEvilRedir = createMockRes();
      await liturgyHandler({ method: 'GET', query: { type: 'saint', date: '2026-10-20' } }, resEvilRedir);
      assert.strictEqual(resEvilRedir._status, 403, 'Redirección hacia host fuera de lista debe bloquearse con 403');
      assert(!redirectUrls.some((u) => u.includes('evil.example')), 'No debe seguir redirect a evil.example');
    }

    // 3. Respuesta exitosa de readings y saint con Cache-Control y AbortController
    {
      const seenSignals = [];
      global.fetch = async (url, opts) => {
        seenSignals.push(Boolean(opts && opts.signal));
        if (url.includes('type=liturgic_t')) {
          return { ok: true, status: 200, text: async () => 'Jueves de la XXVIII semana del Tiempo Ordinario' };
        }
        if (url.includes('type=reading_lt&content=GSP')) {
          return { ok: true, status: 200, text: async () => 'San Lucas 11, 47-54' };
        }
        if (url.includes('type=reading&content=GSP')) {
          return {
            ok: true,
            status: 200,
            text: async () => '<p>&laquo;&iexcl;Ay de ustedes!&raquo; dijo el Se&ntilde;or.</p><p>Extraído de la Biblia</p>'
          };
        }
        if (url.includes('type=saint')) {
          return {
            ok: true,
            status: 200,
            text: async () => '<a href="display_saint.php?id=42">Santa Laura</a>'
          };
        }
        if (url.includes('display_saint.php')) {
          return {
            ok: true,
            status: 200,
            text: async () => '<p>Memoria de santa Laura Montoya, virgen colombiana.</p><p>Fundadora misionera dedicada a los pueblos originarios de América Latina.</p>'
          };
        }
        if (url.includes('es.wikipedia.org')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ thumbnail: { source: 'https://upload.wikimedia.org/wikipedia/commons/laura.jpg' } })
          };
        }
        return { ok: true, status: 200, text: async () => 'Lectura del día' };
      };

      const resReadings = createMockRes();
      await liturgyHandler({ method: 'GET', query: { type: 'readings', date: '2026-10-15' } }, resReadings);
      assert.strictEqual(resReadings._status, 200);
      assert.strictEqual(resReadings._headers['cache-control'], 's-maxage=21600, stale-while-revalidate=86400');
      assert(seenSignals.every(Boolean), 'Todas las llamadas upstream deben pasar AbortSignal');
      assert(resReadings._body.readings.gospel.text.includes('«¡Ay de ustedes!» dijo el Señor.'));
      assert(!resReadings._body.readings.gospel.text.includes('Extraído de la Biblia'));

      const resSaint = createMockRes();
      await liturgyHandler({ method: 'GET', query: { type: 'saint', date: '2026-10-21' } }, resSaint);
      assert.strictEqual(resSaint._status, 200);
      assert.strictEqual(resSaint._headers['cache-control'], 's-maxage=21600, stale-while-revalidate=86400');
      assert.strictEqual(resSaint._body.saint.name, 'Santa Laura');
      assert.strictEqual(resSaint._body.saint.imageUrl, 'https://upload.wikimedia.org/wikipedia/commons/laura.jpg');
    }

    // 4. Cliente PWA Adapter: usa /api/liturgy en HTTPS y hace fallback a fetch directo si falla
    {
      const loadAdapter = (protocol, mockFetch) => {
        const memStore = new Map();
        const sandbox = {
          console,
          Math, Date, Array, Object, String, Number, Boolean, JSON, Map, Set, Promise, RegExp, Error, URL, Blob,
          AbortController,
          encodeURIComponent,
          setTimeout, clearTimeout,
          fetch: mockFetch,
          location: { protocol },
          localStorage: {
            getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
            setItem: (k, v) => memStore.set(k, String(v)),
            removeItem: (k) => memStore.delete(k)
          },
          navigator: { onLine: true, userAgent: 'NodeTest' },
          PastoralSongData: require(path.join(ROOT, 'song-data.js')),
          PastoralTemplates: require(path.join(ROOT, 'liturgical-templates.js'))
        };
        sandbox.window = sandbox;
        sandbox.globalThis = sandbox;
        sandbox.document = {
          createElement: () => ({
            click() {},
            remove() {},
            set innerHTML(v) { this.textContent = String(v).replace(/<[^>]+>/g, ''); }
          }),
          body: { appendChild() {}, removeChild() {} },
          addEventListener() {}
        };
        vm.createContext(sandbox);
        vm.runInContext(fs.readFileSync(path.join(ROOT, 'web/app/pastoral-pwa-adapter.js'), 'utf8'), sandbox);
        return sandbox.pastoral;
      };

      // 4a. HTTPS con proxy exitoso: no debe llamar a feed.evangelizo.org directo
      const proxyUrls = [];
      const pwaProxyOk = loadAdapter('https:', async (url) => {
        proxyUrls.push(url);
        if (url.startsWith('/api/liturgy?type=readings')) {
          return {
            ok: true,
            json: async () => ({
              success: true,
              readings: {
                dateKey: '2026-10-20',
                liturgicTitle: 'Proxy Liturgia',
                gospel: { title: 'San Marcos', text: 'Evangelio obtenido vía proxy serverless de Vercel para pruebas.', shortText: 'Evangelio obtenido vía proxy.' },
                firstReading: { title: 'Primera', text: 'Texto' },
                psalm: { title: 'Salmo', text: 'Texto' }
              }
            })
          };
        }
        if (url.startsWith('/api/liturgy?type=saint')) {
          return {
            ok: true,
            json: async () => ({
              success: true,
              saint: {
                name: 'Santo Proxy',
                title: 'Mártir',
                martirology: 'Memoria vía proxy',
                history: 'Historia completa vía proxy.',
                imageUrl: 'https://upload.wikimedia.org/wikipedia/commons/proxy.jpg'
              }
            })
          };
        }
        throw new Error('No debería hacer fetch directo si el proxy respondió bien: ' + url);
      });

      const rProxy = await pwaProxyOk.readings.getDailyReadings({ date: '2026-10-20T12:00:00Z', force: true });
      assert.strictEqual(rProxy.readings.liturgicTitle, 'Proxy Liturgia');
      assert(proxyUrls.some((u) => u.startsWith('/api/liturgy?type=readings')));
      assert(!proxyUrls.some((u) => u.includes('feed.evangelizo.org')));

      const sProxy = await pwaProxyOk.saints.getSaintOfTheDay({ date: '2026-10-20T12:00:00Z', force: true });
      assert.strictEqual(sProxy.saint.name, 'Santo Proxy');
      assert(proxyUrls.some((u) => u.startsWith('/api/liturgy?type=saint')));

      // 4b. HTTPS con fallo de proxy: debe hacer fallback a fetch directo
      const fallbackUrls = [];
      const pwaFallback = loadAdapter('https:', async (url) => {
        fallbackUrls.push(url);
        if (url.startsWith('/api/liturgy')) {
          return { ok: false, status: 502 };
        }
        if (url.startsWith('https://feed.evangelizo.org')) {
          return { ok: true, text: async () => 'Texto directo desde Evangelizo para fallback seguro.' };
        }
        if (url.startsWith('https://es.wikipedia.org')) {
          return { ok: true, json: async () => ({ thumbnail: { source: 'https://upload.wikimedia.org/fallback.jpg' } }) };
        }
        return { ok: false, status: 404 };
      });

      const rFb = await pwaFallback.readings.getDailyReadings({ date: '2026-10-20T12:00:00Z', force: true });
      assert(fallbackUrls.some((u) => u.startsWith('/api/liturgy?type=readings')));
      assert(fallbackUrls.some((u) => u.startsWith('https://feed.evangelizo.org')));
      assert(rFb.readings.gospel.text.includes('Texto directo desde Evangelizo'));

      const sFb = await pwaFallback.saints.getSaintOfTheDay({ date: '2026-10-20T12:00:00Z', force: true });
      assert(fallbackUrls.some((u) => u.startsWith('https://es.wikipedia.org')));
      assert.strictEqual(sFb.saint.imageUrl, 'https://upload.wikimedia.org/fallback.jpg');
    }

    // 5. CSP estricta y headers de seguridad en Vercel y HTML
    {
      const requiredConnectHosts = [
        'generativelanguage.googleapis.com',
        'openrouter.ai',
        'feed.evangelizo.org',
        'es.wikipedia.org',
        'upload.wikimedia.org',
        '*.googleapis.com',
        'firestore.googleapis.com',
        'identitytoolkit.googleapis.com',
        'securetoken.googleapis.com',
        '*.firebaseio.com',
        'wss://*.firebaseio.com',
        '*.firebaseapp.com',
        'www.gstatic.com'
      ];

      for (const vRel of ['vercel.json', 'web/vercel.json']) {
        const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, vRel), 'utf8'));
        const headers = Object.fromEntries((cfg.headers?.[0]?.headers || []).map((h) => [h.key, h.value]));
        assert(headers['Strict-Transport-Security'], `${vRel} debe incluir Strict-Transport-Security`);
        assert(headers['Permissions-Policy'], `${vRel} debe incluir Permissions-Policy`);
        assert.strictEqual(headers['Cross-Origin-Opener-Policy'], 'same-origin-allow-popups', `${vRel} requiere COOP same-origin-allow-popups`);

        const csp = headers['Content-Security-Policy'] || '';
        const scriptSrc = extractDirective(csp, 'script-src');
        const connectSrc = extractDirective(csp, 'connect-src');
        assert(!/'unsafe-inline'/i.test(scriptSrc), `${vRel} script-src no debe incluir 'unsafe-inline'`);
        assert(!/\shttps:(\s|;|$)/i.test(connectSrc), `${vRel} connect-src no debe tener https: genérico`);
        assert(!/\swss:(\s|;|$)/i.test(connectSrc), `${vRel} connect-src no debe tener wss: genérico`);
        for (const host of requiredConnectHosts) {
          assert(connectSrc.includes(host), `${vRel} connect-src debe incluir ${host}`);
        }
      }

      const rootVercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
      assert.strictEqual(rootVercel.outputDirectory, 'web');

      const appHtml = fs.readFileSync(path.join(ROOT, 'web/app/index.html'), 'utf8');
      const appCspMatch = appHtml.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i);
      assert(appCspMatch, 'web/app/index.html debe tener meta CSP');
      const appConnect = extractDirective(appCspMatch[1], 'connect-src');
      const appScript = extractDirective(appCspMatch[1], 'script-src');
      assert(!/'unsafe-inline'/i.test(appScript), 'web/app/index.html script-src sin unsafe-inline');
      assert(!/\shttps:(\s|;|$)/i.test(appConnect) && !/\swss:(\s|;|$)/i.test(appConnect), 'web/app/index.html connect-src sin https:/wss: genérico');
      for (const host of requiredConnectHosts) {
        assert(appConnect.includes(host), `web/app/index.html connect-src debe incluir ${host}`);
      }

      const webHtml = fs.readFileSync(path.join(ROOT, 'web/index.html'), 'utf8');
      const webCspMatch = webHtml.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i);
      assert(webCspMatch, 'web/index.html debe tener meta CSP');
      const webConnect = extractDirective(webCspMatch[1], 'connect-src');
      const webScript = extractDirective(webCspMatch[1], 'script-src');
      assert(!/'unsafe-inline'/i.test(webScript), 'web/index.html script-src sin unsafe-inline');
      assert(!/\shttps:(\s|;|$)/i.test(webConnect) && !/\swss:(\s|;|$)/i.test(webConnect), 'web/index.html connect-src sin https:/wss: genérico');
    }

    // 6. firebase.json y firestore.indexes.json válidos (sin hosting)
    {
      const fbJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'firebase.json'), 'utf8'));
      assert(!('hosting' in fbJson), 'firebase.json no debe incluir hosting');
      assert(fbJson.firestore && fbJson.firestore.rules === 'firestore.rules');
      assert(fbJson.firestore.indexes === 'firestore.indexes.json');
      assert(fs.existsSync(path.join(ROOT, fbJson.firestore.rules)), 'firestore.rules debe existir');

      const idxJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'firestore.indexes.json'), 'utf8'));
      assert(Array.isArray(idxJson.indexes), 'firestore.indexes.json debe tener arreglo indexes');
      assert(Array.isArray(idxJson.fieldOverrides), 'firestore.indexes.json debe tener arreglo fieldOverrides');
    }

    console.log('prod-platform.test.js: todas las aserciones pasaron.');
  } finally {
    global.fetch = origFetch;
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
