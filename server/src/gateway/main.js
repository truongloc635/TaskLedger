// Khởi động gateway (GĐ2 microservice): npm run start:gateway -w server. HTTPS cổng SERVER_PORT (8443).
process.env.TASKLEDGER_MODE = 'services';
const https = await import('node:https');
const { readFileSync, existsSync } = await import('node:fs');
const { config } = await import('../platform/config.js');
const { gatewayApp } = await import('./app.js');
const { proxyUpgrade } = await import('./proxy.js');

if (!existsSync(config.certFile) || !existsSync(config.keyFile)) {
  console.error('Chưa có chứng chỉ HTTPS. Chạy: npm run certs');
  process.exit(1);
}

const server = https.createServer(
  { cert: readFileSync(config.certFile), key: readFileSync(config.keyFile) },
  gatewayApp,
);
// WebSocket chat: chỉ /ws, chuyển sang task-service; đường dẫn khác thì từ chối.
server.on('upgrade', (req, socket, head) => {
  if (new URL(req.url, 'https://localhost').pathname !== '/ws') {
    socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    return;
  }
  proxyUpgrade(req, socket, head, config.services.task.url);
});
server.listen(config.port, () => {
  console.log(`[gateway] chạy tại https://localhost:${config.port}`);
  for (const [name, address] of Object.entries(config.services))
    console.log(`  ${name}-service: ${address.url}`);
});
