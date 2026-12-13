/**
 * web/main.js - Experiencia 3D Interactiva con Three.js y Lógica de Simulación
 * Organizador de Pastoral 2.0 - Desarrollado por Manuel Guia
 */
/* global THREE */

let scene = null;
let camera = null;
let renderer = null;
let centralGroup = null;
let particlesMesh = null;
let primaryPointLight = null;
let secondaryPointLight = null;
let ambientLight = null;
let clock = null;
let revealObserver = null;
let currentModelType = 'cross';
let activeColorHex = '#f59e0b';
let isDragging = false;
let prevMousePos = { x: 0, y: 0 };
let rotationVelocity = { x: 0.003, y: 0.006 };
let animationFrameId = null;
let isDisposed = false;
let isContextLost = false;
const registeredListeners = [];
const activeTimers = new Set();

function positiveMod(i, n) {
  return ((i % n) + n) % n;
}

function getRelativeLuminance(hex) {
  const clean = String(hex || '').replace('#', '');
  if (clean.length !== 6) return 0.5;
  const rgb = [0, 2, 4].map((offset) => {
    const channel = parseInt(clean.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

function getContrastTextColor(hex) {
  const lum = getRelativeLuminance(hex);
  const contrastWithDark = (Math.max(lum, 0.008) + 0.05) / (Math.min(lum, 0.008) + 0.05);
  const contrastWithWhite = (1.0 + 0.05) / (lum + 0.05);
  return contrastWithDark >= contrastWithWhite ? '#0f172a' : '#ffffff';
}

function registerListener(target, type, handler, options) {
  if (!target || typeof target.addEventListener !== 'function') return;
  target.addEventListener(type, handler, options);
  registeredListeners.push({ target, type, handler, options });
}

function removeAllRegisteredListeners() {
  while (registeredListeners.length > 0) {
    const entry = registeredListeners.pop();
    if (entry.target && typeof entry.target.removeEventListener === 'function') {
      entry.target.removeEventListener(entry.type, entry.handler, entry.options);
    }
  }
}

function scheduleTrackedTimeout(fn, delay) {
  const timerId = setTimeout(() => {
    activeTimers.delete(timerId);
    fn();
  }, delay);
  activeTimers.add(timerId);
  return timerId;
}

function clearAllTrackedTimers() {
  activeTimers.forEach((timerId) => clearTimeout(timerId));
  activeTimers.clear();
}

function disposeMaterial(mat) {
  if (!mat) return;
  if (Array.isArray(mat)) {
    mat.forEach(disposeMaterial);
    return;
  }
  if (typeof mat.dispose === 'function') {
    mat.dispose();
  }
}

function disposeObject3D(obj) {
  if (!obj) return;
  if (typeof obj.traverse === 'function') {
    obj.traverse((child) => {
      if (child.geometry && typeof child.geometry.dispose === 'function') {
        child.geometry.dispose();
      }
      if (child.material) {
        disposeMaterial(child.material);
      }
    });
    return;
  }
  if (obj.geometry && typeof obj.geometry.dispose === 'function') {
    obj.geometry.dispose();
  }
  if (obj.material) {
    disposeMaterial(obj.material);
  }
}

function initPromptChipsDemo() {
  document.querySelectorAll('.prompt-chip[data-demo-prompt]').forEach((btn) => {
    registerListener(btn, 'click', () => {
      if (typeof window.setDemoPrompt === 'function') {
        window.setDemoPrompt(btn.getAttribute('data-demo-prompt'));
      }
    });
  });
}

function initScriptExportDemo() {
  const btn = document.getElementById('landing-export-script-demo-btn');
  if (!btn) return;
  registerListener(btn, 'click', () => {
    const orig = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = '✓ Guión listo para imprimir o guardar PDF';
    scheduleTrackedTimeout(() => {
      btn.innerHTML = orig;
      btn.disabled = false;
    }, 2600);
  });
}

// ========================================================
// 1. ESCENA 3D CON THREE.JS (WebGL Canvas)
// ========================================================

function animateScene() {
  if (isDisposed || isContextLost || !renderer || !scene || !camera || !centralGroup) {
    animationFrameId = null;
    return;
  }

  animationFrameId = requestAnimationFrame(animateScene);
  const elapsedTime = clock ? clock.getElapsedTime() : 0;

  if (!isDragging) {
    centralGroup.rotation.y += rotationVelocity.y;
    centralGroup.rotation.x += rotationVelocity.x * 0.5;
    rotationVelocity.x *= 0.98;
    rotationVelocity.y = rotationVelocity.y * 0.98 + 0.004 * 0.02;
  }

  const ring1 = centralGroup.getObjectByName('orbitRing1');
  const ring2 = centralGroup.getObjectByName('orbitRing2');
  if (ring1) ring1.rotation.z += 0.012;
  if (ring2) ring2.rotation.y += 0.008;

  centralGroup.position.y = Math.sin(elapsedTime * 1.5) * 0.8;

  if (particlesMesh) {
    particlesMesh.rotation.y = elapsedTime * 0.02;
    particlesMesh.rotation.x = Math.sin(elapsedTime * 0.01) * 0.05;
  }

  renderer.render(scene, camera);
}

function onWebGLContextLost(e) {
  if (e && typeof e.preventDefault === 'function') {
    e.preventDefault();
  }
  isContextLost = true;
  if (animationFrameId !== null) {
    cancelAnimationFrame(animationFrameId);
    animationFrameId = null;
  }
}

function onWebGLContextRestored() {
  isContextLost = false;
  if (!isDisposed && renderer && scene && camera && centralGroup) {
    clock = new THREE.Clock();
    if (animationFrameId === null) {
      animateScene();
    }
  }
}

function cleanupLanding() {
  if (isDisposed) return;
  isDisposed = true;
  isDragging = false;

  if (animationFrameId !== null) {
    cancelAnimationFrame(animationFrameId);
    animationFrameId = null;
  }

  clearAllTrackedTimers();
  removeAllRegisteredListeners();
  if (revealObserver && typeof revealObserver.disconnect === 'function') {
    revealObserver.disconnect();
    revealObserver = null;
  }

  if (centralGroup) {
    while (centralGroup.children && centralGroup.children.length > 0) {
      const child = centralGroup.children[0];
      centralGroup.remove(child);
      disposeObject3D(child);
    }
    if (scene && typeof scene.remove === 'function') {
      scene.remove(centralGroup);
    }
  }

  if (particlesMesh) {
    if (scene && typeof scene.remove === 'function') {
      scene.remove(particlesMesh);
    }
    disposeObject3D(particlesMesh);
  }

  if (scene) {
    disposeObject3D(scene);
  }

  if (renderer) {
    if (typeof renderer.dispose === 'function') {
      renderer.dispose();
    }
    if (renderer.domElement && renderer.domElement.parentNode) {
      renderer.domElement.parentNode.removeChild(renderer.domElement);
    }
  }

  scene = null;
  camera = null;
  renderer = null;
  centralGroup = null;
  particlesMesh = null;
  primaryPointLight = null;
  secondaryPointLight = null;
  ambientLight = null;
  clock = null;
}

function initThreeJSScene() {
  const container = document.getElementById('webgl-container');
  if (!container || typeof THREE === 'undefined') return;

  isDisposed = false;
  isContextLost = false;
  container.setAttribute('aria-hidden', 'true');

  try {
    renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
  } catch (err) {
    console.warn('[Pastoral Web] No se pudo inicializar WebGLRenderer:', err);
    return;
  }

  scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x090d16, 0.0016);

  camera = new THREE.PerspectiveCamera(
    55,
    window.innerWidth / window.innerHeight,
    0.1,
    1000
  );
  camera.position.set(0, 0, 36);

  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.2;

  if (renderer.domElement) {
    if (renderer.domElement.style) {
      renderer.domElement.style.pointerEvents = 'none';
    }
    if (typeof renderer.domElement.setAttribute === 'function') {
      renderer.domElement.setAttribute('aria-hidden', 'true');
    }
    registerListener(renderer.domElement, 'webglcontextlost', onWebGLContextLost);
    registerListener(renderer.domElement, 'webglcontextrestored', onWebGLContextRestored);
    container.appendChild(renderer.domElement);
  }

  ambientLight = new THREE.AmbientLight(0xffffff, 0.6);
  scene.add(ambientLight);

  primaryPointLight = new THREE.PointLight(new THREE.Color(activeColorHex), 3.5, 90);
  primaryPointLight.position.set(16, 18, 22);
  scene.add(primaryPointLight);

  secondaryPointLight = new THREE.PointLight(0x38bdf8, 2.0, 80);
  secondaryPointLight.position.set(-18, -14, 18);
  scene.add(secondaryPointLight);

  centralGroup = new THREE.Group();
  scene.add(centralGroup);

  build3DModel(currentModelType);
  initParticlesField();
  initPointerInteractions();

  clock = new THREE.Clock();
  animateScene();

  registerListener(window, 'resize', onWindowResize);
}

/** Construye los diferentes modelos 3D según el modo */
function build3DModel(type) {
  if (!centralGroup || typeof THREE === 'undefined') return;

  while (centralGroup.children.length > 0) {
    const obj = centralGroup.children[0];
    centralGroup.remove(obj);
    disposeObject3D(obj);
  }

  const primaryColor = new THREE.Color(activeColorHex);

  const goldMat = new THREE.MeshStandardMaterial({
    color: primaryColor,
    metalness: 0.85,
    roughness: 0.22,
    emissive: primaryColor,
    emissiveIntensity: 0.15
  });

  const coreWhiteMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    metalness: 0.95,
    roughness: 0.1,
    emissive: 0xffffff,
    emissiveIntensity: 0.35
  });

  const ringMat = new THREE.MeshBasicMaterial({
    color: primaryColor,
    transparent: true,
    opacity: 0.45,
    wireframe: true
  });

  if (type === 'cross') {
    const vertGeo = new THREE.BoxGeometry(2.2, 16, 2.2);
    const vertMesh = new THREE.Mesh(vertGeo, goldMat);
    centralGroup.add(vertMesh);

    const horizGeo = new THREE.BoxGeometry(11.5, 2.2, 2.2);
    const horizMesh = new THREE.Mesh(horizGeo, goldMat);
    horizMesh.position.y = 3.2;
    centralGroup.add(horizMesh);

    const coreGeo = new THREE.OctahedronGeometry(2.6, 0);
    const coreMesh = new THREE.Mesh(coreGeo, coreWhiteMat);
    coreMesh.position.y = 3.2;
    centralGroup.add(coreMesh);

    const ring1Geo = new THREE.TorusGeometry(9.5, 0.09, 16, 80);
    const ring1 = new THREE.Mesh(ring1Geo, ringMat);
    ring1.name = 'orbitRing1';
    ring1.position.y = 3.2;
    ring1.rotation.x = Math.PI / 3;
    centralGroup.add(ring1);

    const ring2Geo = new THREE.TorusGeometry(7.2, 0.07, 16, 70);
    const ring2 = new THREE.Mesh(ring2Geo, ringMat);
    ring2.name = 'orbitRing2';
    ring2.position.y = 3.2;
    ring2.rotation.y = Math.PI / 4;
    centralGroup.add(ring2);

    for (let i = 0; i < 4; i++) {
      const angle = (i * Math.PI) / 2;
      const satGeo = new THREE.SphereGeometry(0.5, 16, 16);
      const satMesh = new THREE.Mesh(satGeo, coreWhiteMat);
      satMesh.position.set(Math.cos(angle) * 9.5, 3.2, Math.sin(angle) * 9.5);
      ring1.add(satMesh);
    }
  } else if (type === 'star') {
    const starGeo = new THREE.IcosahedronGeometry(6.5, 0);
    const starMesh = new THREE.Mesh(starGeo, goldMat);
    centralGroup.add(starMesh);

    const innerCoreGeo = new THREE.OctahedronGeometry(3.5, 0);
    const innerMesh = new THREE.Mesh(innerCoreGeo, coreWhiteMat);
    centralGroup.add(innerMesh);

    const ringGeo = new THREE.TorusGeometry(10.5, 0.12, 16, 100);
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.name = 'orbitRing1';
    ring.rotation.x = Math.PI / 2.5;
    centralGroup.add(ring);
  } else if (type === 'codex') {
    const bookGroup = new THREE.Group();

    const coverGeo = new THREE.BoxGeometry(9, 12, 2.8);
    const coverMesh = new THREE.Mesh(coverGeo, goldMat);
    bookGroup.add(coverMesh);

    const pagesGeo = new THREE.BoxGeometry(8.2, 11.2, 2.4);
    const pagesMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.6 });
    const pagesMesh = new THREE.Mesh(pagesGeo, pagesMat);
    pagesMesh.position.x = 0.5;
    bookGroup.add(pagesMesh);

    const crossVGeo = new THREE.BoxGeometry(0.8, 6, 0.4);
    const crossVMesh = new THREE.Mesh(crossVGeo, coreWhiteMat);
    crossVMesh.position.set(0.5, 0, 1.5);
    bookGroup.add(crossVMesh);

    const crossHGeo = new THREE.BoxGeometry(4, 0.8, 0.4);
    const crossHMesh = new THREE.Mesh(crossHGeo, coreWhiteMat);
    crossHMesh.position.set(0.5, 1.2, 1.5);
    bookGroup.add(crossHMesh);

    bookGroup.rotation.y = -Math.PI / 6;
    bookGroup.rotation.x = Math.PI / 10;
    centralGroup.add(bookGroup);
  }
}

