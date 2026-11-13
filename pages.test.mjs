import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dataDir = mkdtempSync(join(tmpdir(), 'mdv-pages-'));
process.env.MDV_DATA_DIR = dataDir;
process.env.MDV_PUBLISH_TOKEN = 'test-publish-token-not-a-secret';
process.env.MDV_WRITES_PER_MINUTE = '1000';

const { handleRequest } = await import('./server.mjs');
const { LIMITS, resetRateLimits, allow } = await import('./pages.mjs');
const { sanitizeMarkdown } = await import('./render.mjs');

let server;
let base;
const logs = [];
const origLog = console.log;

beforeAll(async () => {
  console.log = (line) => logs.push(String(line));
  server = createServer(handleRequest);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => {
  console.log = origLog;
  server.close();
  rmSync(dataDir, { recursive: true, force: true });
});
beforeEach(() => resetRateLimits());

const json = (method, path, body, headers = {}) =>
  fetch(base + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });

const XSS = [
  '<script>alert(1)</script>',
  '<img src=x onerror=alert(1)>',
  '[click](javascript:alert(1))',
  '<a href="javascript:alert(1)">x</a>',
  '<a href="JaVaScRiPt:alert(1)">x</a>',
  '<a href="&#106;avascript:alert(1)">x</a>',
  '<svg onload=alert(1)><circle/></svg>',
  '<iframe src="https://evil.example"></iframe>',
  '<body onload=alert(1)>',
  '<div style="background:url(javascript:alert(1))">s</div>',
  '<details open ontoggle=alert(1)>',
  '<form action="https://evil.example"><input></form>',
  '<object data="javascript:alert(1)"></object>',
  '<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>',
  '<a href="data:text/html,<script>alert(1)</script>">d</a>',
];

describe('sanitizer (known XSS payloads)', () => {
  for (const payload of XSS) {
    test(payload, () => {
      const html = sanitizeMarkdown(`# t\n\n${payload}\n`).toLowerCase();
      expect(html).not.toContain('<script');
      expect(html).not.toMatch(/<[a-z][^<>]*\son[a-z]+\s*=/); // handler inside a real tag
      expect(html).not.toContain('javascript:');
      expect(html).not.toContain('<iframe');
      expect(html).not.toContain('<svg');
      expect(html).not.toContain('<form');
      expect(html).not.toContain('<object');
      expect(html).not.toContain('<style');
      expect(html).not.toContain('href="data:');
    });
  }

  test('keeps tables, code, headings with readable ids and RTL text', () => {
    const html = sanitizeMarkdown('## بخش\n\n| a | b |\n|---|---|\n| ۱ | ۲ |\n\n```js\nconst x = 1;\n```\n\n<h3 id="new">تازه</h3>\n\n[برو](#new)');
    expect(html).toContain('<table>');
    expect(html).toContain('class="language-js"');
    expect(html).toContain('id="new"');
    expect(html).toContain('href="#new"');
    expect(html).toContain('بخش');
  });
});

