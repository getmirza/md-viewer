import { describe, expect, test } from 'bun:test';

import { renderArticle, sourceUrl } from './server.mjs';

describe('crawler article contract', () => {
  test('renders semantic HTML from Markdown', () => {
    const html = renderArticle('# عنوان تست\n\n## بخش اول\n\nمتن فارسی.', new URL('https://getmirza.ir/api/media/v1/f/test'));

    expect(html).toContain('<main>');
    expect(html).toContain('<article>');
    expect(html).toContain('<h1>عنوان تست</h1>');
    expect(html).toContain('<h2>بخش اول</h2>');
    expect(html).toContain('متن فارسی.');
  });

  test('rejects untrusted source hosts', () => {
    expect(sourceUrl('https://example.com/article')).toBeNull();
    expect(sourceUrl('file:///etc/passwd')).toBeNull();
    expect(sourceUrl('https://getmirza.ir/api/media/v1/f/test')?.hostname).toBe('getmirza.ir');
  });
});