/** Crea el campo de partículas envolventes */
function initParticlesField() {
  const count = 1200;
  const geometry = new THREE.BufferGeometry();
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);

  const baseCol = new THREE.Color(activeColorHex);

  for (let i = 0; i < count * 3; i += 3) {
    positions[i] = (Math.random() - 0.5) * 160;
    positions[i + 1] = (Math.random() - 0.5) * 160;
    positions[i + 2] = (Math.random() - 0.5) * 120;

    const mix = Math.random();
    if (mix > 0.6) {
      colors[i] = baseCol.r;
      colors[i + 1] = baseCol.g;
      colors[i + 2] = baseCol.b;
    } else {
      colors[i] = 0.95;
      colors[i + 1] = 0.95;
      colors[i + 2] = 0.98;
    }
  }

  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const mat = new THREE.PointsMaterial({
    size: 0.55,
    vertexColors: true,
    transparent: true,
    opacity: 0.75,
    blending: THREE.AdditiveBlending
  });

  particlesMesh = new THREE.Points(geometry, mat);
  scene.add(particlesMesh);
}

/** Interacciones con puntero (Arrastrar en 3D y Parallax sutil) */
function initPointerInteractions() {
  const onPointerMove = (e) => {
    if (isDisposed || !camera) return;

    if (isDragging && centralGroup) {
      const deltaX = e.clientX - prevMousePos.x;
      const deltaY = e.clientY - prevMousePos.y;

      rotationVelocity.y = deltaX * 0.008;
      rotationVelocity.x = deltaY * 0.008;

      centralGroup.rotation.y += rotationVelocity.y;
      centralGroup.rotation.x += rotationVelocity.x;

      prevMousePos = { x: e.clientX, y: e.clientY };
      return;
    }

    const normX = (e.clientX - window.innerWidth / 2) / (window.innerWidth / 2);
    const normY = (e.clientY - window.innerHeight / 2) / (window.innerHeight / 2);

    const targetCamX = normX * 4;
    const targetCamY = -normY * 3;

    camera.position.x += (targetCamX - camera.position.x) * 0.05;
    camera.position.y += (targetCamY - camera.position.y) * 0.05;
    camera.lookAt(0, 0, 0);

    if (primaryPointLight) {
      primaryPointLight.position.x = 16 + normX * 10;
      primaryPointLight.position.y = 18 - normY * 10;
    }
  };

  const onPointerDown = (e) => {
    if (e.target && typeof e.target.closest === 'function') {
      if (e.target.closest('button, a, input, select, textarea, summary, details, p, h1, h2, h3, h4, blockquote, li, .desktop-mockup-frame, .ai-showcase-box, .faq-accordion')) {
        return;
      }
    }
    isDragging = true;
    prevMousePos = { x: e.clientX, y: e.clientY };
  };

  const onPointerUp = () => {
    isDragging = false;
  };

  registerListener(window, 'pointermove', onPointerMove, { passive: true });
  registerListener(window, 'pointerdown', onPointerDown, { passive: true });
  registerListener(window, 'pointerup', onPointerUp, { passive: true });
  registerListener(window, 'pointercancel', onPointerUp, { passive: true });

  document.querySelectorAll('.btn-3d-mode').forEach((btn) => {
    registerListener(btn, 'click', () => {
      document.querySelectorAll('.btn-3d-mode').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      currentModelType = btn.dataset.model;
      build3DModel(currentModelType);
    });
  });
}

