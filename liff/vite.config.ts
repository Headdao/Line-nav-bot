import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// 本機開發：npm run dev 時 /api 轉到 API_PROXY（例如已部署的 Cloud Run 網址）；
// 沒設定時用假資料（VITE_MOCK=1），不需要 LINE 登入。
export default defineConfig({
  plugins: [react()],
  server: process.env.API_PROXY ? { proxy: { '/api': { target: process.env.API_PROXY, changeOrigin: true } } } : {},
  test: { environment: 'jsdom', include: ['test/**/*.test.{ts,tsx}'] },
});
