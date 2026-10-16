import { createServer } from 'node:http';

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { handleRequest } from './server.mjs';
import { newTraceId, resolveTraceId, sanitizeTraceId } from './trace.mjs';

const UUID7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('trace id helpers', () => {
  test('newTraceId is a UUID version 7 and unique', () => {
    expect(newTraceId()).toMatch(UUID7);
    expect(new Set(Array.from({ length: 1000 }, () => newTraceId())).size).toBe(1000);
  });

  test('sanitize accepts only canonical UUIDs; resolve replaces bad input', () => {
    const id = newTraceId();
    expect(sanitizeTraceId(` ${id.toUpperCase()} `)).toBe(id);
    expect(sanitizeTraceId('nope')).toBeNull();
    expect(sanitizeTraceId('x'.repeat(200))).toBeNull();
    expect(resolveTraceId('evil value')).toMatch(UUID7);
  });
});

describe('X-Trace-ID on responses', () => {
  let server;
  let base;

  beforeAll(async () => {
    server = createServer(handleRequest);
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  afterAll(() => server.close());

  test('echoes a valid inbound id', async () => {
    const id = newTraceId();
    const response = await fetch(`${base}/missing-file`, { headers: { 'x-trace-id': id } });
    expect(response.status).toBe(404);
    expect(response.headers.get('x-trace-id')).toBe(id);
  });

  test('mints a new id when the inbound one is missing or invalid', async () => {
    const missing = await fetch(`${base}/missing-file`);
    expect(missing.headers.get('x-trace-id')).toMatch(UUID7);
    const bad = await fetch(`${base}/missing-file`, { headers: { 'x-trace-id': 'evil value' } });
    expect(bad.headers.get('x-trace-id')).toMatch(UUID7);
  });
});
