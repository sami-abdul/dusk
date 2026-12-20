import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
});
