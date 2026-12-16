#!/usr/bin/env bash
# 部署 LINE webhook（Cloud Run service），並讓排程抓取工作能推播給管理者。
# 前提：已建立 Secret Manager 的 line-channel-access-token 與 line-channel-secret。
# 用法：ADMIN_USER_ID=Uxxxx [LINK_DOMAIN=n.example.com] [LINE_LOGIN_CHANNEL_ID=200xxxxxxx] bash deploy/deploy-webhook.sh
# LINK_DOMAIN：短網址網域（需先依 docs/SHORT-LINKS.md 綁定）；未設定時短網址用 Cloud Run 網址
# LINE_LOGIN_CHANNEL_ID：LIFF 所在的 LINE Login Channel ID（v2 的 /api/me 驗證 ID token 用）；未設定時沿用目前的值
# CARDS_BUCKET：分享圖卡的 bucket（deploy-cards.sh 建立），預設 line-nav-bot-cards
set -euo pipefail
PROJECT=${PROJECT:-line-nav-bot}
REGION=${REGION:-asia-east1}
CARDS_BUCKET=${CARDS_BUCKET:-line-nav-bot-cards}
: "${ADMIN_USER_ID:?請設定 ADMIN_USER_ID（你的 LINE User ID）}"

gcloud config set project "$PROJECT"

gcloud run deploy line-webhook --source . --region "$REGION" \
  --command node --args dist/src/webhook/server.js \
  --memory 512Mi --max-instances 2 --allow-unauthenticated \
  --update-env-vars ADMIN_USER_ID="$ADMIN_USER_ID",CARDS_BUCKET="$CARDS_BUCKET"${LINE_LOGIN_CHANNEL_ID:+,LINE_LOGIN_CHANNEL_ID=$LINE_LOGIN_CHANNEL_ID} \
  --set-secrets LINE_CHANNEL_SECRET=line-channel-secret:latest,LINE_CHANNEL_ACCESS_TOKEN=line-channel-access-token:latest

gcloud run jobs update nav-scraper --region "$REGION" \
  --set-secrets LINE_CHANNEL_ACCESS_TOKEN=line-channel-access-token:latest \
  --update-env-vars ADMIN_USER_ID="$ADMIN_USER_ID"

URL=$(gcloud run services describe line-webhook --region "$REGION" --format='value(status.url)')

# 回覆裡的官網連結改用短網址：{LINK_BASE_URL}/DMA100 → 官網淨值頁
LINK_BASE_URL=${LINK_DOMAIN:+https://$LINK_DOMAIN}
LINK_BASE_URL=${LINK_BASE_URL:-$URL}
gcloud run services update line-webhook --region "$REGION" --update-env-vars LINK_BASE_URL="$LINK_BASE_URL"
echo "短網址：$LINK_BASE_URL/DMA100"
echo
echo "完成。請到 LINE Developers → Messaging API 設定："
echo "  Webhook URL：$URL"
echo "  開啟 Use webhook，按 Verify 應顯示 Success"
echo "並到 LINE Official Account Manager 關閉「自動回應訊息」。"