function onWindowResize() {
  if (!camera || !renderer || isDisposed) return;
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
}

// ========================================================
// 2. SIMULACIÓN DE PESTAÑAS DEL SOFTWARE (MOCKUP)
// ========================================================

function initMockupTabs() {
  const tabButtons = document.querySelectorAll('.mockup-tab-btn');
  const tabPanels = document.querySelectorAll('.mockup-tab-panel');

  tabButtons.forEach((btn) => {
    registerListener(btn, 'click', () => {
      tabButtons.forEach((b) => b.classList.remove('active'));
      tabPanels.forEach((p) => p.classList.remove('active'));

      btn.classList.add('active');
      const targetId = `tab-${btn.dataset.tab}`;
      const panel = document.getElementById(targetId);
      if (panel) panel.classList.add('active');
    });
  });
}

// ========================================================
// 3. DEMO INTERACTIVA DEL TRANSPORTADOR DE ACORDES
// ========================================================

const NOTES_SCALE = ['Do', 'Do#', 'Re', 'Mib', 'Mi', 'Fa', 'Fa#', 'Sol', 'Sol#', 'La', 'Sib', 'Si'];

let transposeShift = 0;

function transposeChordAtIndex(baseIndex, shift) {
  return NOTES_SCALE[positiveMod(baseIndex + shift, NOTES_SCALE.length)];
}

