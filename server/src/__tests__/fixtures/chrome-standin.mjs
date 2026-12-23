#!/usr/bin/env node
/*
 * Stands in for Chrome in temp-folder.test.ts. It answers the few DevTools calls that openBrowser() makes,
 * and is as untidy as the real one: it has helper processes, keeps its socket in a second temp folder that it
 * leaves behind, and writes to its profile as long as it runs.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { WebSocketServer } from 'ws';

if (process.env.CHROME_BREAKS) {
  console.error('no display');
  process.exit(3);
}

const flag = '--user-data-dir=';
const profile = process.argv.find((arg) => arg.startsWith(flag)).slice(flag.length);
const second = fs.mkdtempSync(path.join(os.tmpdir(), 'com.google.Chrome.'));
for (const name of ['SingletonSocket', 'SingletonCookie']) {
  fs.writeFileSync(path.join(second, name), '');
  fs.symlinkSync(path.join(second, name), path.join(profile, name));
}
setInterval(() => fs.writeFileSync(path.join(profile, `log-${Date.now() % 50}`), ''), 1);

// A helper that goes on by itself. The test finds it by the folder in its command line.
fs.writeFileSync(path.join(profile, 'log'), '');
spawn('tail', ['-f', path.join(profile, 'log')], { stdio: 'ignore' });

const server = http.createServer((_, response) => {
  response.end(JSON.stringify([{ type: 'page', webSocketDebuggerUrl: `ws://127.0.0.1:${server.address().port}/page` }]));
});
new WebSocketServer({ server }).on('connection', (page) => {
  page.on('message', (text) => page.send(JSON.stringify({ id: JSON.parse(text).id, result: {} })));
});
server.listen(0, '127.0.0.1', () => {
  console.error(`DevTools listening on ws://127.0.0.1:${server.address().port}/devtools/browser/1`);
});
