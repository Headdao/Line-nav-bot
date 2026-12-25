import { SubHead } from '../components/SubHead';
import { Disclaimer } from '../lib/context';

/** 使用說明（LIFF-DESIGN 指令對照表：「說明」→ 獨立說明頁）。 */
const SECTIONS: { title: string; items: [string, string][] }[] = [
  {
    title: '下方選單',
    items: [
      ['查詢淨值', '在聊天室回一則淨值速報，長按整則就能轉傳給客戶。'],
      ['我的標的', '你訂閱的帳戶，依商品分組，看當日淨值和一年含撥回報酬。'],
      ['搜尋訂閱', '用名稱、代號或投信找帳戶，或一次訂閱整個商品。'],
      ['聚焦標的', '精選帳戶的特色與類全委標示，看完可直接訂閱。'],
    ],
  },
  {
    title: '在這裡可以',
    items: [
      ['移除訂閱', '在「我的標的」按右上角「編輯」，或進單檔頁的「所屬商品與提醒」。'],
      ['到價提醒', '單檔頁的「所屬商品與提醒」設定高於或低於的門檻；碰到時下次查淨值會看到，不另外推播。'],
      ['換商品分組', '同一檔在多個商品時，在單檔頁選要排在哪一組。'],
      ['分享', '單檔頁的「產生分享圖卡」。'],
    ],
  },
  {
    title: '聊天室指令（一樣能用）',
    items: [
      ['淨值', '回覆你訂閱的帳戶淨值；沒訂閱時回覆精選 7 檔。'],
      ['DMA112　／　好勢承雙', '直接打代號或帳戶簡稱，查淨值並附官網連結。'],
      ['訂閱 DMA112　／　訂閱 趨勢', '依代號或關鍵字訂閱；「訂閱 好利成彰」訂閱整個商品。'],
      ['取消訂閱 DMA112', '取消這檔；也可以用帳戶簡稱。'],
      ['我的標的', '列出你的訂閱。'],
      ['商品 DMA094', '這檔在哪些商品裡；也可以用帳戶簡稱。'],
      ['連結 DMA112', '這檔的官網淨值頁；也可以用帳戶簡稱。'],
      ['說明', '顯示這份說明。'],
    ],
  },
];

export function Help() {
  return (
    <div className="page" style={{ paddingBottom: 32 }}>
      <SubHead title="使用說明" />
      {SECTIONS.map((s) => (
        <section key={s.title} className="section">
          <h2>{s.title}</h2>
          {s.items.map(([k, v]) => (
            <div key={k} className="item">
              <b>{k}</b>
              <span>{v}</span>
            </div>
          ))}
        </section>
      ))}
      <Disclaimer />
    </div>
  );
}
