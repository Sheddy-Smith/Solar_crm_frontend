import { settingsApi, tokenStore } from '../api.js';

const QUEUE_KEY = 'malwa_auto_bug_queue';
const MAX_PER_SESSION = 60;
const MAX_QUEUE = 60;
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
  const raw = `${title}|${String(path || '').split('?')[0]}`.slice(0, 180);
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
    // Never recurse while saving bug reports.
    value.includes('/settings/bug-reports')
    || value.includes('bug-reports/')
    || value.includes('resizeobserver loop')
    || value.includes('vite_api_url is not set')
    || value.includes('script error.')
    || value.includes('chrome-extension://')
    || value.includes('moz-extension://')
    || value.includes('failed to update a serviceworker')
    || value.includes('unsupported mime type')
    || (value.includes('serviceworker') && value.includes('invalid state'))
    // Auth noise — not product bugs.
    || value.includes('session expired. please login again')
    || value.includes('/auth/login/')
    || value.includes('/auth/refresh/')
    || value.includes('version.json')
    || value.includes('build-id.json')
    || value.includes('/api/v1/health')
    || value.includes('api failed: get ./version.json')
    || value.includes('api failed: get /api/v1/health')
  );
}

function shouldSkipNetwork(url, status) {
  const u = String(url || '').toLowerCase();
  if (u.includes('/settings/bug-reports')) return true;
  if (u.includes('/auth/login') || u.includes('/auth/refresh')) return true;
  // Optional Web Push probe — unconfigured keys are not a product outage.
  if (u.includes('/push-vapid-public-key')) return true;
  // App-update + keep-alive probes — transient offline/deploy blips, not product bugs.
  if (u.includes('version.json') || u.includes('build-id.json')) return true;
  if (u.includes('/health/') || u.endsWith('/health') || u.includes('/ready/')) return true;
  // Network abort / Failed to fetch with no HTTP status during tab sleep or SW swap.
  if (!status && (u.includes('version.json') || u.includes('/health') || u.includes('/ready'))) return true;
  // Offline / API restart blips — browser "Failed to fetch" with status 0.
  if (!status) return true;
  if (status === 401 || status === 403) return true;
  // Brief 502/503 while API restarts after deploy (keep-alive / diagnostics only).
  if ((status === 502 || status === 503) && (u.includes('/health') || u.includes('/ready'))) {
    return true;
  }
  return false;
}

function shouldSkipAssetLoad(src) {
  const u = String(src || '').toLowerCase();
  if (!u) return true;
  // Hashed Vite assets / SW shells fail briefly mid-deploy or during SW claim.
  // Real product crashes still surface via console.error / Unexpected token.
  if (u.includes('/assets/')) return true;
  if (u.includes('/brand/') || u.includes('/icons/') || u.includes('/quotation-')) return true;
  if (/\/sw(?:-[\da-f]+)?\.js(?:\?|$)/i.test(u)) return true;
  return false;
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
  const key = fingerprint(`${cleanTitle}|${extra.networkUrl || ''}`, path);
  const entry = {
    title: cleanTitle,
    body: [
      cleanBody,
      '',
      `URL: ${url}`,
      `Time: ${at}`,
      extra.networkUrl ? `Request: ${extra.networkUrl}` : '',
      extra.status ? `Status: ${extra.status}` : '',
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

/** Called from api.js when an HTTP request fails. */
export function reportApiFailure({ method, path, status, message, url } = {}) {
  const statusCode = Number(status) || 0;
  const requestUrl = String(url || path || '').slice(0, 500);
  if (shouldSkipNetwork(requestUrl, statusCode)) return;
  if (statusCode && statusCode < 400) return;
  const verb = String(method || 'GET').toUpperCase();
  const title = statusCode
    ? `API ${statusCode}: ${verb} ${String(path || requestUrl).slice(0, 120)}`
    : `API failed: ${verb} ${String(path || requestUrl).slice(0, 120)}`;
  postAuto(
    title,
    [
      message || title,
      `Method: ${verb}`,
      statusCode ? `Status: ${statusCode}` : '',
      `Request: ${requestUrl}`,
    ].filter(Boolean).join('\n'),
    { networkUrl: requestUrl, status: statusCode || undefined },
  );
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
    }).then(() => {
      writeQueue(readQueue().filter((row) => row && row.fingerprint !== key));
    }).catch(() => {
      sent.delete(key);
      posted = Math.max(0, posted - 1);
      remaining.push(entry);
      writeQueue([...readQueue().filter((row) => row && row.fingerprint !== key), entry].slice(-MAX_QUEUE));
    });
  });
  if (remaining.length) {
    /* catch handlers re-queue failures */
  }
}

function scheduleFlush() {
  window.clearTimeout(flushTimer);
  flushTimer = window.setTimeout(() => {
    flushAutoBugQueue();
  }, 800);
}

function buildIdFromDom() {
  try {
    const meta = document.querySelector('meta[name="malwa-build-id"]');
    return (meta && meta.getAttribute('content')) || '';
  } catch {
    return '';
  }
}