function initSongTransposerDemo() {
  const btnUp = document.getElementById('btn-demo-transpose-up');
  const btnDown = document.getElementById('btn-demo-transpose-down');
  const keyLabel = document.getElementById('demo-current-key');

  if (!btnUp || !btnDown || !keyLabel) return;

  function updateChords() {
    const baseIndex = 0; // 'Do'
    keyLabel.textContent = `${transposeChordAtIndex(baseIndex, transposeShift)} Mayor`;

    document.querySelectorAll('#demo-chord-sheet .chord').forEach((chordEl) => {
      const baseNote = chordEl.dataset.chord;
      let noteRoot = 'Do';
      let suffix = '';

      if (baseNote === 'C') { noteRoot = 'Do'; }
      else if (baseNote === 'G') { noteRoot = 'Sol'; }
      else if (baseNote === 'Am') { noteRoot = 'La'; suffix = 'm'; }
      else if (baseNote === 'F') { noteRoot = 'Fa'; }
      else if (baseNote === 'Dm') { noteRoot = 'Re'; suffix = 'm'; }

      const idx = NOTES_SCALE.indexOf(noteRoot);
      if (idx !== -1) {
        chordEl.textContent = transposeChordAtIndex(idx, transposeShift) + suffix;
        chordEl.style.transform = 'scale(1.15)';
        scheduleTrackedTimeout(() => { chordEl.style.transform = 'scale(1)'; }, 150);
      }
    });
  }

  registerListener(btnUp, 'click', () => {
    transposeShift++;
    updateChords();
  });

  registerListener(btnDown, 'click', () => {
    transposeShift--;
    updateChords();
  });
}

