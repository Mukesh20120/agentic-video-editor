import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      // changeOrigin:false keeps Host/Origin as localhost:5173, which the server's guard allows.
      // SSE streams through untouched (no response buffering in http-proxy).
      '/api': { target: 'http://127.0.0.1:3002', changeOrigin: false },
    },
  },
  test: { environment: 'jsdom', include: ['src/**/*.test.{ts,tsx}'] },
});
