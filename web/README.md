# WebApp PWA y Landing Page 3D — Organizador de Pastoral 2.0 ✝️

Carpeta pública de despliegue web (`outputDirectory: "web"` en `vercel.json`) que aloja:
1. **Landing Page 3D (`web/index.html`, `web/style.css`, `web/main.js`):** página informativa interactiva con Three.js (WebGL), modo claro/oscuro WCAG 2.1 AA, menú móvil responsive y CSP estricta sin JS inline.
2. **WebApp PWA (`web/app/`):** aplicación pastoral completa e instalable en iPhone, iPad, Android y escritorio con soporte offline (Service Worker `sw.js` + IndexedDB `pastoral-idb-store.js`) y sincronización en la nube Firebase.

**Autor:** Manuel Guia  
**Versión:** 2.8.0  
**Licencia:** MIT  

---

## 🏗️ Relación con la Arquitectura v2.8.0

Los módulos compartidos de la WebApp PWA no se editan de forma aislada; provienen de la fuente canónica en `shared/` (y raíz `song-data.js`, `liturgical-templates.js`) y se sincronizan con `scripts/sync-shared.js`:

- **Código compartido sincronizado (`npm run sync:shared`):** `app-core.js`, `styles-base.css`, `liturgical.js`, `markdown.js`, `pastoral-firebase.js`, `pastoral-undo.js`, `pastoral-projector.js`, `pastoral-batch-import.js`, `pastoral-exports.js`, `pastoral-docx.js`, `pastoral-chat-extract.js`, `pastoral-logger.js`, `song-data.js` y `liturgical-templates.js`.
- **Archivos propios de la PWA (`web/app/`):** `index.html`, `app.js` (bootstrap fino de plataforma `'pwa'`), `styles.css` (reglas móviles/iOS/PWA), `pastoral-pwa-adapter.js`, `pastoral-idb-store.js`, `sw.js` y `manifest.webmanifest`.
- **Endpoint Serverless (`api/liturgy.js`):** expuesto en `/api/liturgy?type=readings|saint&date=YYYY-MM-DD` para obtener lecturas y santoral del día sin bloqueos CORS y con lista blanca estricta de hosts.

---

## 🚀 Despliegue en Vercel

1. Conecta el repositorio en [vercel.com](https://vercel.com/) dejando la raíz del proyecto como **Root Directory** (el archivo `vercel.json` en la raíz configura `"outputDirectory": "web"`, `"cleanUrls": true`, cabeceras CSP/HSTS/`X-Frame-Options: DENY` y habilita automáticamente la función serverless `api/liturgy.js`).
2. Si despliegas únicamente la carpeta `web/` vía Vercel CLI, puedes usar `web/vercel.json`:
   ```bash
   npm i -g vercel
   vercel
   ```

---

## 🧪 Previsualización Local y Verificación

Desde la raíz del repositorio:

```bash
# Previsualizar localmente web/ y web/app/ en http://127.0.0.1:4173/
node tests/e2e/static-server.js

# Sincronizar módulos compartidos y comprobar paridad
npm run sync:shared
npm run check:shared

# Ejecutar toda la cadena de validación (tests unitarios/CSP, ESLint, Stylelint y E2E Playwright + axe)
npm run ci
```

---

## 🌟 Características de la Landing y PWA

- ✝️ **Experiencia 3D con Three.js (`web/main.js`):** Cruz Dominicana, Estrella Veritas y Códice Litúrgico con limpieza ordenada de geometrías/materiales/`WebGLRenderer` en `pagehide`/`beforeunload`, manejo de `webglcontextlost` y `pointer-events: none` en el lienzo de fondo para no bloquear la selección de texto.
- 🎨 **Temas y Contraste AA:** 7 paletas litúrgicas y alternador Modo Claro / Oscuro con contraste accesible en botones, distintivos y logotipo SVG.
- 📱 **PWA Instalable en iOS/Android:** acceso desde `./app/` con caché offline en `sw.js`, persistencia local en IndexedDB con respaldo automático a `localStorage` y sincronización modular en Firestore.
