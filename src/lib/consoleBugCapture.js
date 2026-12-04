import { settingsApi, tokenStore } from '../api.js';

const QUEUE_KEY = 'malwa_auto_bug_queue';
const MAX_PER_SESSION = 40;
const MAX_QUEUE = 40;
const sent = new Set();
let posted = 0;
let flushTimer = 0;
let installed = false;

function portalLabel() {
  const path = window.location.pathname || '';
  return path.startsWith('/tele') ? 'Tele Portal' : 'CRM';
}

function pageUrl() {
  try {
    return String(window.location.href || '/').slice(0, 500);
  } catch {
    return '/';
  }
}

function pagePath() {
  return `${portalLabel()} ${window.location.pathname || '/'}${window.location.search || ''}`.slice(0, 480);
}

function clientTimestamp() {
  try {
    return new Date().toLocaleString('en-IN', { hour12: true });
  } catch {
    return new Date().toISOString();
  }
}

function fingerprint(title, path) {
  const raw = `${title}|${path.split('?')[0]}`.slice(0, 180);
  let hash = 0;
  for (let i = 0; i < raw.length; i += 1) hash = (hash * 31 + raw.charCodeAt(i)) >>> 0;
  return `auto-${hash.toString(16)}`;
}

function formatArg(value) {
  if (value instanceof Error) return value.stack || value.message || String(value);
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function shouldSkip(text) {
  const value = String(text || '').toLowerCase();
  if (!value.trim()) return true;
  return (
    value.includes('bug-reports')
    || value.includes('resizeobserver')
    || value.includes('vite_api_url is not set')
    || value.includes('script error.')
    || value.includes('chrome-extension://')
    || value.includes('moz-extension://')
    // Transient PWA update noise (stale hashed SW → SPA HTML MIME). Root-fixed in .htaccess.
    || value.includes('failed to update a serviceworker')
    || value.includes('unsupported mime type')
    || (value.includes('serviceworker') && value.includes('invalid state'))
  );
}

function readQueue() {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function writeQueue(list) {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(list.slice(-MAX_QUEUE)));
  } catch {
    /* quota / private mode */
  }
}

/** Persist for later flush (boot crash before React / before auth). */
export function queueAutoBugReport(title, body, extra = {}) {
  const cleanTitle = String(title || 'Console error').replace(/\s+/g, ' ').trim().slice(0, 180) || 'Console error';
  const cleanBody = String(body || cleanTitle).slice(0, 4000);
  if (shouldSkip(cleanTitle) || shouldSkip(cleanBody)) return null;
  const path = String(extra.path || pagePath()).slice(0, 480);
  const url = String(extra.url || pageUrl()).slice(0, 500);
  const at = String(extra.at || clientTimestamp());
  const key = fingerprint(cleanTitle, path);
  const entry = {
    title: cleanTitle,
    body: [
      cleanBody,
      '',
      `URL: ${url}`,
      `Time: ${at}`,
      extra.build ? `Build: ${extra.build}` : '',
    ].filter(Boolean).join('\n').slice(0, 4000),
    path,
    url,
    at,
    fingerprint: key,
    source: 'auto',
  };
  const queue = readQueue().filter((row) => row && row.fingerprint !== key);
  queue.push(entry);
  writeQueue(queue);
  return entry;
}

function postAuto(title, body, extra = {}) {
  const entry = queueAutoBugReport(title, body, extra);
  if (!entry) return;
  if (!tokenStore.getAccess() || posted >= MAX_PER_SESSION) {
    scheduleFlush();
    return;
  }
  if (sent.has(entry.fingerprint)) return;
  sent.add(entry.fingerprint);
  posted += 1;
  settingsApi.bugReports.create({
    title: entry.title,
    body: entry.body,
    path: entry.path,
    source: 'auto',
    fingerprint: entry.fingerprint,
  }).then(() => {
    writeQueue(readQueue().filter((row) => row && row.fingerprint !== entry.fingerprint));
  }).catch(() => {
    sent.delete(entry.fingerprint);
    posted = Math.max(0, posted - 1);
  });
}

