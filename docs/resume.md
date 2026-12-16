# Where we left off

Miles milestone 1 is deployed. It was paused on 2026-12-11 and resumed on 2026-12-16, when the models moved from the OpenAI API to Azure OpenAI in this subscription. To pause again, stop both apps (`az functionapp stop` / `az webapp stop`). Nothing else bills while idle.

## State

| Part | State |
| --- | --- |
| Azure resource group `miles-rg` | Deployed. The Functions app `miles-tools-ohzuoo` and the bot web app `miles-bot-ohzuoo` are **running** |
| Models | Microsoft Foundry resource `miles-foundry-ohzuoo` with `gpt-4.1-mini` and `text-embedding-3-small` (Global Standard, pay per token, no key: managed identity) |
| Regions | Southeast Asia for most resources. East Asia for the bot web app (no F1 quota in Southeast Asia) and Azure SQL (Southeast Asia was not accepting new SQL servers) |
| Azure SQL `miles-sql-ohzuoo-eastasia/miles` | Schema and synthetic seed loaded. Free offer; it pauses itself after 60 minutes without queries |
| Azure AI Search `miles-search-ohzuoo` (free) | 14 knowledge chunks indexed |
| Key Vault `miles-kv-ohzuoo` | Holds `bot-client-secret`, `search-api-key`, `tools-key` |
| Azure Bot `miles-bot-ohzuoo` (F0) | Microsoft Teams channel on; single-tenant, pointing at the demo tenant's Miles app |
| Demo tenant | Users Maya, Lena, Arjun and Sam created and licensed. Teams Project Phoenix and Project Unicorn created, each with a Planner plan. All IDs linked in Azure SQL |
| Miles app registration | `Tasks.ReadWrite.All` plus 7 temporary setup permissions, all with admin consent |
| Teams app package | Not uploaded yet. Rebuild it with `scripts/make-app-package.sh <client id> miles-bot-ohzuoo.azurewebsites.net` |

Nothing in this table bills while idle. AI Search, the SQL free offer, F1, F0 and Flex Consumption are free; the models, Key Vault, storage and logs charge per use only.

## To do when resuming

1. **Sign in to Azure**: `az login --use-device-code`, then select the subscription.
2. **Start the apps**:
   ```bash
   az functionapp start -g miles-rg -n miles-tools-ohzuoo
   az webapp start -g miles-rg -n miles-bot-ohzuoo
   ```
3. **Teams app**: upload `miles-teams-app.zip` in the Teams admin center (Teams apps → Manage apps → Upload new app), then add Miles to both teams:
   ```bash
   MASTER=$(az functionapp keys list -g miles-rg -n miles-tools-ohzuoo --query masterKey -o tsv)
   curl -X POST https://miles-tools-ohzuoo.azurewebsites.net/api/setup/install-app -H "x-functions-key: $MASTER"
   ```
4. **Try it** as Maya and as Arjun ([setup.md → Try it](setup.md#try-it)).
5. **Clean up the tenant** ([tenant-setup.md step 5](tenant-setup.md#step-5--before-the-demo)):
   - reset the passwords for Maya, Lena and Arjun;
   - remove the 7 temporary permissions, keeping `Tasks.ReadWrite.All`;
   - check that security defaults are on.
6. **Replace the exposed keys** (both were pasted in a chat):
   - create a new Miles client secret, then delete the old one;
   - revoke the old OpenAI key at platform.openai.com (no longer used; its Key Vault secret is deleted).

   Add the new client secret in Key Vault as a new version of `bot-client-secret`, then restart both apps.

## Notes
- The Azure subscription is a time-limited sandbox. If it has expired, redeploy into a new one:
  `RG=miles-rg LOCATION=southeastasia BOT_LOCATION=eastasia SQL_LOCATION=eastasia BOT_APP_ID=<client id> M365_TENANT_ID=<tenant id> scripts/deploy.sh`
  After the redeploy, add `bot-client-secret` and run `setup/tenant`. It reuses the existing users, but resource names change, so the new hosts must be allowed in the cloud environment.
- A new Claude Code cloud session should use the **MILES** environment. Its allowed hosts already include `management.azure.com`, `graph.microsoft.com` and the five `*-ohzuoo` hosts.
- Demo-tenant admin sign-in from a cloud session is blocked while security defaults are on (AADSTS530035). Tenant changes go through the Miles app identity instead (`setup/tenant`, `setup/install-app`).
