import { describe, expect, it, vi } from 'vitest';
import { archiveOnce, archivePath, MAX_BYTES } from '../src/job/report-archive.js';

describe('monthly report archive (比爾 2026/12/17)', () => {
  it('saves once per content, skips identical files and oversized ones', async () => {
    let stored: string | undefined;
    const save = vi.fn(async (_b: Uint8Array, h: string) => void (stored = h));
    const file = { existingHash: async () => stored, save };
    const pdf = new Uint8Array(10);
    expect(await archiveOnce(file, pdf, 'a')).toBe('saved');
    expect(await archiveOnce(file, pdf, 'a')).toBe('same');
    // 官網中途更正（內容不同）就覆蓋
    expect(await archiveOnce(file, pdf, 'b')).toBe('saved');
    expect(save).toHaveBeenCalledTimes(2);
    expect(await archiveOnce(file, new Uint8Array(MAX_BYTES + 1), 'c')).toBe('tooBig');
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('files by report month and code', () => {
    expect(archivePath('dma124', '2026-11')).toBe('reports/2026-11/DMA124.pdf');
  });
});