export function flushAutoBugQueue() {
  if (!tokenStore.getAccess() || posted >= MAX_PER_SESSION) return;
  const queue = readQueue();
  if (!queue.length) return;
  const remaining = [];
  queue.forEach((entry) => {
    if (!entry || !entry.title) return;
    if (posted >= MAX_PER_SESSION) {
      remaining.push(entry);
      return;
    }
    const key = String(entry.fingerprint || fingerprint(entry.title, entry.path || pagePath()));
    if (sent.has(key) || shouldSkip(entry.title) || shouldSkip(entry.body)) return;
    sent.add(key);
    posted += 1;
    settingsApi.bugReports.create({
      title: String(entry.title).slice(0, 180),
      body: String(entry.body || entry.title).slice(0, 4000),
      path: String(entry.path || pagePath()).slice(0, 480),
      source: 'auto',
      fingerprint: key,
    }).catch(() => {
      sent.delete(key);
      posted = Math.max(0, posted - 1);
      remaining.push(entry);
    });
  });
  writeQueue(remaining);
}

function scheduleFlush() {
  window.clearTimeout(flushTimer);
  flushTimer = window.setTimeout(() => {
    flushAutoBugQueue();
  }, 1200);
}

function buildIdFromDom() {
  try {
    const meta = document.querySelector('meta[name="malwa-build-id"]');
    return (meta && meta.getAttribute('content')) || '';
  } catch {
    return '';
  }
}

export function installConsoleBugCapture() {
  if (typeof window === 'undefined' || installed || window.__malwaBugCapture) return;
  installed = true;
  window.__malwaBugCapture = true;

  // Expose for classic index.html boot handlers (Chrome 61 / phone WebView).
  window.malwaQueueBugReport = function malwaQueueBugReport(title, body, extra) {
    queueAutoBugReport(title, body, extra || {});
    scheduleFlush();
  };
  window.malwaFlushBugReports = flushAutoBugQueue;

  const originalError = console.error.bind(console);
  console.error = (...args) => {
    originalError(...args);
    const text = args.map(formatArg).join(' ').trim();
    const title = text.split('\n')[0] || 'Console error';
    postAuto(title, text);
  };

  window.addEventListener('error', (event) => {
    // Resource load failures (script/link/img) — common on phone after stale deploys.
    const target = event?.target;
    if (target && (target.tagName === 'SCRIPT' || target.tagName === 'LINK' || target.tagName === 'IMG')) {
      const src = target.src || target.href || '';
      if (src) {
        postAuto(
          `Failed to load ${target.tagName.toLowerCase()}`,
          [`Failed to load ${target.tagName.toLowerCase()}: ${src}`, `URL: ${pageUrl()}`, `Time: ${clientTimestamp()}`].join('\n'),
          { build: buildIdFromDom() },
        );
      }
      return;
    }
    const title = event?.message || 'Window error';
    const where = event?.filename ? `${event.filename}:${event.lineno || 0}:${event.colno || 0}` : '';
    postAuto(
      title,
      [title, where, event?.error?.stack || '', `URL: ${pageUrl()}`, `Time: ${clientTimestamp()}`].filter(Boolean).join('\n'),
      { build: buildIdFromDom() },
    );
  }, true);

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event?.reason;
    const title = reason?.message || (reason == null ? 'Unhandled rejection' : String(reason));
    postAuto(
      title,
      [reason?.stack || title, `URL: ${pageUrl()}`, `Time: ${clientTimestamp()}`].join('\n'),
      { build: buildIdFromDom() },
    );
  });

  // Flush anything queued during boot / before auth.
  flushAutoBugQueue();
  scheduleFlush();
  window.setInterval(() => {
    if (tokenStore.getAccess()) flushAutoBugQueue();
  }, 15000);

  window.addEventListener('storage', (event) => {
    if (event.key === 'malwa_access' && event.newValue) flushAutoBugQueue();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') flushAutoBugQueue();
  });
}