function installFetchHook() {
  if (typeof window.fetch !== 'function' || window.__malwaFetchBugHook) return;
  window.__malwaFetchBugHook = true;
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async function malwaFetch(input, init) {
    const method = String(init?.method || (typeof input === 'object' && input?.method) || 'GET').toUpperCase();
    let requestUrl = '';
    try {
      requestUrl = typeof input === 'string' ? input : (input?.url || String(input));
    } catch {
      requestUrl = '';
    }
    try {
      const response = await nativeFetch(input, init);
      if (response && !response.ok && !shouldSkipNetwork(requestUrl, response.status)) {
        let detail = '';
        try {
          const clone = response.clone();
          detail = (await clone.text()).slice(0, 500);
        } catch {
          detail = '';
        }
        reportApiFailure({
          method,
          path: requestUrl.replace(/^https?:\/\/[^/]+/i, ''),
          status: response.status,
          message: detail || `HTTP ${response.status}`,
          url: requestUrl,
        });
      }
      return response;
    } catch (error) {
      if (error?.name !== 'AbortError' && !shouldSkipNetwork(requestUrl, 0)) {
        reportApiFailure({
          method,
          path: requestUrl.replace(/^https?:\/\/[^/]+/i, ''),
          status: 0,
          message: error?.message || 'Network request failed',
          url: requestUrl,
        });
      }
      throw error;
    }
  };
}

function installXhrHook() {
  if (typeof XMLHttpRequest === 'undefined' || XMLHttpRequest.prototype.__malwaBugHook) return;
  XMLHttpRequest.prototype.__malwaBugHook = true;
  const open = XMLHttpRequest.prototype.open;
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function malwaXhrOpen(method, url, ...rest) {
    this.__malwaMethod = method;
    this.__malwaUrl = url;
    return open.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function malwaXhrSend(...args) {
    this.addEventListener('loadend', () => {
      const status = Number(this.status) || 0;
      const url = String(this.__malwaUrl || '');
      if (!status || status < 400) return;
      if (shouldSkipNetwork(url, status)) return;
      reportApiFailure({
        method: this.__malwaMethod || 'GET',
        path: url.replace(/^https?:\/\/[^/]+/i, ''),
        status,
        message: `XHR HTTP ${status}`,
        url,
      });
    });
    return send.apply(this, args);
  };
}

function installConsoleHooks() {
  const originalError = console.error.bind(console);
  console.error = (...args) => {
    originalError(...args);
    const text = args.map(formatArg).join(' ').trim();
    const title = text.split('\n')[0] || 'Console error';
    postAuto(title, text, { build: buildIdFromDom() });
  };

  const originalWarn = console.warn.bind(console);
  console.warn = (...args) => {
    originalWarn(...args);
    const text = args.map(formatArg).join(' ').trim();
    // Capture product-relevant warnings (charts, deprecations, failed loads).
    const lower = text.toLowerCase();
    const interesting = (
      lower.includes('error')
      || lower.includes('fail')
      || lower.includes('invalid')
      || lower.includes('greater than 0')
      || lower.includes('width(')
      || lower.includes('height(')
      || lower.includes('cannot')
      || lower.includes('warning:')
    );
    // Recharts container size warnings are layout noise, not product defects.
    if (lower.includes('width(-1)') || lower.includes('height(-1)') || lower.includes('chart should be greater than 0')) {
      return;
    }
    if (!interesting) return;
    const title = `Warn: ${(text.split('\n')[0] || 'Console warning').slice(0, 160)}`;
    postAuto(title, text, { build: buildIdFromDom() });
  };
}

export function installConsoleBugCapture() {
  if (typeof window === 'undefined' || installed || window.__malwaBugCapture) return;
  installed = true;
  window.__malwaBugCapture = true;

  window.malwaQueueBugReport = function malwaQueueBugReport(title, body, extra) {
    queueAutoBugReport(title, body, extra || {});
    scheduleFlush();
  };
  window.malwaFlushBugReports = flushAutoBugQueue;
  window.malwaReportApiFailure = reportApiFailure;

  installConsoleHooks();
  installFetchHook();
  installXhrHook();

  window.addEventListener('error', (event) => {
    const target = event?.target;
    if (target && (target.tagName === 'SCRIPT' || target.tagName === 'LINK' || target.tagName === 'IMG')) {
      const src = target.src || target.href || '';
      if (src && !shouldSkipAssetLoad(src) && !shouldSkipNetwork(src, 0)) {
        postAuto(
          `Failed to load ${target.tagName.toLowerCase()}`,
          [`Failed to load ${target.tagName.toLowerCase()}: ${src}`, `URL: ${pageUrl()}`, `Time: ${clientTimestamp()}`].join('\n'),
          { build: buildIdFromDom(), networkUrl: src },
        );
      }
      return;
    }
    const title = event?.message || 'Window error';
    // Empty "Window error" / Script error. with no stack is cross-origin noise.
    if (!event?.message || String(event.message).toLowerCase() === 'script error.' || String(event.message).toLowerCase() === 'window error') {
      return;
    }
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

  flushAutoBugQueue();
  scheduleFlush();
  window.setInterval(() => {
    if (tokenStore.getAccess()) flushAutoBugQueue();
  }, 10000);

  window.addEventListener('storage', (event) => {
    if (event.key === 'malwa_access' && event.newValue) flushAutoBugQueue();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') flushAutoBugQueue();
  });
}
