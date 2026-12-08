import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const port = Number(process.env.PORT ?? 8787);

const pagePath = path.join(root, 'testpage', 'index.html');
const page = await readFile(pagePath, 'utf8');

const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', `http://${request.headers.host}`);
  if (url.pathname === '/' || url.pathname === '/index.html') {
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    response.end(page);
    return;
  }
  if (url.pathname === '/health') {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ ok: true, connections: wss.clients.size }));
    return;
  }
  response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  response.end('Not Found');
});

const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (socket, request) => {
  const remote = request.socket.remoteAddress;
  console.log(`[ws] 新连接 ${remote}，当前连接数 ${wss.clients.size}`);

  socket.send(
    JSON.stringify({
      type: 'welcome',
      message: 'echo server connected',
      timestamp: Date.now(),
    }),
  );

  socket.on('message', (data, isBinary) => {
    if (isBinary) {
      socket.send(data, { binary: true });
      return;
    }
    const text = data.toString();
    console.log(`[ws] 收到: ${text.slice(0, 200)}`);
    try {
      const parsed = JSON.parse(text);
      socket.send(
        JSON.stringify({
          type: 'echo',
          payload: parsed,
          timestamp: Date.now(),
        }),
      );
    } catch {
      socket.send(JSON.stringify({ type: 'echo', payload: text, timestamp: Date.now() }));
    }
  });

  socket.on('close', () => {
    console.log(`[ws] 连接关闭，剩余 ${wss.clients.size}`);
  });
});

// 每 10 秒向所有连接推送一条服务器消息，便于验证“只接收”的方向与后台持续运行
setInterval(() => {
  const message = JSON.stringify({ type: 'tick', timestamp: Date.now() });
  for (const client of wss.clients) {
    if (client.readyState === client.OPEN) client.send(message);
  }
}, 10_000).unref();

server.listen(port, '127.0.0.1', () => {
  console.log(`测试网页: http://localhost:${port}/`);
  console.log(`WebSocket: ws://localhost:${port}/ws`);
  console.log('提示：在应用设置中临时开启“允许 localhost 的 HTTP”。');
});