// ========================================================
// 4. DEMO INTERACTIVA DE GENERACIÓN DE ORACIÓN CON IA
// ========================================================

const SAMPLE_PRAYERS = [
  'Señor Jesús, Luz y Verdad del mundo: al comenzar esta jornada escolar, concédenos la valentía de ser tus testigos ante nuestros alumnos y familias. Que la gracia del Espíritu Santo ilumine nuestras palabras para enseñar con sabiduría y guiar con caridad. Por la intercesión de Santo Domingo de Guzmán, Amén.',
  'Padre Bueno y Creador: ponemos en tus manos a cada uno de nuestros niños y jóvenes. Inspira en nuestros profesores la paciencia de Jesús Maestro, para que no solo transmitan conocimientos, sino que siembren esperanza y santidad en cada aula. Por Cristo nuestro Señor. Amén.',
  'Espíritu Santo Consolador: sopla con fuerza sobre nuestro consejo pastoral. Concédenos el don del discernimiento para escuchar las necesidades de los más necesitados y organizar actividades que unan a nuestras familias en la fe y la fraternidad dominicana. Amén.'
];

let prayerIndex = 0;

function initPrayerGeneratorDemo() {
  const btn = document.getElementById('btn-demo-generate-prayer');
  const prayerText = document.getElementById('demo-prayer-text');
  if (!btn || !prayerText) return;

  registerListener(btn, 'click', () => {
    btn.disabled = true;
    btn.innerHTML = '<span>⏳ Generando con Gemini...</span>';
    prayerText.style.opacity = '0.3';

    scheduleTrackedTimeout(() => {
      prayerIndex = positiveMod(prayerIndex + 1, SAMPLE_PRAYERS.length);
      prayerText.textContent = `"${SAMPLE_PRAYERS[prayerIndex]}"`;
      prayerText.style.opacity = '1';
      btn.disabled = false;
      btn.innerHTML = '<span>⚡ Regenerar Oración</span>';
    }, 600);
  });
}