describe('markdown pages', () => {
  test('create, view (server-rendered), noindex, view code cannot edit, edit code can, versions, revert, delete', async () => {
    const created = await json('POST', '/api/pages', { content: '# سلام\n\nنسخهٔ یک <script>alert(1)</script>' });
    expect(created.status).toBe(201);
    const { view_code: view, edit_code: edit, view_url } = await created.json();
    expect(view).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(edit).not.toBe(view);
    expect(Buffer.from(view, 'base64url').length).toBe(16); // 128 bits
    expect(view_url).toBe(`/view/p/${view}`);

    const page = await fetch(`${base}/p/${view}`);
    expect(page.status).toBe(200);
    expect(page.headers.get('x-robots-tag')).toContain('noindex');
    expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(page.headers.get('content-security-policy')).not.toContain('script-src');
    expect(page.headers.get('x-trace-id')).toMatch(/^[0-9a-f-]{36}$/);
    const html = await page.text();
    expect(html).toContain('dir="rtl"');
    expect(html).toContain('<meta name="robots" content="noindex,nofollow">');
    expect(html).toContain('نسخهٔ یک');
    expect(html).not.toContain('<script');

    // View code in the edit header: refused.
    const denied = await json('PUT', `/api/pages/${view}`, { content: 'hacked' }, { 'x-edit-code': view });
    expect(denied.status).toBe(403);
    const noCode = await json('PUT', `/api/pages/${view}`, { content: 'hacked' });
    expect(noCode.status).toBe(403);
    expect((await (await json('GET', `/api/pages/${view}`)).json()).content).toContain('نسخهٔ یک');

    // Edit code: accepted, new version.
    const edited = await json('PUT', `/api/pages/${view}`, { content: '# سلام\n\nنسخهٔ دو' }, { 'x-edit-code': edit });
    expect(edited.status).toBe(200);
    expect((await edited.json()).version).toBe(2);
    const meta = await (await json('GET', `/api/pages/${view}`)).json();
    expect(meta.versions.map((v) => v.n)).toEqual([1, 2]);
    expect(meta.content).toContain('نسخهٔ دو');
    expect(await (await fetch(`${base}/p/${view}?v=1`)).text()).toContain('نسخهٔ یک');

    // Revert creates v3 with v1 content.
    const reverted = await json('POST', `/api/pages/${view}/revert`, { version: 1 }, { 'x-edit-code': edit });
    expect((await reverted.json()).version).toBe(3);
    expect((await (await json('GET', `/api/pages/${view}`)).json()).content).toContain('نسخهٔ یک');

    // Edit code is not stored in clear text.
    const stored = readFileSync(join(dataDir, view, 'meta.json'), 'utf8');
    expect(stored).not.toContain(edit);

    // Delete needs the edit code.
    expect((await json('DELETE', `/api/pages/${view}`, undefined, { 'x-edit-code': view })).status).toBe(403);
    expect((await json('DELETE', `/api/pages/${view}`, undefined, { 'x-edit-code': edit })).status).toBe(200);
    expect(existsSync(join(dataDir, view))).toBe(false);
    expect((await fetch(`${base}/p/${view}`)).status).toBe(404);
  });

  test('logs are structured and never contain codes or content', async () => {
    logs.length = 0;
    const r = await (await json('POST', '/api/pages', { content: '# secret-body-text' })).json();
    await fetch(`${base}/p/${r.view_code}`);
    await json('PUT', `/api/pages/${r.view_code}`, { content: 'x' }, { 'x-edit-code': r.view_code });
    const all = logs.join('\n');
    expect(logs.length).toBeGreaterThanOrEqual(3);
    for (const line of logs) expect(() => JSON.parse(line)).not.toThrow();
    expect(all).not.toContain(r.view_code);
    expect(all).not.toContain(r.edit_code);
    expect(all).not.toContain('secret-body-text');
    const events = logs.map((l) => JSON.parse(l).event);
    expect(events).toEqual(expect.arrayContaining(['page.create', 'page.view', 'page.edit']));
    expect(logs.every((l) => JSON.parse(l).trace_id)).toBe(true);
  });

  test('rejects bad codes, oversize bodies and invalid input', async () => {
    expect((await fetch(`${base}/p/..%2F..%2Fetc`)).status).toBe(404);
    expect((await fetch(`${base}/p/short`)).status).toBe(404);
    expect((await json('POST', '/api/pages', { content: '' })).status).toBe(400);
    expect((await json('POST', '/api/pages', { content: 'x'.repeat(LIMITS.md + 1) })).status).toBe(413);
    const bad = await fetch(`${base}/api/pages`, { method: 'POST', body: '{nope' });
    expect(bad.status).toBe(400);
  });

  test('frontend fallback render endpoint returns sanitized HTML', async () => {
    const r = await json('POST', '/api/render', { content: '<img src=x onerror=alert(1)> **b**' });
    const { html } = await r.json();
    expect(html).toContain('<strong>b</strong>');
    expect(html).not.toContain('onerror');
  });

  test('health reports counters', async () => {
    const h = await (await fetch(`${base}/health`)).json();
    expect(h.status).toBe('ok');
    expect(typeof h.errors_total).toBe('number');
    expect(h.created_total).toBeGreaterThan(0);
  });
});

