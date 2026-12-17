/**
 * 台灣國定假日（平日放假日）。來源：行政院人事行政總處 116 年、117 年政府行政機關辦公日曆表（117 年由比爾提供，2026/12/17）。
 * 每年年底需補上隔年清單。
 */
export const TW_HOLIDAYS = new Set<string>([
  // 2026
  '2026-12-25', // 行憲紀念日
  // 2027
  '2027-01-01', // 元旦
  '2027-02-04', '2027-02-05', '2027-02-08', '2027-02-09', '2027-02-10', // 春節
  '2027-03-01', // 228 補假
  '2027-04-05', '2027-04-06', // 清明、兒童節補假
  '2027-04-30', // 勞動節補假
  '2027-06-09', // 端午
  '2027-09-15', // 中秋
  '2027-09-28', // 教師節
  '2027-10-11', // 國慶補假
  '2027-10-25', // 光復節
  '2027-12-24', // 行憲紀念日補假
  '2027-12-31', // 2028 元旦補假
  // 2028（元旦 1/1 是星期六，補假在 2027-12-31）
  '2028-01-24', '2028-01-25', '2028-01-26', '2028-01-27', '2028-01-28', // 春節（小年夜到初三）
  '2028-02-28', // 和平紀念日
  '2028-04-03', '2028-04-04', // 清明、兒童節
  '2028-05-01', // 勞動節
  '2028-05-29', // 端午補假（5/28 星期日）
  '2028-09-28', // 教師節
  '2028-10-03', // 中秋
  '2028-10-10', // 國慶
  '2028-10-25', // 光復節
  '2028-12-25', // 行憲紀念日
]);

/** 假日表涵蓋的年份；推算碰到不在這裡的年份時，日期可能不準（SPEC §3.10）。 */
export function holidayYears(): Set<number> {
  return new Set([...TW_HOLIDAYS].map((d) => Number(d.slice(0, 4))));
}

/** 台北時間的日期與時分。 */
export function taipeiNow(now = new Date()): { date: string; minutes: number; weekday: number } {
  const t = new Date(now.getTime() + 8 * 3600_000);
  return {
    date: t.toISOString().slice(0, 10),
    minutes: t.getUTCHours() * 60 + t.getUTCMinutes(),
    weekday: t.getUTCDay(),
  };
}

export function isTradingDay(date: string, weekday: number): boolean {
  return weekday >= 1 && weekday <= 5 && !TW_HOLIDAYS.has(date);
}

/** 抓取時段：12:15 開始，13:30 為最後一次。 */
export const WINDOW_START = 12 * 60 + 15;
export const WINDOW_END = 13 * 60 + 30;
