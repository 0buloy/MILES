# Live end-to-end tests

These run the real bot code against the live model and the live Miles tools (Azure Functions, Azure SQL, AI Search and Microsoft Planner), as the demo users. A fake Bot Service connector stands in for Teams, so Teams card rendering and Bot Service sign-in are not covered.

| File | Cases | Changes demo data? |
| --- | --- | --- |
| `change-impact.mts` | 1–10 on Project Phoenix | Case 1 stores a pending change request; case 5 approves it and adds a Planner task to Phoenix. Skip case 5 with `ONLY=1,2,3,4,6,7,8,9,10` |
| `kickoff.mts` | K1–K6 on Project Unicorn | Yes: start with Unicorn empty and reset it afterwards |
| `decisions.mts` | D0–D6 in Unicorn's Decision demo channel | Yes: start with Unicorn empty and reset it afterwards |

## Before you run
1. Start both apps (`az functionapp start` / `az webapp start`, see [docs/resume.md](../../docs/resume.md)).
2. Give your own account **Cognitive Services OpenAI User** on the Foundry resource; key access is off. Remove it afterwards:
   ```bash
   ME=$(az ad signed-in-user show --query id -o tsv)
   SCOPE=$(az cognitiveservices account show -g miles-rg -n miles-foundry-ohzuoo --query id -o tsv)
   az role assignment create --assignee-object-id $ME --assignee-principal-type User --role "Cognitive Services OpenAI User" --scope $SCOPE
   ```
3. Run `npm run build`. The bot code loads `@miles/core` from `packages/core/dist`, so a live run tests the last build; the harness refuses to start when the source is newer.
4. For kickoff and decisions, reset Unicorn: `POST /api/setup/reset-kickoff` with `{"projectId":"UNI"}` and the master key.

## Run
The demo users' and the demo channel's IDs stay out of this public repo. They are in Key Vault as `e2e-ids`.
```bash
export MILES_E2E_IDS=$(az keyvault secret show --vault-name miles-kv-ohzuoo -n e2e-ids --query value -o tsv)
export TOOLS_KEY=$(az keyvault secret show --vault-name miles-kv-ohzuoo -n tools-key --query value -o tsv)
export TOOLS_URL=https://miles-tools-ohzuoo.azurewebsites.net MODEL_PROVIDER=azure MODEL_ENDPOINT=https://miles-foundry-ohzuoo.openai.azure.com MODEL_NAME=gpt-4.1-mini
NODE_USE_ENV_PROXY=1 npx tsx e2e/live/decisions.mts > decisions.log 2>&1; sed -n '/SUMMARY/,$p' decisions.log
```
`NODE_USE_ENV_PROXY=1` is only needed behind the Claude Code cloud proxy. A run takes 5 to 15 minutes. The model's answers vary between runs, so read the logged answers as well as the PASS/FAIL lines.

`e2e-ids` holds `{"users":{"maya","lena","arjun","sam"}: Microsoft Entra object IDs, "unicorn":{"teamGroupId","channelId"}}`. After a redeploy or a new demo channel, update it.
