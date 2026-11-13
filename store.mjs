// File-based page store (one folder per page on a persistent volume).
//   <dataDir>/<viewCode>/meta.json   kind, title, edit code hash, version list
//   <dataDir>/<viewCode>/v<N>.<md|html>
// Codes are 128-bit random, base64url. The edit code is stored only as SHA-256.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const CODE_RE = /^[A-Za-z0-9_-]{22,64}$/;

export function newCode() {
  return randomBytes(16).toString('base64url'); // 128 bits, 22 chars
}

export function hashCode(code) {
  return createHash('sha256').update(code).digest('hex');
}

/** Short non-reversible reference for logs; never log the code itself. */
export function pageRef(viewCode) {
  return hashCode(`ref:${viewCode}`).slice(0, 12);
}

export class NotFound extends Error {}
export class Forbidden extends Error {}
export class TooManyVersions extends Error {}
export const MAX_VERSIONS = Number(process.env.MDV_MAX_VERSIONS || 200);

export class PageStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.locks = new Map();
  }

  dir(viewCode) {
    if (!CODE_RE.test(viewCode)) throw new NotFound();
    return join(this.dataDir, viewCode);
  }

  async withLock(viewCode, fn) {
    this.dir(viewCode); // validate before taking a lock entry
    const prev = this.locks.get(viewCode) || Promise.resolve();
    const next = prev.then(fn, fn);
    const settled = next.catch(() => {});
    this.locks.set(viewCode, settled);
    try {
      return await next;
    } finally {
      if (this.locks.get(viewCode) === settled) this.locks.delete(viewCode);
    }
  }

  async readMeta(viewCode) {
    try {
      return JSON.parse(await readFile(join(this.dir(viewCode), 'meta.json'), 'utf8'));
    } catch (error) {
      if (error instanceof NotFound || error.code === 'ENOENT') throw new NotFound();
      throw error;
    }
  }

  async writeMeta(viewCode, meta) {
    const file = join(this.dir(viewCode), 'meta.json');
    await writeFile(`${file}.tmp`, JSON.stringify(meta));
    await rename(`${file}.tmp`, file);
  }

  checkEdit(meta, editCode) {
    if (typeof editCode !== 'string' || !CODE_RE.test(editCode)) throw new Forbidden();
    const a = Buffer.from(hashCode(editCode), 'hex');
    const b = Buffer.from(meta.editHash, 'hex');
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new Forbidden();
  }

  async create({ kind, content, title }) {
    const viewCode = newCode();
    const editCode = newCode();
    await mkdir(this.dir(viewCode), { recursive: true });
    const now = new Date().toISOString();
    await writeFile(join(this.dir(viewCode), `v1.${kind}`), content);
    await this.writeMeta(viewCode, { kind, title, editHash: hashCode(editCode), created: now, versions: [{ n: 1, at: now, size: Buffer.byteLength(content) }], current: 1 });
    return { viewCode, editCode };
  }

  async get(viewCode, version) {
    const meta = await this.readMeta(viewCode);
    const n = version ? Number(version) : meta.current;
    if (!meta.versions.some((v) => v.n === n)) throw new NotFound();
    let content;
    try {
      content = await readFile(join(this.dir(viewCode), `v${n}.${meta.kind}`), 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') throw new NotFound(); // deleted meanwhile
      throw error;
    }
    return { meta, content, version: n };
  }

  async update(viewCode, editCode, { content, title }) {
    return this.withLock(viewCode, async () => {
      const meta = await this.readMeta(viewCode);
      this.checkEdit(meta, editCode);
      if (meta.versions.length >= MAX_VERSIONS) throw new TooManyVersions();
      const n = Math.max(...meta.versions.map((v) => v.n)) + 1;
      await writeFile(join(this.dir(viewCode), `v${n}.${meta.kind}`), content);
      meta.versions.push({ n, at: new Date().toISOString(), size: Buffer.byteLength(content) });
      meta.current = n;
      if (title) meta.title = title;
      await this.writeMeta(viewCode, meta);
      return n;
    });
  }

  /** Revert = copy an old version into a new one, so history is never lost. */
  async revert(viewCode, editCode, version) {
    const meta = await this.readMeta(viewCode);
    this.checkEdit(meta, editCode);
    const { content } = await this.get(viewCode, version);
    return this.update(viewCode, editCode, { content });
  }

  async remove(viewCode, editCode) {
    return this.withLock(viewCode, async () => {
      const meta = await this.readMeta(viewCode);
      this.checkEdit(meta, editCode);
      await rm(this.dir(viewCode), { recursive: true, force: true });
    });
  }
}