describe('rate limit', () => {
  test('per-IP write window', () => {
    const now = 1_000_000_000_000;
    let ok = 0;
    for (let i = 0; i < LIMITS.writesPerMinute + 5; i += 1) if (allow('1.2.3.4', 'write', now)) ok += 1;
    expect(ok).toBe(LIMITS.writesPerMinute);
    expect(allow('5.6.7.8', 'write', now)).toBe(true);
    expect(allow('1.2.3.4', 'write', now + 60_000)).toBe(true);
  });
});

describe('ready-to-publish HTML pages', () => {
  const report = '/home/mahdi/library/hamidi/outputs/hamidi_design_thinking_report_clean.html';
  const sample = existsSync(report)
    ? readFileSync(report, 'utf8')
    : '<!doctype html><html dir="rtl"><head><title>گزارش</title></head><body><a href="#new">x</a><h2 id="new">n</h2><script>alert(1)</script></body></html>';

  test('html pages need the publish token', async () => {
    expect((await json('POST', '/api/pages', { kind: 'html', content: sample })).status).toBe(403);
    expect((await json('POST', '/api/pages', { kind: 'html', content: sample }, { authorization: 'Bearer wrong' })).status).toBe(403);
  });

  test('served in a script-less sandboxed iframe with strict CSP', async () => {
    const r = await json('POST', '/api/pages', { kind: 'html', content: sample }, { authorization: `Bearer ${process.env.MDV_PUBLISH_TOKEN}` });
    expect(r.status).toBe(201);
    const { view_code: view, view_url } = await r.json();
    expect(view_url).toBe(`/view/pub/${view}`);

    const shell = await fetch(`${base}/pub/${view}`);
    expect(shell.headers.get('x-robots-tag')).toContain('noindex');
    const shellHtml = await shell.text();
    expect(shellHtml).toMatch(/<iframe src="\/view\/pub\/[^"]+\/raw"[^>]*sandbox="allow-popups allow-popups-to-escape-sandbox"/);
    expect(shellHtml).not.toContain('allow-scripts');
    expect(shellHtml).not.toContain('allow-same-origin');
    expect(shellHtml).toContain('width=device-width');

    const raw = await fetch(`${base}/pub/${view}/raw`);
    const csp = raw.headers.get('content-security-policy');
    expect(csp.startsWith('sandbox ')).toBe(true);
    expect(csp).not.toContain('allow-scripts');
    expect(csp).toContain("default-src 'none'");
    expect(raw.headers.get('x-robots-tag')).toContain('noindex');
    const body = await raw.text();
    expect(body).toBe(sample); // byte-for-byte: anchors (#new) and both theme rules survive
    expect(body).toContain('href="#new"');
    expect((await fetch(`${base}/p/${view}`)).status).toBe(404); // not served as md
  });

  test('md pages are not reachable on the html route', async () => {
    const { view_code } = await (await json('POST', '/api/pages', { content: '# md' })).json();
    expect((await fetch(`${base}/pub/${view_code}/raw`)).status).toBe(404);
  });

  test('existing viewer routes still served', async () => {
    const files = readdirSync(dataDir);
    expect(files.length).toBeGreaterThan(0);
    const r = await fetch(`${base}/no-such-static-file.js`);
    expect([200, 404]).toContain(r.status);
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
  });
});

describe('review fixes', () => {
  test('name attribute is dropped (no DOM clobbering)', () => {
    const html = sanitizeMarkdown('<img name="createElement" src="https://a/b.png"><form name="head"></form>');
    expect(html).not.toContain('name=');
  });

  test('lock map is emptied after edits and bad codes take no lock', async () => {
    const { PageStore } = await import('./store.mjs');
    const s = new PageStore(dataDir);
    const { viewCode, editCode } = await s.create({ kind: 'md', content: 'a', title: 't' });
    await Promise.all([1, 2, 3].map((i) => s.update(viewCode, editCode, { content: `v${i}` })));
    expect(s.locks.size).toBe(0);
    expect((await s.readMeta(viewCode)).versions.map((v) => v.n)).toEqual([1, 2, 3, 4]);
    await s.remove('x'.repeat(40), editCode).catch(() => {});
    await s.remove('../../etc/passwd', editCode).catch(() => {});
    expect(s.locks.size).toBe(0);
  });
});
