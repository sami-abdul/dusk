/** A page on this Mac that offers files, as a mail or a chat would: page.mjs <folder> */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const folder = process.argv[2];
http.createServer((request, response) => {
  const name = decodeURIComponent(new URL(request.url, 'http://localhost').pathname).replace(/^\/$/, '/index.html');
  const file = path.join(folder, path.normalize(name));
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return response.writeHead(404).end('Not here.');
  const isPage = name.endsWith('.html');
  response.writeHead(200, isPage ? { 'content-type': 'text/html' } : { 'content-type': 'application/x-gzip', 'content-disposition': `attachment; filename=${path.basename(name)}`, 'content-length': fs.statSync(file).size });
  fs.createReadStream(file).pipe(response);
}).listen(8000, 'localhost');
