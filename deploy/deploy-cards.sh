#!/usr/bin/env bash
# 建立分享圖卡用的 Cloud Storage bucket（計畫 PR 9），只要跑一次。
# - 物件公開讀取：LINE 的 shareTargetPicker 需要公開 HTTPS 圖片網址。只有這個 bucket 公開，檔名是內容雜湊。
# - 30 天後自動刪除。
# - Cloud Run（line-webhook）的服務帳號可以寫入。
# 用法：bash deploy/deploy-cards.sh；之後照常跑 deploy-webhook.sh（會帶 CARDS_BUCKET）。
set -euo pipefail
PROJECT=${PROJECT:-line-nav-bot}
REGION=${REGION:-asia-east1}
BUCKET=${CARDS_BUCKET:-line-nav-bot-cards}

gcloud config set project "$PROJECT"
if ! gcloud storage buckets describe "gs://$BUCKET" >/dev/null 2>&1; then
  gcloud storage buckets create "gs://$BUCKET" --location "$REGION" --uniform-bucket-level-access
fi

LIFECYCLE=$(mktemp)
echo '{"rule":[{"action":{"type":"Delete"},"condition":{"age":30}}]}' > "$LIFECYCLE"
gcloud storage buckets update "gs://$BUCKET" --lifecycle-file "$LIFECYCLE"
rm -f "$LIFECYCLE"

# 公開讀取：legacyObjectReader 只有 storage.objects.get，不含 list，外人不能列出檔名，只能用雜湊網址讀取。
# （objectViewer 含 storage.objects.list，會讓任何人列出全部圖卡，所以不用。）
gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" --member allUsers --role roles/storage.legacyObjectReader
# 舊版若已加過 objectViewer，移除它（沒有時忽略錯誤）
gcloud storage buckets remove-iam-policy-binding "gs://$BUCKET" --member allUsers --role roles/storage.objectViewer >/dev/null 2>&1 || true

# Cloud Run 預設用 Compute Engine 預設服務帳號；有自訂服務帳號時用 RUN_SA 指定
NUMBER=$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')
RUN_SA=${RUN_SA:-$NUMBER-compute@developer.gserviceaccount.com}
gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" --member "serviceAccount:$RUN_SA" --role roles/storage.objectAdmin

echo
echo "完成：gs://$BUCKET（公開讀取、30 天自動刪除）"
echo "接著跑 deploy-webhook.sh，webhook 會帶 CARDS_BUCKET=$BUCKET、記憶體 512Mi。"
echo "若出現 public access prevention 錯誤，代表組織政策禁止公開 bucket，請告訴我改用其他做法。"
