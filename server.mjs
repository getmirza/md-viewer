import { createReadStream } from 'node:fs';
import { access } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { CSP, handlePages, log, metrics } from './pages.mjs';
import { escapeHtml, sanitizeMarkdown, titleFromMarkdown } from './render.mjs';
import { PageStore } from './store.mjs';

import { TRACE_ID_HEADER, resolveTraceId } from './trace.mjs';

const root = fileURLToPath(new URL('./dist/', import.meta.url));
const port = Number(process.env.PORT || 80);
const publicHosts = new Set(['getmirza.ir', 'www.getmirza.ir']);
const store = new PageStore(process.env.MDV_DATA_DIR || '/data/pages');
const crawlerPattern = /telegrambot|twitterbot|facebookexternalhit|linkedinbot|slackbot|discordbot|googlebot|bingbot/i;

export function sourceUrl(value) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || !publicHosts.has(url.hostname)) return null;
    return url;
  } catch {
    return null;
  }
}

export function renderArticle(content, url) {
  const title = titleFromMarkdown(content);
  const body = sanitizeMarkdown(content);
  const safeTitle = escapeHtml(title);
  const safeSource = escapeHtml(url.toString());
  return `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${safeTitle}</title><meta name="description" content="${safeTitle}"><meta property="og:title" content="${safeTitle}"><meta property="og:type" content="article"></head><body><main><article><header><h1>${safeTitle}</h1><p><a href="${safeSource}">Mirza</a></p></header>${body}</article></main></body></html>`;
}

async function articleResponse(url, traceId) {
  // `url` is always one of publicHosts (Mirza), so the trace id may be forwarded.
  const response = await fetch(url, { headers: { [TRACE_ID_HEADER]: traceId } });
  if (!response.ok) return null;
  return renderArticle(await response.text(), url);
}

async function serveStatic(request, response) {
  const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const file = normalize(join(root, relative));
  if (!file.startsWith(root)) {
    response.writeHead(403);
    response.end('Forbidden');
    return;
  }

  try {
    await access(file);
    response.writeHead(200, { 'content-type': contentType(extname(file)) });
    createReadStream(file).pipe(response);
  } catch {
    response.writeHead(404);
    response.end('Not found');
  }
}

function contentType(extension) {
  return ({ '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png' })[extension] || 'text/html; charset=utf-8';
}

export async function handleRequest(request, response) {
  const traceId = resolveTraceId(request.headers[TRACE_ID_HEADER]);
  response.setHeader(TRACE_ID_HEADER, traceId);
  response.setHeader('x-content-type-options', 'nosniff');
  response.setHeader('referrer-policy', 'no-referrer');
  try {
    if (await handlePages(request, response, { store, traceId })) return;
    const requestUrl = new URL(request.url, 'http://localhost');
    const source = sourceUrl(requestUrl.searchParams.get('url'));
    if (source && crawlerPattern.test(request.headers['user-agent'] || '')) {
      const html = await articleResponse(source, traceId);
      if (html) {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': CSP.page });
        response.end(html);
        return;
      }
    }
    await serveStatic(request, response);
  } catch (error) {
    metrics.errors_total += 1;
    log('request.error', { trace_id: traceId, error: error?.name, code: error?.code });
    response.writeHead(502);
    response.end('Unable to load document');
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  createServer(handleRequest).listen(port, '0.0.0.0');
}
