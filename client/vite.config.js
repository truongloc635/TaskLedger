import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

const certs = path.resolve(here, '../certs');
const https = existsSync(path.join(certs, 'localhost.pem'))
  ? {
      cert: readFileSync(path.join(certs, 'localhost.pem')),
      key: readFileSync(path.join(certs, 'localhost-key.pem')),
    }
  : undefined;
if (!https) console.warn('Chưa có chứng chỉ HTTPS. Chạy: npm run certs');

// Client gọi API và WebSocket cùng origin https://localhost:5173, Vite chuyển tiếp sang server 8443.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    https,
    proxy: {
      '/api': { target: 'https://localhost:8443', changeOrigin: false, secure: false },
      '/ws': { target: 'wss://localhost:8443', ws: true, secure: false },
    },
  },
  test: { environment: 'node' },
});
