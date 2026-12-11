# Where we left off (paused 2026-12-11)

Miles milestone 1 is deployed and **paused**. Nothing was deleted. The two apps are stopped, so nothing runs or bills. Resuming takes a few minutes.

## State

| Part | State |
| --- | --- |
| Azure resource group `miles-rg` | Deployed. The Functions app `miles-tools-ohzuoo` and the bot web app `miles-bot-ohzuoo` are **stopped** |
| Regions | Southeast Asia for most resources. East Asia for the bot web app (no F1 quota in Southeast Asia) and Azure SQL (Southeast Asia was not accepting new SQL servers) |
| Azure SQL `miles-sql-ohzuoo-eastasia/miles` | Schema and synthetic seed loaded. Free offer; it pauses itself after 60 minutes without queries |
| Azure AI Search `miles-search-ohzuoo` (free) | Created, **knowledge not indexed yet** |
| Key Vault `miles-kv-ohzuoo` | Holds `bot-client-secret`, `openai-api-key`, `search-api-key`, `tools-key` |
| Azure Bot `miles-bot-ohzuoo` (F0) | Microsoft Teams channel on; single-tenant, pointing at the demo tenant's Miles app |
| Demo tenant | Users Maya, Lena, Arjun and Sam created and licensed. Teams Project Phoenix and Project Unicorn created, each with a Planner plan. All IDs linked in Azure SQL |
| Miles app registration | `Tasks.ReadWrite.All` plus 7 temporary setup permissions, all with admin consent |
| Teams app package | Not uploaded yet. Rebuild it with `scripts/make-app-package.sh <client id> miles-bot-ohzuoo.azurewebsites.net` |

Nothing in this table bills while paused. AI Search, the SQL free offer, F1, F0 and Flex Consumption cost nothing when idle. Key Vault, storage and logs charge per use, and nothing uses them while the apps are stopped.

## To do when resuming

1. **Sign in to Azure**: `az login --use-device-code`, then select the subscription.
2. **Start the apps**:
   ```bash
   az functionapp start -g miles-rg -n miles-tools-ohzuoo
   az webapp start -g miles-rg -n miles-bot-ohzuoo
   ```
3. **OpenAI credits**: the account had none (`429 You have no credits remaining`). Add credits, then index the knowledge (expect `indexed: 14`):
   ```bash
   MASTER=$(az functionapp keys list -g miles-rg -n miles-tools-ohzuoo --query masterKey -o tsv)
   curl -X POST https://miles-tools-ohzuoo.azurewebsites.net/api/setup/index -H "x-functions-key: $MASTER"
   ```
4. **Teams app**: upload `miles-teams-app.zip` in the Teams admin center (Teams apps → Manage apps → Upload new app), then add Miles to both teams:
   ```bash
   curl -X POST https://miles-tools-ohzuoo.azurewebsites.net/api/setup/install-app -H "x-functions-key: $MASTER"
   ```
5. **Try it** as Maya and as Arjun ([setup.md → Try it](setup.md#try-it)).
6. **Clean up the tenant** ([tenant-setup.md step 5](tenant-setup.md#step-5--before-the-demo)):
   - reset the passwords for Maya, Lena and Arjun;
   - remove the 7 temporary permissions, keeping `Tasks.ReadWrite.All`;
   - check that security defaults are on.
7. **Replace both keys**, because they were exposed in a chat:
   - create a new Miles client secret, then delete the old one;
   - create a new OpenAI key, then revoke the old one.

   Add each new value in Key Vault as a new version of the same secret name, then restart both apps.

## Notes
- The Azure subscription is a time-limited sandbox. If it has expired, redeploy into a new one:
  `RG=miles-rg LOCATION=southeastasia BOT_LOCATION=eastasia SQL_LOCATION=eastasia BOT_APP_ID=<client id> M365_TENANT_ID=<tenant id> scripts/deploy.sh`
  After the redeploy, add the two secrets and run `setup/tenant`. It reuses the existing users, but resource names change, so the new hosts must be allowed in the cloud environment.
- A new Claude Code cloud session should use the **MILES** environment. Its allowed hosts already include `management.azure.com`, `graph.microsoft.com` and the five `*-ohzuoo` hosts.
- Demo-tenant admin sign-in from a cloud session is blocked while security defaults are on (AADSTS530035). Tenant changes go through the Miles app identity instead (`setup/tenant`, `setup/install-app`).
