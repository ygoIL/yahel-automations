# Deploy /jobs to yahelglobal.co.il (Amplify d3boqnapzmc68e, eu-central-1). Paste into AWS CloudShell.
# Takes the live site as it is now (every known file), adds jobs/, and deploys. No existing file changes.
# Rollback: the zip of the live site before this deploy is kept in the work folder (live-before.zip).
set -euo pipefail
APP=d3boqnapzmc68e; R=eu-central-1; BR=main
SHA=17c40c79f2c9ee8f99ac90ec926842d46843927e
SITE=https://www.yahelglobal.co.il
RAW=https://raw.githubusercontent.com/ygoIL/yahel-automations/$SHA/sites/yahel-landing/jobs
W=~/jobs-deploy-$(date +%m%d-%H%M); mkdir -p "$W/site"; cd "$W"
LIVE="index.html careers.html partners.html private.html privacy.html site.css site.js favicon.png yahel-logo.png
assets/main-D57gqBnj.js assets/main-frUdkg_6.css fonts/Heebo/Heebo-VariableFont_wght.woff2 fonts/Inter/Inter-VariableFont_opsz,wght.woff2
landing/ai-agent-robot.png landing/hero-team-1920.jpg landing/hero-team-960.jpg landing/office-floor.jpg landing/og-yahel-1200x630.png
landing/reel-behind-the-scenes-poster.jpg landing/reel-behind-the-scenes.mp4 landing/reel-team-growth-poster.jpg landing/reel-team-growth.mp4 landing/yahel-wordmark.png"
for f in $LIVE; do mkdir -p "site/$(dirname "$f")"; curl -fsS -o "site/$f" "$SITE/$f"; done
(cd site && zip -qr ../live-before.zip .)
for f in index.html jobs.css jobs.js media/hero-poster.jpg media/hero.mp4 media/office.webp media/og-jobs.jpg media/team-dance.webp media/team-event.webp media/team-fun.webp media/team-game.webp media/team-headsets.webp; do
  mkdir -p "site/jobs/$(dirname "$f")"; curl -fsS -o "site/jobs/$f" "$RAW/$f"; done
N=$(find site -type f | wc -l); echo "files: $N (expected 35)"; [ "$N" -eq 35 ]
grep -q 'dialer.yahelglobal.co.il' site/index.html && echo "dialer link in index.html: OK"
(cd site && zip -qr ../deploy.zip .)
OUT=$(aws amplify create-deployment --app-id $APP --branch-name $BR --region $R)
JOB=$(echo "$OUT" | jq -r .jobId); URL=$(echo "$OUT" | jq -r .zipUploadUrl)
curl -fsS -T deploy.zip "$URL"
aws amplify start-deployment --app-id $APP --branch-name $BR --job-id "$JOB" --region $R --query 'jobSummary.status' --output text
sleep 40; aws amplify get-job --app-id $APP --branch-name $BR --job-id "$JOB" --region $R --query 'job.summary.status' --output text
echo "DONE job $JOB  folder $W"
