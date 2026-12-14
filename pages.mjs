// Shared pages API and views. Paths are relative to the /view prefix (Traefik strips it).
//   GET    /health
//   POST   /api/render                       {content} -> sanitized HTML (frontend fallback)
//   POST   /api/pages                        {content, kind:'md'|'html', title?}  (html needs publish token)
//   GET    /api/pages/:view[?v=N]            page JSON (content, versions)
//   PUT    /api/pages/:view                  X-Edit-Code, {content, title?} -> new version
//   POST   /api/pages/:view/revert           X-Edit-Code, {version} -> new version copied from old
//   DELETE /api/pages/:view                  X-Edit-Code
//   GET    /p/:view[?v=N]                    Markdown page, rendered + sanitized on the server
//   GET    /pub/:view                        ready-to-publish HTML page in a sandboxed iframe
//   GET    /pub/:view/raw                    the HTML itself, with CSP sandbox (no scripts)
import { timingSafeEqual } from 'node:crypto';

import { cachedPage, renderMarkdownPage, renderPublishedShell, sanitizeMarkdown, titleFromHtml, titleFromMarkdown } from './render.mjs';
import { Forbidden, NotFound, TooManyVersions, pageRef } from './store.mjs';

export const LIMITS = {
  md: Number(process.env.MDV_MAX_MD_BYTES || 1024 * 1024),
  html: Number(process.env.MDV_MAX_HTML_BYTES || 4 * 1024 * 1024),
  writesPerMinute: Number(process.env.MDV_WRITES_PER_MINUTE || 20),
  readsPerMinute: Number(process.env.MDV_READS_PER_MINUTE || 300),
};

const BASE = process.env.MDV_BASE_PATH ?? '/view';

export const CSP = {
  page: "default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; font-src https: data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  shell: "default-src 'none'; style-src 'unsafe-inline'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  raw: "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com data:; img-src https: data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
  api: "default-src 'none'; frame-ancestors 'none'",
};

export const metrics = { requests_total: 0, errors_total: 0, rate_limited_total: 0, created_total: 0, viewed_total: 0, edited_total: 0, deleted_total: 0, forbidden_total: 0 };

export function log(event, fields = {}) {
  // Structured, one JSON object per line. Never pass content or codes here.
  console.log(JSON.stringify({ ts: new Date().toISOString(), service: 'md-viewer', event, ...fields }));
}

class HttpError extends Error {
  constructor(status, reason) {
    super(reason);
    this.status = status;
    this.reason = reason;
  }
}

// ---- rate limit: fixed one-minute window per client IP ----
const windows = new Map();
export function clientIp(request) {
  // Traefik appends the real peer address as the last X-Forwarded-For entry;
  // earlier entries are client-controlled, so they are ignored.
  const xff = String(request.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
  const ip = xff.at(-1) || request.socket?.remoteAddress || 'unknown';
  // One bucket per IPv6 /64, so rotating addresses inside one network does not help.
  return ip.includes(':') && !ip.startsWith('::ffff:') ? ip.split(':').slice(0, 4).join(':') + '::/64' : ip;
}
export function allow(ip, kind, now = Date.now()) {
  const minute = Math.floor(now / 60000);
  const key = `${kind}:${ip}`;
  const entry = windows.get(key);
  if (!entry || entry.minute !== minute) {
    if (windows.size > 50000) {
      for (const [k, v] of windows) if (v.minute !== minute) windows.delete(k); // drop expired only
    }
    windows.set(key, { minute, count: 1 });
    return true;
  }
  entry.count += 1;
  return entry.count <= (kind === 'write' ? LIMITS.writesPerMinute : LIMITS.readsPerMinute);
}
export function resetRateLimits() {
  windows.clear();
}

// ---- helpers ----
async function readJson(request, maxBytes) {
  const declared = Number(request.headers['content-length'] || 0);
  if (declared > maxBytes + 4096) throw new HttpError(413, 'too_large');
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes + 4096) throw new HttpError(413, 'too_large');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw new HttpError(400, 'invalid_json');
  }
}

function validContent(body, kind) {
  if (typeof body.content !== 'string' || body.content.trim() === '') throw new HttpError(400, 'content_required');
  if (Buffer.byteLength(body.content) > LIMITS[kind]) throw new HttpError(413, 'too_large');
  if (body.title !== undefined && (typeof body.title !== 'string' || body.title.length > 200)) throw new HttpError(400, 'invalid_title');
  return body.content;
}

