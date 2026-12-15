#!/usr/bin/env bash
# 部署 LINE webhook（Cloud Run service），並讓排程抓取工作能推播給管理者。
# 前提：已建立 Secret Manager 的 line-channel-access-token 與 line-channel-secret。
# 用法：ADMIN_USER_ID=Uxxxx bash deploy/deploy-webhook.sh
set -euo pipefail
PROJECT=${PROJECT:-line-nav-bot}
REGION=${REGION:-asia-east1}
: "${ADMIN_USER_ID:?請設定 ADMIN_USER_ID（你的 LINE User ID）}"

gcloud config set project "$PROJECT"

gcloud run deploy line-webhook --source . --region "$REGION" \
  --command node --args dist/src/webhook/server.js \
  --memory 256Mi --max-instances 2 --allow-unauthenticated \
  --update-env-vars ADMIN_USER_ID="$ADMIN_USER_ID" \
  --set-secrets LINE_CHANNEL_SECRET=line-channel-secret:latest,LINE_CHANNEL_ACCESS_TOKEN=line-channel-access-token:latest

gcloud run jobs update nav-scraper --region "$REGION" \
  --set-secrets LINE_CHANNEL_ACCESS_TOKEN=line-channel-access-token:latest \
  --update-env-vars ADMIN_USER_ID="$ADMIN_USER_ID"

URL=$(gcloud run services describe line-webhook --region "$REGION" --format='value(status.url)')
echo
echo "完成。請到 LINE Developers → Messaging API 設定："
echo "  Webhook URL：$URL"
echo "  開啟 Use webhook，按 Verify 應顯示 Success"
echo "並到 LINE Official Account Manager 關閉「自動回應訊息」。"
