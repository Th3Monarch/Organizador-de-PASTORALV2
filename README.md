# Organizador Pastoral ✝️

> Suite multiplataforma (Electron Desktop + WebApp PWA instalable) para la pastoral de colegios católicos bajo espiritualidad dominicana, con calendario litúrgico perpetuo, cantoral con acordes, guiones de misa, sincronización en la nube Firebase y asistente de IA dual (**Google Gemini Oficial** y **OpenRouter**).

**Desarrollado por:** Manuel Guia  
**Versión:** 2.8.0  
**Licencia:** MIT  

---

## 📥 Acceso y Descargas Oficiales (v2.8.0)

- 🌐 **WebApp PWA (iPhone, iPad, Android y Navegador):** Disponible en `web/app/` (desplegable en Vercel con el botón **Web & iOS** desde la landing `web/`).
- 💿 **Instalador Windows (x64):** [Releases oficiales en GitHub](https://github.com/Th3Monarch/Organizador-de-PASTORALV2/releases/latest)
- 🏷️ **Landing Page 3D (`web/`):** Experiencia interactiva en HTML5/CSS3/Three.js lista para Vercel.

---

## 🏗️ Arquitectura v2.8.0

En la versión `2.8.0`, el código compartido entre **Desktop (Electron)** y **WebApp PWA (`web/app/`)** se unificó en una única fuente canónica:

- **`shared/`**: fuente canónica compartida (`shared/app-core.js`, `shared/styles-base.css` y módulos compartidos sincronizados hacia `renderer/` y `web/app/`).
- **`scripts/sync-shared.js`**: script de sincronización (`npm run sync:shared` y `npm run check:shared`) que garantiza paridad byte-a-byte entre `shared/`, `renderer/` y `web/app/`.
- **`api/liturgy.js`**: función Serverless de Vercel con lista blanca SSRF para lecturas litúrgicas y santoral.

```text
Organizador de Pastoral 2.0V/
├── main.js                      # Proceso principal Electron (IPC, safeStorage, OAuth loopback, backups atómicos)
├── preload.js                   # Puente contextBridge seguro (window.pastoral)
├── cloud-manager.js             # Motor IA dual (Gemini 2.5 Flash / OpenRouter, 32 tools, streaming SSE)
├── saint-manager.js             # Consulta de santoral con timeouts y control de tamaño de imágenes
├── reading-manager.js           # Lecturas y Evangelio del día
├── song-data.js                 # Catálogo base de 25 cantos y transposición armónica
├── liturgical-templates.js      # Plantillas litúrgicas base
├── import-cronograma.js         # Utilidad CLI para carga directa/atómica de cronogramas en pastoral-data.json
├── firestore.rules              # Reglas de seguridad Firestore v2 (sin apiKey en nube, roles por workspace)
├── api/
│   └── liturgy.js               # Función Serverless de Vercel (allowlist SSRF para Evangelizo y Wikipedia)
├── shared/                      # Fuente canónica compartida Desktop <-> PWA
│   ├── app-core.js              # Lógica UI/negocio unificada de la aplicación
│   ├── styles-base.css          # Estilos base compartidos entre Desktop y PWA
│   ├── liturgical.js            # Cálculo perpetuo de Pascua (Meeus/Butcher) y tiempos litúrgicos
│   ├── markdown.js              # Renderizador Markdown con sanitización XSS
│   ├── pastoral-firebase.js     # Sincronización modular Firestore + workspaces colaborativos
│   ├── pastoral-undo.js         # Pila de deshacer (Ctrl+Z) multimódulo
│   ├── pastoral-projector.js    # Modo proyector y Libro del Celebrante
│   ├── pastoral-batch-import.js # Lector OCR de PDFs + vista previa e importación en lotes
│   ├── pastoral-exports.js      # Exportación iCal (.ics RFC 5545), PDF y CSV
│   ├── pastoral-docx.js         # Exportación a documentos Word (.docx)
│   ├── pastoral-chat-extract.js # Extracción estructurada desde conversaciones IA
│   └── pastoral-logger.js       # Registro diagnóstico local con redacción de secretos
├── scripts/
│   └── sync-shared.js           # Sincroniza shared/ + raíz hacia renderer/ y web/app/ (--check en CI)
├── renderer/                    # Cliente Desktop Electron (bootstrap fino app.js + overrides styles.css)
├── web/
│   ├── index.html               # Landing Page 3D (CSP estricta sin JS inline)
│   ├── style.css                # Estilos Landing (modo claro/oscuro AA, responsive, canvas pointer-events: none)
│   ├── main.js                  # Escena Three.js con dispose/cleanup en pagehide y manejo webglcontextlost
│   ├── README.md                # Guía específica de Landing, PWA y despliegue en Vercel
│   ├── vercel.json              # Cabeceras de seguridad HTTP y CSP
│   └── app/                     # WebApp PWA (IndexedDB pastoral-idb-store.js, sw.js, manifest, adapter)
└── tests/
    ├── run-all.js               # Suite principal Node assert (sintaxis, paridad, CSP, Firestore, IA, PDF/ICS)
    ├── prod-*.test.js           # Pruebas modulares de producción (a11y, ci, ai, electron, landing, sync, unify, etc.)
    └── e2e/                     # Pruebas E2E Playwright + axe-core WCAG 2.1 AA (desktop e iPhone)
```

---

## 🌟 Funcionalidades Principales

### 1. Asistente Pastoral IA Dual (32 Herramientas Autónomas)
- **Proveedores:** **Google Gemini Oficial** (`gemini-2.5-flash` por defecto, streaming SSE y soporte `thoughtSignature`) y **OpenRouter Cloud** (modelos gratuitos y avanzados con streaming suavizado 60fps).
- **32 Herramientas (Function Calling):** creación/edición/eliminación autónoma de notas, eventos, tareas, cantos (incl. cejilla, audio y partitura), guiones litúrgicos, grupos, personas (sacramentos, autorización de retiro y datos médicos), sesiones de asistencia, finanzas/colectas, preferencias seguras, búsquedas transversales (`search_records`), vista previa de cronogramas (`preview_batch_events`) y carga por lotes (`batch_create_events`) en cadena hasta 10 pasos.
- **Multimodal:** lectura de documentos PDF mediante PDF.js (incluyendo respaldo OCR a imágenes) y análisis de fotografías o actas manuscritas.

### 2. Espiritualidad, Liturgia y Cantoral
- **Calendario Litúrgico Perpetuo:** algoritmo nativo de *Meeus/Butcher* sin conexión a Internet, tiempos y colores litúrgicos, celebraciones propias y alertas previas de preparación.
- **Evangelio y Santoral del Día:** sincronización directa en Desktop y mediante la función serverless `api/liturgy.js` en la WebApp PWA.
- **Cantoral Digital & Modo Proyector:** 25 cantos iniciales con acordes, transposición de semitonos (`+/-`), notación latina/anglosajona y proyección en pantalla completa (`pastoral-projector.js`).
- **Guiones Litúrgicos & Libro del Celebrante:** plantillas de misas y celebraciones exportables a PDF y DOCX.

### 3. Notas, Tareas, Comunidad y Exportaciones
- **Notas Markdown:** editor y vista previa con protección XSS, plantillas pastorales y pila de deshacer (`Ctrl+Z`).
- **Calendario y Tareas:** vistas mensual/semanal/agenda, prioridades, checklist y exportación **iCalendar (.ics)** conforme a RFC 5545.
- **Sincronización y Workspaces:** Firebase Auth (OAuth Loopback con PKCE en Desktop / popup en Web) y Firestore modular con roles (`coordinador`, `catequista`, `coro`, `lectura`) y soporte offline mediante IndexedDB (`pastoral-idb-store.js`).

---

## 🔒 Seguridad

- **Electron:** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, bloqueo de navegación externa (`will-navigate` / `setWindowOpenHandler`) y `preload.js` vía `contextBridge`.
- **Secretos locales:** las claves API se cifran en disco con `safeStorage` (`enc:`) en Desktop y nunca se sincronizan a Firestore ni se incluyen en exportaciones/respaldos.
- **Web y CSP:** cabeceras estrictas en `vercel.json` / `web/vercel.json` (`X-Frame-Options: DENY`, `object-src 'none'`, sin `<script>` inline ni atributos `on*=`).
- **Proxy litúrgico seguro:** `api/liturgy.js` restringe destinos salientes mediante lista blanca (`feed.evangelizo.org`, `es.wikipedia.org`, `upload.wikimedia.org`) y timeouts con `AbortController`.

---

## 🛠️ Instalación, Sincronización y Pruebas

### Requisitos previos
- **Node.js** 18 o superior (probado en Node.js 20 y 24).
- **npm** incluido con Node.js.

### Comandos principales
```bash
# Instalar dependencias de desarrollo
npm ci

# Ejecutar la aplicación de escritorio (Electron)
npm start

# Sincronizar archivos compartidos (shared/ -> renderer/ y web/app/)
npm run sync:shared

# Verificar que no exista deriva entre shared/, renderer/ y web/app/
npm run check:shared

# Pruebas unitarias, paridad, CSP y módulos prod-*.test.js
npm test

# Linter JS (ESLint) y CSS (Stylelint)
npm run lint
npm run lint:css

# Pruebas E2E y accesibilidad WCAG 2.1 AA (Playwright + axe-core)
npm run test:e2e

# Cadena completa de CI local
npm run ci
```

### Generación de instaladores (Windows) y utilidades CLI
```bash
# Construir instalador NSIS y versión Portable x64 en dist/
npm run dist

# Importar cronograma base en pastoral-data.json (con respaldo previo y escritura atómica)
node import-cronograma.js --dry-run
node import-cronograma.js
```

---

*“Contemplari et contemplata aliis tradere”*  
**Organizador Pastoral** — Diseñado con dedicación para la educación y misión católica.
