#!/usr/bin/env bash
# Provisions and deploys Miles to Azure. Safe to re-run.
#
# Needs: az (signed in to the Azure subscription), node, zip, jq.
# Usage:
#   RG=miles-rg LOCATION=southeastasia BOT_APP_ID=<guid> M365_TENANT_ID=<guid> scripts/deploy.sh
# Optional: BOT_LOCATION=eastasia (bot host region, where the subscription has free App Service quota),
#           BOT_PLAN_SKU=B1 (if no region has F1 quota),
#           SQL_LOCATION=eastasia (if LOCATION is not accepting new Azure SQL servers).
#
# Secrets are never printed. Keys created by Azure go straight into Key Vault.
# Before Miles can answer, add the Key Vault secret bot-client-secret in the Azure portal (see docs/setup.md).
# The models are Azure OpenAI in this subscription (keyless). With MODEL_PROVIDER=openai, also add openai-api-key.
set -euo pipefail

: "${RG:?set RG}" "${LOCATION:?set LOCATION}" "${BOT_APP_ID:?set BOT_APP_ID}" "${M365_TENANT_ID:?set M365_TENANT_ID}"
cd "$(dirname "$0")/.."

step() { printf '\n==> %s\n' "$*"; }

step "Resource group $RG in $LOCATION"
az group create -n "$RG" -l "$LOCATION" --tags project=miles data=synthetic -o none

step "Provision infrastructure (infra/main.bicep)"
DEPLOYER=$(az ad signed-in-user show --query id -o tsv)
OUT=$(az deployment group create -g "$RG" -n miles -f infra/main.bicep \
  -p botAppId="$BOT_APP_ID" m365TenantId="$M365_TENANT_ID" deployerObjectId="$DEPLOYER" \
  ${MODEL_PROVIDER:+modelProvider="$MODEL_PROVIDER"} ${BOT_LOCATION:+botLocation="$BOT_LOCATION"} ${BOT_PLAN_SKU:+botPlanSku="$BOT_PLAN_SKU"} ${SQL_LOCATION:+sqlLocation="$SQL_LOCATION"} \
  --query properties.outputs -o json)
out() { jq -r ".$1.value" <<<"$OUT"; }
BOT_APP=$(out botAppName); TOOLS_APP=$(out toolsAppName); TOOLS_URL=$(out toolsUrl); KV=$(out keyVaultName)
echo "bot: $BOT_APP  tools: $TOOLS_APP  vault: $KV"

step "Start the apps (they may have been stopped to pause billing)"
az functionapp start -g "$RG" -n "$TOOLS_APP" -o none
az webapp start -g "$RG" -n "$BOT_APP" -o none

step "Bundle"
node scripts/bundle.mjs
rm -f out/bot.zip out/functions.zip
(cd out/bot && zip -qr ../bot.zip .)
(cd out/functions && zip -qr ../functions.zip .)

step "Deploy tools (Azure Functions)"
az functionapp deployment source config-zip -g "$RG" -n "$TOOLS_APP" --src out/functions.zip -o none

step "Key for the bot to call the tools (stored in Key Vault, not shown)"
# Newer Azure CLI versions redact generated keys, so the key is generated here and set in both places.
if ! az keyvault secret show --vault-name "$KV" -n tools-key --query id -o none 2>/dev/null; then
  TOOLS_KEY=$(openssl rand -base64 48 | tr -d '\n/+=')
  az functionapp keys set -g "$RG" -n "$TOOLS_APP" --key-type functionKeys --key-name bot --key-value "$TOOLS_KEY" -o none
  az keyvault secret set --vault-name "$KV" -n tools-key --value "$TOOLS_KEY" -o none
  unset TOOLS_KEY
fi

step "Deploy bot (App Service)"
az webapp deploy -g "$RG" -n "$BOT_APP" --src-path out/bot.zip --type zip -o none

step "Database schema and synthetic seed"
MASTER=$(az functionapp keys list -g "$RG" -n "$TOOLS_APP" --query masterKey -o tsv)
curl -fsS -X POST "$TOOLS_URL/api/setup/migrate" -H "x-functions-key: $MASTER"; echo

if [ "$(out modelProvider)" = "azure" ] || az keyvault secret show --vault-name "$KV" -n openai-api-key --query id -o none 2>/dev/null; then
  step "Index knowledge into Azure AI Search"
  curl -fsS -X POST "$TOOLS_URL/api/setup/index" -H "x-functions-key: $MASTER"; echo
else
  echo "Skipping knowledge indexing: add the openai-api-key secret to $KV, then re-run."
fi
unset MASTER

step "Microsoft Teams app package"
BOT_HOST=$(jq -r '.botEndpoint.value' <<<"$OUT" | sed -E 's#https://([^/]+)/.*#\1#')
scripts/make-app-package.sh "$BOT_APP_ID" "$BOT_HOST"

step "Done"
echo "Bot endpoint: $(out botEndpoint)"
echo "Upload out/miles-teams-app.zip in Microsoft Teams (Apps > Manage your apps > Upload an app)."
