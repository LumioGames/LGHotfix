import { once } from 'node:events';
import { createServer } from 'node:http';
import { withWebExample } from './build-web.mjs';

const shutdown = new AbortController();
const stop = () => shutdown.abort();
// npm 转发的第二个退出信号也需等到临时制品清理完毕。
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
try {
  await withWebExample(async ({ pack, buildProgram, publish, serve }) => {
    const bundled = await pack('A1', 1, 1, '1.0.0');
    const update = await pack('A2', 1, 2, '1.0.0');
    await buildProgram('A', 1, '1.0.0', bundled);
    await publish(update);
    if (shutdown.signal.aborted) return;

    const server = createServer((req, res) => serve(req.url.split('?')[0], res, 'A'));
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      console.log('Web 示例地址 http://127.0.0.1:' + server.address().port + '/');
      console.log('按 Ctrl+C 退出并清理临时制品。');
      if (!shutdown.signal.aborted) await once(shutdown.signal, 'abort');
    } finally {
      if (server.listening) {
        const closed = once(server, 'close');
        server.close();
        server.closeAllConnections();
        await closed;
      }
    }
  });
} finally {
  process.off('SIGINT', stop);
  process.off('SIGTERM', stop);
}
