'use strict';

const browserGlobals = {
  window: 'readonly',
  document: 'readonly',
  navigator: 'readonly',
  location: 'readonly',
  history: 'readonly',
  screen: 'readonly',
  localStorage: 'readonly',
  sessionStorage: 'readonly',
  indexedDB: 'readonly',
  IDBKeyRange: 'readonly',
  fetch: 'readonly',
  Headers: 'readonly',
  Request: 'readonly',
  Response: 'readonly',
  AbortController: 'readonly',
  URL: 'readonly',
  URLSearchParams: 'readonly',
  Blob: 'readonly',
  File: 'readonly',
  FileReader: 'readonly',
  FormData: 'readonly',
  Event: 'readonly',
  CustomEvent: 'readonly',
  KeyboardEvent: 'readonly',
  MouseEvent: 'readonly',
  HTMLElement: 'readonly',
  Element: 'readonly',
  Node: 'readonly',
  NodeFilter: 'readonly',
  DOMParser: 'readonly',
  XMLSerializer: 'readonly',
  MutationObserver: 'readonly',
  ResizeObserver: 'readonly',
  IntersectionObserver: 'readonly',
  TextEncoder: 'readonly',
  TextDecoder: 'readonly',
  DecompressionStream: 'readonly',
  CompressionStream: 'readonly',
  crypto: 'readonly',
  atob: 'readonly',
  btoa: 'readonly',
  console: 'readonly',
  setTimeout: 'readonly',
  clearTimeout: 'readonly',
  setInterval: 'readonly',
  clearInterval: 'readonly',
  requestAnimationFrame: 'readonly',
  cancelAnimationFrame: 'readonly',
  queueMicrotask: 'readonly',
  structuredClone: 'readonly',
  performance: 'readonly',
  matchMedia: 'readonly',
  getComputedStyle: 'readonly',
  alert: 'readonly',
  confirm: 'readonly',
  prompt: 'readonly',
  Image: 'readonly',
  Audio: 'readonly',
  Notification: 'readonly',
  BroadcastChannel: 'readonly',
  caches: 'readonly',
  Intl: 'readonly'
};

const nodeGlobals = {
  __dirname: 'readonly',
  __filename: 'readonly',
  Buffer: 'readonly',
  console: 'readonly',
  exports: 'writable',
  global: 'readonly',
  globalThis: 'readonly',
  module: 'readonly',
  process: 'readonly',
  require: 'readonly',
  setImmediate: 'readonly',
  clearImmediate: 'readonly',
  setInterval: 'readonly',
  clearInterval: 'readonly',
  setTimeout: 'readonly',
  clearTimeout: 'readonly',
  URL: 'readonly',
  URLSearchParams: 'readonly',
  fetch: 'readonly',
  AbortController: 'readonly',
  TextEncoder: 'readonly',
  TextDecoder: 'readonly',
  queueMicrotask: 'readonly',
  structuredClone: 'readonly',
  Intl: 'readonly'
};

const sharedAppGlobals = {
  firebase: 'readonly',
  pdfjsLib: 'readonly',
  LiturgicalCalendar: 'readonly',
  MarkdownRenderer: 'readonly',
  PastoralFirebase: 'readonly',
  PastoralUndo: 'readonly',
  PastoralProjector: 'readonly',
  PastoralBatchImport: 'readonly',
  PastoralExports: 'readonly',
  PastoralSongData: 'readonly',
  PastoralTemplates: 'readonly',
  PastoralDocx: 'readonly',
  PastoralChatExtract: 'readonly',
  PastoralLoggerUtils: 'readonly',
  PastoralAttendance: 'readonly',
  PastoralFinance: 'readonly',
  PastoralCollabNotify: 'readonly',
  PastoralDashboardCards: 'readonly',
  PastoralCommunityUI: 'readonly',
  module: 'readonly',
  exports: 'readonly',
  require: 'readonly'
};

const baseRules = {
  'no-const-assign': 'error',
  'no-dupe-args': 'error',
  'no-dupe-keys': 'error',
  'no-duplicate-case': 'error',
  'no-obj-calls': 'error',
  'no-sparse-arrays': 'error',
  'no-unreachable': 'error',
  'use-isnan': 'error',
  'valid-typeof': 'error',
  'no-debugger': 'error',
  'no-undef': 'warn',
  'no-unused-vars': ['warn', { args: 'none', ignoreRestSiblings: true, caughtErrors: 'none' }],
  'no-redeclare': 'warn',
  'no-empty': ['warn', { allowEmptyCatch: true }],
  'eqeqeq': ['warn', 'smart']
};

module.exports = [
  {
    ignores: [
      'node_modules/**',
      'dist/**',
      'build/**',
      'renderer/pdf*.js',
      'web/app/pdf*.js',
      '**/*.min.js'
    ]
  },
  {
    files: ['shared/**/*.js', 'renderer/**/*.js', 'web/app/**/*.js', 'web/main.js', 'song-data.js', 'liturgical-templates.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      globals: {
        ...browserGlobals,
        ...sharedAppGlobals
      }
    },
    rules: baseRules
  },
  {
    files: ['web/app/sw.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      globals: {
        ...browserGlobals,
        self: 'readonly',
        caches: 'readonly',
        clients: 'readonly',
        skipWaiting: 'readonly',
        importScripts: 'readonly'
      }
    },
    rules: baseRules
  },
  {
    files: ['tests/e2e/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: {
        ...nodeGlobals,
        window: 'readonly',
        document: 'readonly',
        navigator: 'readonly'
      }
    },
    rules: baseRules
  },
  {
    files: [
      'main.js',
      'preload.js',
      'cloud-manager.js',
      'saint-manager.js',
      'reading-manager.js',
      'import-cronograma.js',
      'eslint.config.js',
      'playwright.config.js',
      'scripts/**/*.js',
      'tests/**/*.js'
    ],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: {
        ...nodeGlobals
      }
    },
    rules: baseRules
  }
];
