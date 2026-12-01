// Mimics GitHub Pages for local testing: static files only, no rewrites,
// unknown paths get dist/404.html with HTTP 404. Usage: node e2e/gh-pages-server.mjs [port] [base]
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
const port = Number(process.argv[2] ?? 4174);
const base = process.argv[3] ?? '/Snapify/';
const root = join(process.cwd(), 'dist');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };
createServer(async (req, res) => {
  const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  // GitHub Pages redirects /Repo -> /Repo/
  if (url === base.slice(0, -1)) {
    res.writeHead(301, { Location: base }).end();
    return;
  }
  if (!url.startsWith(base)) return send(res, 404, join(root, '404.html'));
  let p = normalize(join(root, url.slice(base.length)));
  if (!p.startsWith(root)) return send(res, 404, join(root, '404.html'));
  try {
    if ((await stat(p)).isDirectory()) p = join(p, 'index.html');
    await send(res, 200, p);
  } catch {
    await send(res, 404, join(root, '404.html'));
  }
}).listen(port, () => console.log(`GitHub Pages emulator on http://localhost:${port}${base}`));
async function send(res, code, file) {
  try {
    const body = await readFile(file);
    res.writeHead(code, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'max-age=600' });
    res.end(body);
  } catch {
    res.writeHead(404).end('not found');
  }
}
