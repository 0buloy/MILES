#!/usr/bin/env bash
# Builds out/miles-teams-app.zip from appPackage/.
# Usage: scripts/make-app-package.sh <bot-app-id> <bot-host, e.g. miles-bot-abc123.azurewebsites.net>
set -euo pipefail
cd "$(dirname "$0")/.."
APP_ID="${1:?bot app id}"; HOST="${2:?bot host}"
[[ "$APP_ID" =~ ^[0-9a-fA-F-]{36}$ ]] || { echo "Bot app id must be a GUID" >&2; exit 1; }
[[ "$HOST" =~ ^[A-Za-z0-9.-]+$ ]] || { echo "Bot host must be a host name" >&2; exit 1; }
mkdir -p out/teams-app
sed -e "s/\${BOT_APP_ID}/$APP_ID/g" -e "s/\${BOT_HOST}/$HOST/g" appPackage/manifest.template.json > out/teams-app/manifest.json
jq empty out/teams-app/manifest.json
cp appPackage/color.png appPackage/outline.png out/teams-app/
rm -f out/miles-teams-app.zip
(cd out/teams-app && zip -q ../miles-teams-app.zip manifest.json color.png outline.png)
echo "Wrote out/miles-teams-app.zip"
