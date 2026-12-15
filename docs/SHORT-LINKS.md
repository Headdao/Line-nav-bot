# 短網址（官網淨值連結）

好友直接查代號或輸入「連結 DMA100」時，回覆裡的官網連結改用短網址：

```
https://<短網域>/DMA100  →  302 轉到  https://cardif.moneydj.com/main.asp?sUrl=$W$MCP$MCP02]DJHTM{A}DMA100
```

轉址由 webhook 服務（Cloud Run `line-webhook`）處理，不另外花錢。網域由環境變數 `LINK_BASE_URL` 決定，`deploy/deploy-webhook.sh` 會自動設定：

- 有給 `LINK_DOMAIN=n.example.com` → `https://n.example.com`
- 沒給 → 用 Cloud Run 網址（`https://line-webhook-xxxx.asia-east1.run.app`，比官網短，但還是偏長）

## 綁定自訂網域（建議用子網域，例如 `n.你的網域`）

以下以 `n.example.com` 為例，請換成你要用的網域。

1. **驗證網域擁有權**（同一個網域只要做一次）

   ```bash
   gcloud domains verify example.com
   ```

   會開啟 Google Search Console，依指示在 DNS 加一筆 TXT 記錄。驗證帳號要和執行 gcloud 的帳號相同。

2. **建立網域對應**

   ```bash
   gcloud beta run domain-mappings create \
     --service line-webhook --domain n.example.com --region asia-east1
   ```

3. **到網域商加 DNS 記錄**：上一步會列出要加的記錄，子網域通常是

   | 類型 | 名稱 | 值 |
   |---|---|---|
   | CNAME | n | ghs.googlehosted.com. |

   如果 DNS 在 Cloudflare，這筆請設成「僅 DNS」（灰色雲朵），否則 Google 發不了憑證。

4. **等憑證發好**（通常 15 分鐘到幾小時）

   ```bash
   gcloud beta run domain-mappings describe --domain n.example.com --region asia-east1
   ```

   看到 `CertificateProvisioned` 為 `True` 就好了，瀏覽器打開 `https://n.example.com/DMA100` 應該會跳到官網淨值頁。

5. **重新部署 webhook，讓回覆改用新網域**

   ```bash
   ADMIN_USER_ID=<你的 LINE User ID> LINK_DOMAIN=n.example.com bash deploy/deploy-webhook.sh
   ```

## 另一種做法：Cloudflare 轉址規則

如果網域的 DNS 已經在 Cloudflare，也可以不經過 Cloud Run：在 Cloudflare 加一條 Redirect Rule，把 `n.example.com/*` 動態轉到
`concat("https://cardif.moneydj.com/main.asp?sUrl=$W$MCP$MCP02]DJHTM{A}", upper(substring(http.request.uri.path, 1)))`。
這樣同樣設 `LINK_DOMAIN=n.example.com` 部署即可，不需要第 1、2、4 步。
