import liff from '@line/liff';

/** LINE 才有的功能（分享、外部瀏覽器）；測試和假資料模式換成假的。 */
export interface Platform {
  /** 這支手機的 LINE 能不能用 shareTargetPicker（太舊的版本不行，或 LIFF 後台沒開） */
  canShare(): boolean;
  /** 選好友傳送；使用者取消時回 'cancelled' */
  share(messages: unknown[]): Promise<'sent' | 'cancelled'>;
  /** 用手機的外部瀏覽器開（LINE 內建瀏覽器通常不能直接下載圖片） */
  openExternal(url: string): void;
}

export const liffPlatform: Platform = {
  canShare: () => liff.isApiAvailable('shareTargetPicker'),
  share: async (messages) => ((await liff.shareTargetPicker(messages as Parameters<typeof liff.shareTargetPicker>[0], { isMultiple: true })) ? 'sent' : 'cancelled'),
  openExternal: (url) => liff.openWindow({ url, external: true }),
};

export function mockPlatform(log: unknown[][] = []): Platform & { log: unknown[][] } {
  return {
    log,
    canShare: () => true,
    share: async (messages) => {
      log.push(messages);
      return 'sent';
    },
    openExternal: (url) => window.open(url, '_blank'),
  };
}
