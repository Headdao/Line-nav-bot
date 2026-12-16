/**
 * 分享圖卡存在 Cloud Storage bucket（deploy/deploy-cards.sh 建立）：物件公開讀取、30 天後自動刪除。
 * 檔名是內容雜湊（cardKey），猜不到、也不含個人資料；同樣內容直接沿用。
 */
import { Storage } from '@google-cloud/storage';
import type { CardStore } from '../api/api.js';

export function cardStore(bucketName: string): CardStore {
  const bucket = new Storage().bucket(bucketName);
  const file = (key: string) => bucket.file(`cards/${key}.png`);
  return {
    url: (key) => `https://storage.googleapis.com/${bucketName}/cards/${key}.png`,
    exists: async (key) => (await file(key).exists())[0],
    save: (key, png) => file(key).save(png, { contentType: 'image/png', resumable: false, metadata: { cacheControl: 'public, max-age=86400' } }),
    // satori 和字型只在第一次產圖時載入，不拖慢 webhook 冷啟動
    render: async (view) => (await import('./render.js')).renderCard(view),
  };
}
