/** 短網址路徑取出代號：/DMA100、/dma100 → DMA100；不是代號回傳 undefined。 */
export function shortLinkCode(url: string): string | undefined {
  const m = url.split('?')[0].match(/^\/(dma\d{3})\/?$/i);
  return m ? m[1].toUpperCase() : undefined;
}
