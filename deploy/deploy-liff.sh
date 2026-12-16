#!/usr/bin/env bash
# 部署 LIFF 前端到 Firebase Hosting（https://line-nav-bot.web.app）。
# /api/** 由 firebase.json 轉到 Cloud Run 的 line-webhook，同網域呼叫，不需要 CORS。
# 前提：已裝 firebase-tools 並 firebase login；line-nav-bot 專案已開啟 Hosting。
# 用法：LIFF_ID=2000000000-xxxxxxxx bash deploy/deploy-liff.sh
set -euo pipefail
PROJECT=${PROJECT:-line-nav-bot}
: "${LIFF_ID:?請設定 LIFF_ID（LINE Developers → LINE Login Channel → LIFF 的 LIFF ID）}"
cd "$(dirname "$0")/../liff"
npm ci
VITE_LIFF_ID="$LIFF_ID" npm run build
cd ..
firebase deploy --only hosting --project "$PROJECT"
echo
echo "完成：https://$PROJECT.web.app"
echo "LIFF App 的 Endpoint URL 請設成 https://$PROJECT.web.app"
