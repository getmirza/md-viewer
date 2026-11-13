// Server-side Markdown rendering with an allow-list HTML sanitizer.
// Raw HTML inside Markdown is parsed (rehype-raw) and then filtered by
// rehype-sanitize (GitHub's allow-list): no <script>, no on* handlers,
// no javascript:/data: links, no <iframe>/<style>/<form>.
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkRehype from 'remark-rehype';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import rehypeStringify from 'rehype-stringify';

const schema = {
  ...defaultSchema,
  // Keep heading ids readable (#new) instead of GitHub's "user-content-" prefix,
  // so in-page links written by authors keep working.
  clobberPrefix: '',
  // These pages run no scripts (CSP), and 'name' is removed anyway to rule out DOM clobbering.
  attributes: {
    ...defaultSchema.attributes,
    '*': [...(defaultSchema.attributes['*'] || []).filter((a) => a !== 'name'), 'dir'],
    code: [...(defaultSchema.attributes.code || []), ['className', /^language-/]],
  },
};

const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkRehype, { allowDangerousHtml: true })
  .use(rehypeRaw)
  .use(rehypeSanitize, schema)
  .use(rehypeStringify);

export function sanitizeMarkdown(markdown) {
  return String(processor.processSync(markdown));
}

// Versions never change, so a rendered page can be cached by (page, version).
const cache = new Map();
const CACHE_MAX = 200;
export function cachedPage(key, render) {
  if (cache.has(key)) return cache.get(key);
  const html = render();
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(key, html);
  return html;
}

export function escapeHtml(value) {
  return String(value).replace(/[&<>'"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[c]);
}

export function titleFromMarkdown(content) {
  return content.match(/^#{1,2}\s+(.+)$/m)?.[1]?.trim() || 'Shared document';
}

export function titleFromHtml(content) {
  const raw = content.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim();
  return raw ? raw.replace(/&[a-z#0-9]+;/gi, '') : 'Shared page';
}

const rtlPattern = /[֐-ࣿ]/;

const PAGE_CSS = `:root{color-scheme:light dark;--bg:#fafaf9;--fg:#1c1f1e;--muted:#5d6562;--line:#dfe3e1;--code:#f1f3f2;--link:#2f5bb7}
@media (prefers-color-scheme:dark){:root{--bg:#141716;--fg:#e5e9e7;--muted:#9ba5a1;--line:#2d3432;--code:#1f2423;--link:#8fb0ff}}
body{margin:0;background:var(--bg);color:var(--fg);font-family:Vazirmatn,Tahoma,system-ui,sans-serif;line-height:1.9;font-size:16px}
main{max-width:820px;margin:0 auto;padding:24px 16px 64px}
a{color:var(--link)} img{max-width:100%;height:auto}
pre{background:var(--code);padding:12px;border-radius:8px;overflow-x:auto;direction:ltr;text-align:left}
code{background:var(--code);padding:0 4px;border-radius:4px;font-family:ui-monospace,monospace;font-size:.9em}
pre code{padding:0}
table{border-collapse:collapse;display:block;overflow-x:auto;max-width:100%}
th,td{border:1px solid var(--line);padding:6px 10px}
blockquote{margin:0;padding:0 12px;border-inline-start:4px solid var(--line);color:var(--muted)}`;

/** A complete, script-free HTML page for a Markdown document. */
export function renderMarkdownPage(content, { title, footerHtml = '' } = {}) {
  const pageTitle = escapeHtml(title || titleFromMarkdown(content));
  const dir = rtlPattern.test(content.slice(0, 500)) ? 'rtl' : 'ltr';
  const body = sanitizeMarkdown(content);
  return `<!doctype html><html lang="${dir === 'rtl' ? 'fa' : 'en'}" dir="${dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${pageTitle}</title><meta property="og:title" content="${pageTitle}"><meta property="og:type" content="article"><style>${PAGE_CSS}</style></head><body><main><article>${body}</article>${footerHtml}</main></body></html>`;
}

/** Shell that shows a ready-to-publish HTML page inside a script-less sandboxed iframe. */
export function renderPublishedShell(title, rawPath) {
  const safeTitle = escapeHtml(title);
  return `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${safeTitle}</title><style>html,body{margin:0;height:100%;background:Canvas;color-scheme:light dark}iframe{border:0;width:100%;height:100%;display:block}</style></head><body><iframe src="${escapeHtml(rawPath)}" title="${safeTitle}" sandbox="allow-popups allow-popups-to-escape-sandbox" referrerpolicy="no-referrer"></iframe></body></html>`;
}
