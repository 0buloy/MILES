# Setting up Miles (milestone 1)

> Paused mid-deployment: see [resume.md](resume.md) for the current state and next steps.

Milestone 1 is the **change-impact** feature end to end in Microsoft Teams, on synthetic Phoenix and Unicorn data.

## What runs where

| Piece | Azure service | Tier | Estimated cost/month |
| --- | --- | --- | --- |
| Teams bot (`apps/bot`) | App Service, Linux | F1 (free) | $0 |
| Miles tools (`apps/functions`) | Azure Functions | Flex Consumption | ~$0 (free grant) |
| Project memory | Azure SQL Database | Free offer, auto-pause | $0 |
| Knowledge search | Azure AI Search | Free | $0 |
| Bot registration | Azure Bot Service + Teams channel | F0 | $0 |
| Secrets | Key Vault | Standard | cents |
| Monitoring | Application Insights / Log Analytics | 0.5 GB/day cap | ~$0 |
| Model | OpenAI API (`gpt-4.1-mini`, `text-embedding-3-small`) | pay per token | billed by OpenAI, not Azure |

These are estimates for demo use. `infra/budget.bicep` adds email alerts at about $50, $100 and $140.

## Order of steps

### 1. Microsoft Entra app registration (Microsoft 365 demo tenant)
One app registration is the bot's identity, the Microsoft Graph identity for Planner writes and, for a few minutes, the identity that sets up the demo tenant.
Follow [tenant-setup.md](tenant-setup.md) steps 1–2: register **Miles** (single tenant), add the Microsoft Graph application permissions and grant admin consent.
Note the **Application (client) ID** and the **Directory (tenant) ID**.

If the Azure subscription is in a different tenant from the Microsoft 365 demo tenant, that is fine: the Azure Bot resource is single-tenant and points at this app and tenant.

### 2. Azure resources and code
```bash
RG=miles-rg LOCATION=<region> BOT_APP_ID=<client id> M365_TENANT_ID=<tenant id> scripts/deploy.sh
```
Pick a region that offers the Azure SQL Database free offer and Flex Consumption (for example `southeastasia` or `eastus`).
Only one free Azure AI Search service is allowed per subscription.
If deployment fails with `SubscriptionIsOverQuotaForSku` for F1, add `BOT_LOCATION=<region with F1 quota>` (for example `eastasia`) to host only the bot there, or `BOT_PLAN_SKU=B1` (about $13/month).

Then the budget (your email is passed here, never stored in the repo):
```bash
az deployment sub create -l <region> -f infra/budget.bicep -p contactEmail=<your email>
```

### 3. Two secrets, added by you in the Azure portal
Key Vault `miles-kv-…` → **Secrets** → **Generate/Import**:
- `openai-api-key`: your OpenAI API key
- `bot-client-secret`: a client secret of the Miles app registration

Then re-run `scripts/deploy.sh` once, so it indexes the knowledge documents.

### 4. Demo tenant: users, teams, plans
With the Functions app's master key (`az functionapp keys list`, never printed or committed):
```bash
curl -X POST "$TOOLS_URL/api/setup/tenant" -H "x-functions-key: $MASTER"
```
This creates Maya, Lena, Arjun and Sam, licenses them for Microsoft Teams, creates the Phoenix and Unicorn teams with a Planner plan each, and records the IDs in Azure SQL. If the result lists `pending` steps, run it again a few minutes later.

### 5. Microsoft Teams app
- Upload `out/miles-teams-app.zip` in the Teams admin center (Teams apps → Manage apps → Upload new app).
- Add Miles to both teams:
```bash
curl -X POST "$TOOLS_URL/api/setup/install-app" -H "x-functions-key: $MASTER"
```
- Reset the demo users' passwords and remove the temporary permissions ([tenant-setup.md](tenant-setup.md) step 5).

`setup/apply` still exists to link existing users and teams by hand instead (body: `identities` alias → object ID, `projects` ID → `groupId`/`plannerPlanId`).

## Try it
As Maya, in a chat with Miles:
> Contoso emailed phoenix@contoso.example: "Please add single sign-on before go-live." What does it affect?

Expected: Miles matches **REQ-PHX-04**, explains 3 tasks, 1 risk and 1 earlier decision with sources, and sends a card. Confirm the requirement, then **Approve**: a Planner task is created and the approval is recorded. As Arjun, the same question gets the same answer with no Approve button.

## Run locally (no Azure)
```bash
npm install
npm test
MILES_DATA=memory MODEL_API_KEY=<key> npm run dev -w @miles/bot
```

## Known limits of milestone 1
- The bot calls the tools with a function key. Moving to the bot's managed identity (Microsoft Entra auth on the Functions app) is planned.
- The tools app's managed identity is the Azure SQL Microsoft Entra admin, so the database can be set up without a SQL client. Later: a contained user with read/write only, and a group as admin.
- Conversation state is kept in memory, so it resets when the bot restarts. F1 also has cold starts; switch the plan to B1 (about $13/month) for demo day if they get in the way.
- With the OpenAI API, the agent loop runs in the bot's code rather than in Microsoft Foundry Agent Service. Setting `MODEL_PROVIDER=azure` and `MODEL_ENDPOINT` points the same code at a Microsoft Foundry deployment.
