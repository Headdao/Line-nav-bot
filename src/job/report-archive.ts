/**
 * 帳戶月報 PDF 存檔（SPEC §3.11.4，比爾 2026/12/17）：私有 bucket（deploy-scraper.sh 建立），
 * 路徑 reports/{yyyy-mm}/{代號}.pdf。控制大小：
 * - 內容相同（sha256 一樣）就不重存：同帳戶共用一份檔的代號、每天重讀同一份都不會多存。
 * - 單檔超過 MAX_BYTES 不存（正常月報約 0.3–0.6 MB）。
 * - bucket 生命週期：90 天後轉 Coldline、365 天後轉 Archive（儲存費約降到 1/5）。
 */
import { Storage } from '@google-cloud/storage';

export const MAX_BYTES = 10 * 1024 * 1024;

export interface ArchiveFile {
  /** 已存的 sha256；沒有這個檔回 undefined */
  existingHash(): Promise<string | undefined>;
  save(bytes: Uint8Array, sha256: string): Promise<void>;
}

/** 回傳這次的動作，方便記錄與測試 */
export async function archiveOnce(file: ArchiveFile, bytes: Uint8Array, sha256: string): Promise<'saved' | 'same' | 'tooBig'> {
  if (bytes.byteLength > MAX_BYTES) return 'tooBig';
  if ((await file.existingHash()) === sha256) return 'same';
  await file.save(bytes, sha256);
  return 'saved';
}

export const archivePath = (code: string, month: string) => `reports/${month}/${code.toUpperCase()}.pdf`;

export function gcsReportArchive(bucketName: string, log: (m: string) => void = console.log) {
  const bucket = new Storage().bucket(bucketName);
  return async (code: string, month: string, bytes: Uint8Array, sha256: string): Promise<void> => {
    const f = bucket.file(archivePath(code, month));
    const r = await archiveOnce(
      {
        existingHash: async () => {
          const [exists] = await f.exists();
          return exists ? ((await f.getMetadata())[0].metadata?.sha256 as string | undefined) : undefined;
        },
        save: (b, h) => f.save(Buffer.from(b), { contentType: 'application/pdf', resumable: false, metadata: { metadata: { sha256: h } } }),
      },
      bytes,
      sha256,
    );
    if (r === 'saved') log(`月報存檔 ${archivePath(code, month)}（${(bytes.byteLength / 1024).toFixed(0)} KB）`);
    if (r === 'tooBig') log(`月報 ${code} 超過 ${MAX_BYTES / 1024 / 1024} MB，不存檔`);
  };
}
