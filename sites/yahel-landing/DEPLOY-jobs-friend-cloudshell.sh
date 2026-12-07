# Deploy /jobs/friend (referral links) to yahelglobal.co.il (Amplify d3boqnapzmc68e, eu-central-1). Paste into AWS CloudShell.
# Takes the live site as it is now (every known file, /jobs included), adds jobs/friend/index.html, and deploys. No existing file changes.
# Rollback: the zip of the live site before this deploy is kept in the work folder (live-before.zip).
set -euo pipefail
APP=d3boqnapzmc68e; R=eu-central-1; BR=main
SHA=521973506be191d1cc015aa303cb25b5a0844769
SITE=https://www.yahelglobal.co.il
RAW=https://raw.githubusercontent.com/ygoIL/yahel-automations/$SHA/sites/yahel-landing/jobs
W=~/friend-deploy-$(date +%m%d-%H%M); mkdir -p "$W/site"; cd "$W"
LIVE="index.html careers.html partners.html private.html privacy.html site.css site.js favicon.png yahel-logo.png
assets/main-D57gqBnj.js assets/main-frUdkg_6.css fonts/Heebo/Heebo-VariableFont_wght.woff2 fonts/Inter/Inter-VariableFont_opsz,wght.woff2
landing/ai-agent-robot.png landing/hero-team-1920.jpg landing/hero-team-960.jpg landing/office-floor.jpg landing/og-yahel-1200x630.png
landing/reel-behind-the-scenes-poster.jpg landing/reel-behind-the-scenes.mp4 landing/reel-team-growth-poster.jpg landing/reel-team-growth.mp4 landing/yahel-wordmark.png
jobs/index.html jobs/jobs.css jobs/jobs.js jobs/media/hero-poster.jpg jobs/media/hero.mp4 jobs/media/office.webp jobs/media/og-jobs.jpg jobs/media/team-dance.webp jobs/media/team-event.webp jobs/media/team-fun.webp jobs/media/team-game.webp jobs/media/team-headsets.webp"
for f in $LIVE; do mkdir -p "site/$(dirname "$f")"; curl -fsS -o "site/$f" "$SITE/$f"; done
(cd site && zip -qr ../live-before.zip .)
mkdir -p site/jobs/friend; curl -fsS -o site/jobs/friend/index.html "$RAW/friend/index.html"
N=$(find site -type f | wc -l); echo "files: $N (expected 36)"; [ "$N" -eq 36 ]
grep -q 'dialer.yahelglobal.co.il' site/index.html && echo "dialer link in index.html: OK"
(cd site && zip -qr ../deploy.zip .)
OUT=$(aws amplify create-deployment --app-id $APP --branch-name $BR --region $R)
JOB=$(echo "$OUT" | jq -r .jobId); URL=$(echo "$OUT" | jq -r .zipUploadUrl)
curl -fsS -T deploy.zip "$URL"
aws amplify start-deployment --app-id $APP --branch-name $BR --job-id "$JOB" --region $R --query 'jobSummary.status' --output text
sleep 40; aws amplify get-job --app-id $APP --branch-name $BR --job-id "$JOB" --region $R --query 'job.summary.status' --output text
echo "DONE job $JOB  folder $W"