function setDemoPrompt(type) {
  const userBubble = document.querySelector('.chat-bubble.bubble-user');
  const assistantBubble = document.querySelector('.chat-bubble.bubble-assistant');
  if (!userBubble || !assistantBubble) return;

  if (type === 'guion') {
    userBubble.textContent = '"Genera las preces y monición de entrada para la Misa de Confirmación con el Obispo."';
    assistantBubble.innerHTML = `
      <p><strong>Monición de Entrada:</strong> Hermanos, hoy nuestra comunidad se viste de fiesta. El Espíritu Santo descenderá sobre estos jóvenes con la plenitud de sus siete dones...</p>
      <p><strong>Oración de los Fieles:</strong> Por el Santo Padre y nuestro Obispo, para que continúen guiando a la Iglesia con fidelidad y valentía apostólica. <em>Roguemos al Señor.</em></p>
    `;
  } else if (type === 'retiro') {
    userBubble.textContent = '"Diseña un cronograma para un Retiro de Jóvenes de 4° Medio enfocado en Proyecto de Vida."';
    assistantBubble.innerHTML = `
      <p><strong>Cronograma sugerido: "Caminantes en la Verdad"</strong></p>
      <p>• <strong>09:00:</strong> Acogida, dinámicas de confianza y oración inicial.<br>
      • <strong>10:30:</strong> Taller personal: "¿Quién soy y hacia dónde Dios me llama?"<br>
      • <strong>12:00:</strong> Adoración al Santísimo Sacramento con confesiones.<br>
      • <strong>15:00:</strong> Compartir fraterno y Misa de clausura con los padres.</p>
    `;
  } else if (type === 'cronograma') {
    userBubble.textContent = '"Adjunto el PDF del cronograma del colegio (Septiembre-Diciembre). Por favor regístralo todo en mi calendario."';
    assistantBubble.innerHTML = `
      <p>🤖 <strong>Lector de Cronogramas Activo (PDF.js):</strong></p>
      <p>📄 Documento procesado: <em>CRONOGRAMA-PRIMER-MOMENTO.pdf</em> (50 actividades detectadas).</p>
      <p>✅ <strong>batch_create_events ejecutado:</strong> Se registraron exitosamente 50 eventos en tu calendario pastoral respetando el ciclo escolar 2026-2027.</p>
      <p><em>Notificación en pantalla: "🤖 Asistente: 50 eventos agendados en lote automáticamente".</em></p>
    `;
  }
}

// ========================================================
// 5. SELECTOR DE PALETA DE COLOR DINÁMICO EN LA WEB
// ========================================================

function initPaletteSwitcher() {
  const dotButtons = document.querySelectorAll('.palette-dot-btn');

  dotButtons.forEach((btn) => {
    registerListener(btn, 'click', () => {
      dotButtons.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');

      const hex = btn.dataset.color;
      activeColorHex = hex;

      document.documentElement.style.setProperty('--primary', hex);
      document.documentElement.style.setProperty('--primary-glow', `${hex}55`);
      document.documentElement.style.setProperty('--nav-cta-text', getContrastTextColor(hex));

      if (primaryPointLight) {
        primaryPointLight.color.set(hex);
      }
      build3DModel(currentModelType);
    });
  });
}