function publishTokenOk(request) {
  const expected = process.env.MDV_PUBLISH_TOKEN;
  if (!expected) return false;
  const given = String(request.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function send(response, status, body, headers = {}) {
  const isJson = typeof body !== 'string';
  response.writeHead(status, {
    'content-type': isJson ? 'application/json; charset=utf-8' : 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'x-robots-tag': 'noindex, nofollow',
    'content-security-policy': CSP.api,
    ...headers,
  });
  response.end(isJson ? JSON.stringify(body) : body);
}

function viewUrl(kind, viewCode) {
  return `${BASE}/${kind === 'html' ? 'pub' : 'p'}/${viewCode}`;
}

function publicMeta(meta, version) {
  return { kind: meta.kind, title: meta.title, version, current: meta.current, created: meta.created, versions: meta.versions };
}

/** Returns true when the request was handled here. */
export async function handlePages(request, response, { store, traceId }) {
  const url = new URL(request.url, 'http://localhost');
  const parts = url.pathname.split('/').filter(Boolean);
  const method = request.method || 'GET';
  const [a, b, c, d] = parts;

  if (method === 'GET' && a === 'health' && parts.length === 1) {
    send(response, 200, { status: 'ok', ...metrics });
    return true;
  }
  const isApi = a === 'api' && (b === 'pages' || b === 'render');
  const isView = (a === 'p' || a === 'pub') && b;
  if (!isApi && !isView) return false;

  metrics.requests_total += 1;
  const write = method !== 'GET' && method !== 'HEAD';
  const ip = clientIp(request);
  const base = { trace_id: traceId, method };
  let event = 'request';
  let ref;
  try {
    if (!allow(ip, write ? 'write' : 'read')) {
      metrics.rate_limited_total += 1;
      throw new HttpError(429, 'rate_limited');
    }

    // POST /api/render
    if (b === 'render') {
      if (method !== 'POST' || parts.length !== 2) throw new HttpError(405, 'method_not_allowed');
      event = 'render';
      const body = await readJson(request, LIMITS.md);
      send(response, 200, { html: sanitizeMarkdown(validContent(body, 'md')) });
      log(event, { ...base, status: 200 });
      return true;
    }

    // POST /api/pages
    if (isApi && !c) {
      if (method !== 'POST') throw new HttpError(405, 'method_not_allowed');
      event = 'page.create';
      const peek = await readJson(request, LIMITS.html);
      const kind = peek.kind === 'html' ? 'html' : 'md';
      if (kind === 'html' && !publishTokenOk(request)) throw new HttpError(403, 'publish_token_required');
      const content = validContent(peek, kind);
      const title = peek.title || (kind === 'html' ? titleFromHtml(content) : titleFromMarkdown(content));
      const { viewCode, editCode } = await store.create({ kind, content, title });
      ref = pageRef(viewCode);
      metrics.created_total += 1;
      send(response, 201, { view_code: viewCode, edit_code: editCode, kind, version: 1, view_url: viewUrl(kind, viewCode) });
      log(event, { ...base, page_ref: ref, kind, version: 1, size: Buffer.byteLength(content), status: 201 });
      return true;
    }

    const viewCode = isApi ? c : b;
    ref = pageRef(viewCode);
    const editCode = request.headers['x-edit-code'];

    if (isApi) {
      if (method === 'GET' && !d) {
        event = 'page.view';
        const { meta, content, version } = await store.get(viewCode, url.searchParams.get('v'));
        metrics.viewed_total += 1;
        send(response, 200, { ...publicMeta(meta, version), content, view_url: viewUrl(meta.kind, viewCode) });
        log(event, { ...base, page_ref: ref, version, status: 200 });
        return true;
      }
      if (method === 'PUT' && !d) {
        event = 'page.edit';
        const meta = await store.readMeta(viewCode);
        store.checkEdit(meta, editCode);
        const body = await readJson(request, LIMITS[meta.kind]);
        const version = await store.update(viewCode, editCode, { content: validContent(body, meta.kind), title: body.title });
        metrics.edited_total += 1;
        send(response, 200, { version });
        log(event, { ...base, page_ref: ref, version, status: 200 });
        return true;
      }
      if (method === 'POST' && d === 'revert') {
        event = 'page.revert';
        const body = await readJson(request, 1024);
        if (!Number.isInteger(body.version)) throw new HttpError(400, 'version_required');
        const version = await store.revert(viewCode, editCode, body.version);
        metrics.edited_total += 1;
        send(response, 200, { version, reverted_from: body.version });
        log(event, { ...base, page_ref: ref, version, from: body.version, status: 200 });
        return true;
      }
      if (method === 'DELETE' && !d) {
        event = 'page.delete';
        await store.remove(viewCode, editCode);
        metrics.deleted_total += 1;
        send(response, 200, { deleted: true });
        log(event, { ...base, page_ref: ref, status: 200 });
        return true;
      }
      throw new HttpError(405, 'method_not_allowed');
    }

    // Views
    if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, 'method_not_allowed');
    event = 'page.view';
    const { meta, content, version } = await store.get(viewCode, url.searchParams.get('v'));
    if (a === 'p') {
      if (meta.kind !== 'md') throw new NotFound();
      send(response, 200, cachedPage(`${viewCode}:${version}`, () => renderMarkdownPage(content, { title: meta.title })), { 'content-security-policy': CSP.page });
    } else if (c === 'raw' && parts.length === 3) {
      if (meta.kind !== 'html') throw new NotFound();
      send(response, 200, content, { 'content-security-policy': CSP.raw, 'x-frame-options': 'SAMEORIGIN' });
    } else if (parts.length === 2) {
      if (meta.kind !== 'html') throw new NotFound();
      const raw = `${BASE}/pub/${viewCode}/raw${url.searchParams.get('v') ? `?v=${version}` : ''}`;
      send(response, 200, renderPublishedShell(meta.title || 'Shared page', raw), { 'content-security-policy': CSP.shell });
    } else {
      throw new NotFound();
    }
    metrics.viewed_total += 1;
    log(event, { ...base, page_ref: ref, version, view: a === 'p' ? 'md' : c === 'raw' ? 'html_raw' : 'html_shell', status: 200 });
    return true;
  } catch (error) {
    let status = 500;
    let reason = 'internal_error';
    if (error instanceof HttpError) ({ status, reason } = error);
    else if (error instanceof NotFound) [status, reason] = [404, 'not_found'];
    else if (error instanceof Forbidden) [status, reason] = [403, 'edit_code_invalid'];
    else if (error instanceof TooManyVersions) [status, reason] = [409, 'too_many_versions'];
    if (status === 403) metrics.forbidden_total += 1;
    if (status >= 500) metrics.errors_total += 1;
    if (!response.headersSent) send(response, status, { error: reason, trace_id: traceId });
    log(event, { ...base, page_ref: ref, status, reason, ...(status >= 500 ? { error: error?.name, code: error?.code } : {}) });
    return true;
  }
}
