import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../index.js';

describe('Slice 5 static HTML cache-control headers', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('serves /, /index.html, and SPA fallback HTML with no-cache, no-store while keeping hashed /assets/* cacheable', async () => {
    const tmpDist = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-slice5-dist-'));
    tempDirs.push(tmpDist);
    fs.mkdirSync(path.join(tmpDist, 'assets'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDist, 'index.html'),
      '<!doctype html><html><body><div id="root"></div><script type="module" src="/assets/index-abc12345.js"></script></body></html>',
      'utf8'
    );
    fs.writeFileSync(
      path.join(tmpDist, 'assets', 'WorkstreamsView-abc12345.js'),
      'export const syntheticChunk = true;\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(tmpDist, 'sw.js'),
      'self.addEventListener("install", () => self.skipWaiting());\n',
      'utf8'
    );

    const { app } = await createApp({
      dbPath: ':memory:',
      disableTimer: true,
      webDistDir: tmpDist,
    });

    try {
      const rootRes = await app.inject({ method: 'GET', url: '/' });
      expect(rootRes.statusCode).toBe(200);
      expect(String(rootRes.headers['cache-control'] ?? '')).toContain('no-store');
      expect(String(rootRes.headers['cache-control'] ?? '')).toContain('no-cache');
      expect(String(rootRes.headers['cache-control'] ?? '')).toContain('must-revalidate');
      expect(rootRes.body).toContain('<div id="root"></div>');

      const indexRes = await app.inject({ method: 'GET', url: '/index.html' });
      expect(indexRes.statusCode).toBe(200);
      expect(String(indexRes.headers['cache-control'] ?? '')).toContain('no-store');
      expect(String(indexRes.headers['cache-control'] ?? '')).toContain('no-cache');

      const spaRes = await app.inject({ method: 'GET', url: '/workstreams' });
      expect(spaRes.statusCode).toBe(200);
      expect(String(spaRes.headers['cache-control'] ?? '')).toContain('no-store');
      expect(String(spaRes.headers['cache-control'] ?? '')).toContain('no-cache');
      expect(spaRes.body).toContain('<div id="root"></div>');

      const assetRes = await app.inject({
        method: 'GET',
        url: '/assets/WorkstreamsView-abc12345.js',
      });
      expect(assetRes.statusCode).toBe(200);
      const assetCache = String(assetRes.headers['cache-control'] ?? '');
      expect(assetCache).toContain('immutable');
      expect(assetCache).toContain('max-age=31536000');
      expect(assetCache).not.toContain('no-store');

      const missingAssetRes = await app.inject({
        method: 'GET',
        url: '/assets/WorkstreamsView-stale999.js',
      });
      expect(missingAssetRes.statusCode).toBe(404);
      expect(String(missingAssetRes.headers['cache-control'] ?? '')).toContain('no-store');
    } finally {
      await app.close();
    }
  });

  it('sends the compressed copy a browser can read, with the type and caching of the file itself', async () => {
    const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-slice5-dist-'));
    tempDirs.push(dist);
    fs.mkdirSync(path.join(dist, 'assets'));
    const page = `<!doctype html><div id="root"></div><!-- ${'long '.repeat(400)} -->`;
    const script = 'export const text = "long";\n'.repeat(200);
    for (const [file, body] of [['index.html', page], ['assets/index-abc12345.js', script]]) {
      fs.writeFileSync(path.join(dist, file), body);
      fs.writeFileSync(path.join(dist, `${file}.br`), zlib.brotliCompressSync(body));
      fs.writeFileSync(path.join(dist, `${file}.gz`), zlib.gzipSync(body));
    }
    fs.writeFileSync(path.join(dist, 'assets', 'small-abc12345.js'), 'export {};\n');
    const { app } = await createApp({ dbPath: ':memory:', disableTimer: true, webDistDir: dist });
    const get = (url: string, encodings: string) => app.inject({ url, headers: { 'accept-encoding': encodings } });
    try {
      const packed = await get('/assets/index-abc12345.js', 'gzip, deflate, br');
      expect(packed.headers['content-encoding']).toBe('br');
      expect(packed.headers.vary).toContain('Accept-Encoding');
      expect(packed.headers['content-type']).toContain('javascript');
      expect(packed.headers['cache-control']).toContain('immutable');
      expect(zlib.brotliDecompressSync(packed.rawPayload).toString()).toBe(script);

      for (const url of ['/', '/index.html', '/workstreams']) {
        const html = await get(url, 'gzip');
        expect(html.headers, url).toMatchObject({ 'content-encoding': 'gzip' });
        expect(html.headers['content-type'], url).toContain('text/html');
        expect(html.headers['cache-control'], url).toContain('no-store');
        expect(html.headers['content-security-policy'], url).toBe("frame-src 'none'; frame-ancestors t3code://app");
        expect(zlib.gunzipSync(html.rawPayload).toString(), url).toBe(page);
      }

      const plain = await get('/assets/index-abc12345.js', 'identity');
      expect(plain.headers['content-encoding']).toBeUndefined();
      expect(plain.body).toBe(script);
      const small = await get('/assets/small-abc12345.js', 'gzip, br');
      expect(small.statusCode).toBe(200);
      expect(small.headers['content-encoding']).toBeUndefined();
      expect((await get('/assets/gone-abc12345.js', 'gzip, br')).statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('compresses a long answer for another device, and not for this computer', async () => {
    const { app } = await createApp({ dbPath: ':memory:', disableTimer: true, configOverride: { apiToken: 'made-up' } });
    const get = (headers: Record<string, string>, remoteAddress = '127.0.0.1') =>
      app.inject({ url: '/api/snapshot', headers: { authorization: 'Bearer made-up', ...headers }, remoteAddress });
    try {
      const plain = await get({ 'accept-encoding': 'gzip' });
      expect(plain.headers['content-encoding']).toBeUndefined();
      // A phone that comes in through a proxy on this computer, and one on the same network.
      for (const answer of [
        await get({ 'accept-encoding': 'gzip, deflate, br', 'x-forwarded-for': '100.64.0.7' }),
        await get({ 'accept-encoding': 'gzip' }, '192.168.1.20'),
      ]) {
        expect(answer.headers['content-encoding']).toBe('gzip');
        expect(answer.headers['content-type']).toContain('application/json');
        expect(answer.headers['cache-control']).toBe(plain.headers['cache-control']);
        expect(answer.rawPayload.length).toBeLessThan(plain.rawPayload.length / 2);
        expect(Object.keys(JSON.parse(zlib.gunzipSync(answer.rawPayload).toString()))).toEqual(Object.keys(plain.json()));
      }
      for (const refused of [undefined, 'identity', 'gzip;q=0, identity']) {
        const answer = await get({ 'x-forwarded-for': '100.64.0.7', ...(refused ? { 'accept-encoding': refused } : {}) });
        expect(answer.headers['content-encoding'], refused).toBeUndefined();
      }
    } finally {
      await app.close();
    }
  });
});