// ========================================================
// 6. TOGGLE DE MODO CLARO / OSCURO EN LA WEB
// ========================================================

function initThemeToggle() {
  const toggleBtn = document.getElementById('web-theme-toggle');
  if (!toggleBtn) return;

  const iconSpan = toggleBtn.querySelector('.theme-toggle-icon');

  const setThemeIcon = (isLight) => {
    if (!iconSpan) return;
    iconSpan.innerHTML = isLight
      ? '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>'
      : '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>';
  };

  registerListener(toggleBtn, 'click', () => {
    const isDark = document.body.classList.contains('theme-dark');
    if (isDark) {
      document.body.classList.remove('theme-dark');
      document.body.classList.add('theme-light');
      setThemeIcon(true);
      if (scene && scene.fog) scene.fog.color.set(0xf8fafc);
      if (ambientLight) ambientLight.intensity = 0.9;
    } else {
      document.body.classList.remove('theme-light');
      document.body.classList.add('theme-dark');
      setThemeIcon(false);
      if (scene && scene.fog) scene.fog.color.set(0x090d16);
      if (ambientLight) ambientLight.intensity = 0.6;
    }
  });
}

// ========================================================
// 7. MENÚ MÓVIL HAMBURGUESA Y TECLADO
// ========================================================

function initMobileMenu() {
  const toggleBtn = document.getElementById('mobile-menu-toggle');
  const navLinks = document.getElementById('nav-links');
  if (!toggleBtn || !navLinks) return;

  const setExpanded = (open) => {
    navLinks.classList.toggle('mobile-open', open);
    toggleBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  };

  registerListener(toggleBtn, 'click', () => {
    setExpanded(!navLinks.classList.contains('mobile-open'));
  });

  navLinks.querySelectorAll('a').forEach((link) => {
    registerListener(link, 'click', () => {
      setExpanded(false);
    });
  });

  registerListener(window, 'keydown', (e) => {
    if (e.key === 'Escape' && navLinks.classList.contains('mobile-open')) {
      setExpanded(false);
      toggleBtn.focus();
    }
  });
}

function initScrollReveal() {
  const targets = document.querySelectorAll('.download-card, .feature-card, .palette-preview-card, .faq-item, .spiritual-card');
  if (!targets || targets.length === 0) return;
  if (typeof IntersectionObserver !== 'function') {
    targets.forEach((el) => el.classList.add('is-revealed'));
    return;
  }
  targets.forEach((el, idx) => {
    el.classList.add('reveal-target');
    if (el.style) el.style.transitionDelay = `${Math.min((idx % 4) * 55, 165)}ms`;
  });
  revealObserver = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (entry.isIntersecting) {
        entry.target.classList.add('is-revealed');
        if (revealObserver) revealObserver.unobserve(entry.target);
      }
    });
  }, { threshold: 0.08, rootMargin: '0px 0px -24px 0px' });
  targets.forEach((el) => revealObserver.observe(el));
}

function initLandingApp() {
  isDisposed = false;
  isContextLost = false;
  try {
    initThreeJSScene();
  } catch (webglErr) {
    console.warn('[Pastoral Web] WebGL no disponible, continuando en modo ligero:', webglErr);
  }
  initMockupTabs();
  initSongTransposerDemo();
  initPrayerGeneratorDemo();
  initPaletteSwitcher();
  initThemeToggle();
  initMobileMenu();
  initScriptExportDemo();
  initPromptChipsDemo();
  initScrollReveal();

  registerListener(window, 'pagehide', cleanupLanding);
  registerListener(window, 'beforeunload', cleanupLanding);
}

if (typeof window !== 'undefined') {
  window.setDemoPrompt = setDemoPrompt;
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initLandingApp);
  } else {
    initLandingApp();
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    positiveMod,
    transposeChordAtIndex,
    getContrastTextColor,
    disposeObject3D,
    initThreeJSScene,
    cleanupLanding,
    initLandingApp,
    build3DModel,
    onWebGLContextLost,
    onWebGLContextRestored
  };
}
