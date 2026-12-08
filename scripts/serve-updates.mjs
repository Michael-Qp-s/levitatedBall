import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const port = Number(process.env.PORT ?? 8790);
const baseDir = path.resolve(root, process.env.UPDATE_DIR ?? 'updates');

const CONTENT_TYPES = {
  '.json': 'application/json; charset=utf-8',
  '.dmg': 'application/x-apple-diskimage',
  '.zip': 'application/zip',
  '.exe': 'application/vnd.microsoft.portable-executable',
  '.appimage': 'application/octet-stream',
  '.deb': 'application/vnd.debian.binary-package',
};

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', `http://${request.headers.host}`);
  const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '');
  if (!relative) {
    response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('本地更新服务器。访问 /manifest.json 获取清单。\n');
    return;
  }
  const filePath = path.resolve(baseDir, relative);
  if (!filePath.startsWith(baseDir)) {
    response.writeHead(403);
    response.end('Forbidden');
    return;
  }
  try {
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error('not a file');
    const data = await readFile(filePath);
    response.writeHead(200, {
      'Content-Type': CONTENT_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': 'no-store',
    });
    response.end(data);
    console.log(`[updates] ${request.method} ${url.pathname} -> ${data.length} 字节`);
  } catch {
    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('Not Found');
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`本地更新服务器: http://localhost:${port}/manifest.json`);
  console.log(`目录: ${baseDir}`);
});
