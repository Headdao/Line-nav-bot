#!/usr/bin/env bash
# 部署排程抓取工作到 Google Cloud（Cloud Run Job + Cloud Scheduler + Firestore）。
# 需先 `gcloud auth login`。在 repo 根目錄執行：bash deploy/deploy-scraper.sh
set -euo pipefail
PROJECT=${PROJECT:-line-nav-bot}
REGION=${REGION:-asia-east1}
JOB=nav-scraper

gcloud config set project "$PROJECT"
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
  cloudscheduler.googleapis.com firestore.googleapis.com secretmanager.googleapis.com storage.googleapis.com

# Firestore（已存在會略過）
gcloud firestore databases describe --database='(default)' >/dev/null 2>&1 || \
  gcloud firestore databases create --database='(default)' --location="$REGION"

# 新專案的預設服務帳戶沒有建置與執行權限，先補上
PROJECT_NUMBER=$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')
SA="${PROJECT_NUMBER}-compute@developer.gserviceaccount.com"
for ROLE in roles/run.builder roles/datastore.user roles/logging.logWriter roles/secretmanager.secretAccessor; do
  gcloud projects add-iam-policy-binding "$PROJECT" --member "serviceAccount:$SA" --role "$ROLE" \
    --condition=None >/dev/null
done

# 月報 PDF 存檔用的私有 bucket（比爾 2026/12/17）：不公開；90 天後轉 Coldline、365 天後轉 Archive 以壓低儲存費
REPORTS_BUCKET=${REPORTS_BUCKET:-line-nav-bot-reports}
if ! gcloud storage buckets describe "gs://$REPORTS_BUCKET" >/dev/null 2>&1; then
  gcloud storage buckets create "gs://$REPORTS_BUCKET" --location "$REGION" --uniform-bucket-level-access --public-access-prevention
fi
LIFECYCLE=$(mktemp)
trap 'rm -f "$LIFECYCLE"' EXIT
echo '{"rule":[{"action":{"type":"SetStorageClass","storageClass":"COLDLINE"},"condition":{"age":90,"matchesStorageClass":["STANDARD"]}},{"action":{"type":"SetStorageClass","storageClass":"ARCHIVE"},"condition":{"age":365,"matchesStorageClass":["COLDLINE"]}}]}' > "$LIFECYCLE"
gcloud storage buckets update "gs://$REPORTS_BUCKET" --lifecycle-file "$LIFECYCLE" >/dev/null
gcloud storage buckets add-iam-policy-binding "gs://$REPORTS_BUCKET" --member "serviceAccount:$SA" --role roles/storage.objectAdmin >/dev/null

# 建置並部署 Job（計畫 PR 10 起每月要解析約 60 份投資帳戶介紹 PDF，記憶體從 512Mi 調到 1Gi）
gcloud run jobs deploy "$JOB" --source . --region "$REGION" \
  --memory 1Gi --task-timeout 600 --max-retries 0 --update-env-vars "REPORTS_BUCKET=$REPORTS_BUCKET"

# 交易日 12:00–13:45 每 15 分鐘觸發（程式只在 12:15–13:30 實際執行）
gcloud run jobs add-iam-policy-binding "$JOB" --region "$REGION" \
  --member "serviceAccount:$SA" --role roles/run.invoker >/dev/null
URI="https://run.googleapis.com/v2/projects/$PROJECT/locations/$REGION/jobs/$JOB:run"
if gcloud scheduler jobs describe "$JOB-trigger" --location "$REGION" >/dev/null 2>&1; then
  gcloud scheduler jobs update http "$JOB-trigger" --location "$REGION" --schedule '*/15 12-13 * * 1-5' \
    --time-zone Asia/Taipei --uri "$URI" --http-method POST --oauth-service-account-email "$SA"
else
  gcloud scheduler jobs create http "$JOB-trigger" --location "$REGION" --schedule '*/15 12-13 * * 1-5' \
    --time-zone Asia/Taipei --uri "$URI" --http-method POST --oauth-service-account-email "$SA"
fi

echo "部署完成。手動實測（忽略時段、只抓不推）："
echo "  gcloud run jobs update $JOB --region $REGION --update-env-vars FORCE=1"
echo "  gcloud run jobs execute $JOB --region $REGION --wait"
echo "  gcloud run jobs update $JOB --region $REGION --remove-env-vars FORCE"
echo
echo "手動實測績效與撥回（計畫 PR 3b；寫 snapshots/latest.perf）："
echo "  注意：今天的淨值還沒推播過時，FORCE=1 一樣會推播速報給你；在今天推播之後跑就不會。"
echo "  gcloud run jobs update $JOB --region $REGION --update-env-vars FORCE=1,PERF=1"
echo "  gcloud run jobs execute $JOB --region $REGION --wait"
echo "  gcloud run jobs update $JOB --region $REGION --remove-env-vars FORCE,PERF"
echo
echo "手動重掃全部投資帳戶介紹 PDF（計畫 PR 10；寫 profiles/{代號} 和 snapshots/latest.profileIndex，約 1～2 分鐘）："
echo "  一樣：今天還沒推播過時，FORCE=1 會推播速報給你。"
echo "  gcloud run jobs update $JOB --region $REGION --update-env-vars FORCE=1,PROFILES=1"
echo "  gcloud run jobs execute $JOB --region $REGION --wait"
echo "  gcloud run jobs update $JOB --region $REGION --remove-env-vars FORCE,PROFILES"
echo
echo "手動重抓聚焦帳戶的帳戶月報（計畫 PR 11；寫 labels/{帳戶}.monthly，約 30 秒；平常每月 15 日起自動抓）："
echo "  gcloud run jobs update $JOB --region $REGION --update-env-vars FORCE=1,MONTHLY=1"
echo "  gcloud run jobs execute $JOB --region $REGION --wait"
echo "  gcloud run jobs update $JOB --region $REGION --remove-env-vars FORCE,MONTHLY"
