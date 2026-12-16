import { defineConfig } from 'vitest/config';

// 後端測試只跑 test/；LIFF 前端（liff/）有自己的 vitest 設定，在 liff/ 裡跑 npm test
export default defineConfig({ test: { include: ['test/**/*.test.ts'] } });
