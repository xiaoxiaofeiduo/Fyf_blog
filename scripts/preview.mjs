import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fs.realpathSync(fileURLToPath(new URL('../docs/', import.meta.url)));
const port = Number(process.env.PORT ?? 4173);
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.webp': 'image/webp',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png'
};

http.createServer((req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/Fyf_blog') return res.writeHead(301, { Location: '/Fyf_blog/' }).end();
    const relative = decodeURIComponent(url.pathname).replace(/^\/(?:Fyf_blog\/)?/, '') || 'index.html';
    const file = fs.realpathSync(path.resolve(root, relative));
    const mime = types[path.extname(file).toLowerCase()];
    if (!file.startsWith(root + path.sep) || !mime || !fs.statSync(file).isFile()) throw Error();
    res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
  } catch {
    res.writeHead(404).end('Not found');
  }
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}/Fyf_blog/`));
