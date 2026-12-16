#!/usr/bin/env bash
# 建立四格 Rich Menu（assets/rich-menu/）。
#   test：只綁定給管理者（ADMIN_USER_ID）測試，其他人看到的還是 v1 選單。計畫 PR 8 只跑這個。
#   launch：設為所有人的預設選單，刪除其他 API 選單。計畫 PR 13 正式上線時才跑。
# 用法：LIFF_ID=2013230733-FeEiBPhA ADMIN_USER_ID=Uxxxx bash deploy/rich-menu.sh test
# Channel access token 從 Secret Manager 讀（line-channel-access-token），不必貼在指令裡。
set -euo pipefail
MODE=${1:-}
PROJECT=${PROJECT:-line-nav-bot}
if [[ "$MODE" != "test" && "$MODE" != "launch" ]]; then
  echo "用法：LIFF_ID=... ADMIN_USER_ID=... bash deploy/rich-menu.sh test|launch" >&2
  exit 1
fi
: "${LIFF_ID:?請設定 LIFF_ID}"
if [[ "$MODE" == "test" ]]; then : "${ADMIN_USER_ID:?test 模式請設定 ADMIN_USER_ID（你的 LINE User ID）}"; fi
if [[ "$MODE" == "launch" ]]; then
  read -r -p "launch 會把新選單設成所有好友的預設並刪除其他 API 選單，確定嗎？(yes/no) " ok
  [[ "$ok" == "yes" ]] || { echo "已取消"; exit 1; }
fi
cd "$(dirname "$0")/.."
LINE_CHANNEL_ACCESS_TOKEN=$(gcloud secrets versions access latest --secret=line-channel-access-token --project "$PROJECT")
export LINE_CHANNEL_ACCESS_TOKEN LIFF_ID ADMIN_USER_ID="${ADMIN_USER_ID:-}"
npx tsx scripts/rich-menu.ts "$MODE"
