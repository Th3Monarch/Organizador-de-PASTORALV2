'use strict';

/**
 * scripts/sync-shared.js
 * Sincroniza los activos compartidos entre shared/, raíz, renderer/ (Desktop) y web/app/ (PWA).
 * Uso:
 *   node scripts/sync-shared.js          # Modo sincronización (por defecto)
 *   node scripts/sync-shared.js --check  # Verifica paridad; código != 0 si hay deriva
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

const CANONICAL_SOURCES = [
  {
    source: 'shared/app-core.js',
    targets: ['renderer/app-core.js', 'web/app/app-core.js']
  },
  {
    source: 'shared/styles-base.css',
    targets: ['renderer/styles-base.css', 'web/app/styles-base.css']
  },
  {
    source: 'song-data.js',
    targets: ['renderer/song-data.js', 'web/app/song-data.js']
  },
  {
    source: 'liturgical-templates.js',
    targets: ['renderer/liturgical-templates.js', 'web/app/liturgical-templates.js']
  },
  {
    source: 'shared/projector.html',
    targets: ['renderer/projector.html', 'web/app/projector.html']
  },
  {
    source: 'shared/projector-receiver.js',
    targets: ['renderer/projector-receiver.js', 'web/app/projector-receiver.js']
  },
  {
    source: 'shared/pastoral-attendance.js',
    targets: ['renderer/pastoral-attendance.js', 'web/app/pastoral-attendance.js']
  },
  {
    source: 'shared/pastoral-finance.js',
    targets: ['renderer/pastoral-finance.js', 'web/app/pastoral-finance.js']
  },
  {
    source: 'shared/pastoral-collab-notify.js',
    targets: ['renderer/pastoral-collab-notify.js', 'web/app/pastoral-collab-notify.js']
  },
  {
    source: 'shared/pastoral-dashboard-cards.js',
    targets: ['renderer/pastoral-dashboard-cards.js', 'web/app/pastoral-dashboard-cards.js']
  },
  {
    source: 'shared/pastoral-community-ui.js',
    targets: ['renderer/pastoral-community-ui.js', 'web/app/pastoral-community-ui.js']
  }
];

const SHARED_MODULE_NAMES = [
  'markdown.js',
  'pastoral-firebase.js',
  'liturgical.js',
  'pastoral-undo.js',
  'pastoral-projector.js',
  'pastoral-batch-import.js',
  'pastoral-exports.js',
  'pastoral-docx.js',
  'pastoral-chat-extract.js',
  'pastoral-logger.js'
];

function normalizeContent(str) {
  return String(str).replace(/\r\n/g, '\n');
}

function readNormalized(absPath) {
  return normalizeContent(fs.readFileSync(absPath, 'utf8'));
}

function syncOrCheck({ rootDir = ROOT, checkOnly = false } = {}) {
  const drifted = [];
  const synced = [];

  // 1. Fuentes canónicas -> Desktop (renderer/) y PWA (web/app/)
  for (const entry of CANONICAL_SOURCES) {
    const srcAbs = path.join(rootDir, entry.source);
    if (!fs.existsSync(srcAbs)) {
      drifted.push(`Falta fuente canónica: ${entry.source}`);
      continue;
    }
    const srcRaw = fs.readFileSync(srcAbs, 'utf8');
    const srcNorm = normalizeContent(srcRaw);

    for (const targetRel of entry.targets) {
      const targetAbs = path.join(rootDir, targetRel);
      const exists = fs.existsSync(targetAbs);
      const targetNorm = exists ? readNormalized(targetAbs) : null;

      if (!exists || targetNorm !== srcNorm) {
        if (checkOnly) {
          drifted.push(`${entry.source} != ${targetRel}`);
        } else {
          fs.mkdirSync(path.dirname(targetAbs), { recursive: true });
          fs.writeFileSync(targetAbs, srcRaw, 'utf8');
          synced.push(`${entry.source} -> ${targetRel}`);
        }
      }
    }
  }

  // 2. Módulos compartidos bidireccionales entre renderer/ y web/app/
  for (const modName of SHARED_MODULE_NAMES) {
    const rendererRel = path.posix.join('renderer', modName);
    const pwaRel = path.posix.join('web/app', modName);
    const rendererAbs = path.join(rootDir, rendererRel);
    const pwaAbs = path.join(rootDir, pwaRel);

    const hasRenderer = fs.existsSync(rendererAbs);
    const hasPwa = fs.existsSync(pwaAbs);

    if (!hasRenderer && !hasPwa) {
      drifted.push(`Falta módulo compartido en ambas plataformas: ${modName}`);
      continue;
    }

    if (!hasRenderer || !hasPwa) {
      if (checkOnly) {
        drifted.push(!hasRenderer ? `Falta ${rendererRel}` : `Falta ${pwaRel}`);
      } else if (hasPwa) {
        fs.mkdirSync(path.dirname(rendererAbs), { recursive: true });
        fs.copyFileSync(pwaAbs, rendererAbs);
        synced.push(`${pwaRel} -> ${rendererRel}`);
      } else {
        fs.mkdirSync(path.dirname(pwaAbs), { recursive: true });
        fs.copyFileSync(rendererAbs, pwaAbs);
        synced.push(`${rendererRel} -> ${pwaRel}`);
      }
      continue;
    }

    const rendererNorm = readNormalized(rendererAbs);
    const pwaNorm = readNormalized(pwaAbs);
    if (rendererNorm !== pwaNorm) {
      if (checkOnly) {
        drifted.push(`${rendererRel} != ${pwaRel}`);
      } else {
        const rendererMtime = fs.statSync(rendererAbs).mtimeMs;
        const pwaMtime = fs.statSync(pwaAbs).mtimeMs;
        if (rendererMtime > pwaMtime) {
          fs.copyFileSync(rendererAbs, pwaAbs);
          synced.push(`${rendererRel} -> ${pwaRel}`);
        } else {
          fs.copyFileSync(pwaAbs, rendererAbs);
          synced.push(`${pwaRel} -> ${rendererRel}`);
        }
      }
    }
  }

  return { drifted, synced, ok: drifted.length === 0 };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const checkOnly = args.includes('--check');
  const result = syncOrCheck({ rootDir: ROOT, checkOnly });

  if (checkOnly) {
    if (!result.ok) {
      console.error('[check:shared] Deriva detectada en módulos compartidos:');
      for (const item of result.drifted) {
        console.error(`  - ${item}`);
      }
      process.exit(1);
    }
    console.log('[check:shared] OK: todos los módulos compartidos están sincronizados.');
    process.exit(0);
  }

  if (!result.ok) {
    console.error('[sync:shared] Errores durante la sincronización:');
    for (const item of result.drifted) {
      console.error(`  - ${item}`);
    }
    process.exit(1);
  }

  if (result.synced.length === 0) {
    console.log('[sync:shared] Sin cambios: todos los archivos ya estaban sincronizados.');
  } else {
    console.log(`[sync:shared] Sincronizados ${result.synced.length} archivo(s):`);
    for (const item of result.synced) {
      console.log(`  - ${item}`);
    }
  }
}

module.exports = {
  CANONICAL_SOURCES,
  SHARED_MODULE_NAMES,
  syncOrCheck
};
