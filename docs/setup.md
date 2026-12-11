# Setting up Miles (milestone 1)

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
One app registration is both the bot's identity and the Microsoft Graph identity for Planner writes.
- Name **Miles**, single tenant.
- Add a client secret. Do not paste it anywhere except Key Vault (step 3).
- Microsoft Graph **application** permission: `Tasks.ReadWrite.All`, then grant admin consent.
  (`Sites.Selected` is added later, when Miles reads project SharePoint libraries.)
- Note the **Application (client) ID** and the **Directory (tenant) ID**.

If the Azure subscription is in a different tenant from the Microsoft 365 demo tenant, that is fine: the Azure Bot resource is single-tenant and points at this app and tenant.

### 2. Azure resources and code
```bash
RG=miles-rg LOCATION=<region> BOT_APP_ID=<client id> M365_TENANT_ID=<tenant id> scripts/deploy.sh
```
Pick a region that offers the Azure SQL Database free offer and Flex Consumption (for example `southeastasia` or `eastus`).
Only one free Azure AI Search service is allowed per subscription.

Then the budget (your email is passed here, never stored in the repo):
```bash
az deployment sub create -l <region> -f infra/budget.bicep -p contactEmail=<your email>
```

### 3. Two secrets, added by you in the Azure portal
Key Vault `miles-kv-…` → **Secrets** → **Generate/Import**:
- `openai-api-key`: your OpenAI API key
- `bot-client-secret`: the client secret from step 1

Then re-run `scripts/deploy.sh` once, so it indexes the knowledge documents.

### 4. Microsoft Teams (demo tenant)
- Teams admin center → **Teams apps → Setup policies**: allow uploading custom apps.
- Choose demo users to play **Maya** (PM), **Lena** (deputy), **Arjun** (member) and **Sam** (PMO).
- Create teams **Phoenix** and **Unicorn**, each with a Planner plan (Phoenix: Maya, Lena, Arjun; Unicorn: Maya, Arjun).
- Upload `out/miles-teams-app.zip` (Apps → Manage your apps → Upload an app) and add Miles to both teams.

### 5. Link people and plans to project memory
```bash
curl -X POST "$TOOLS_URL/api/setup/apply" -H "x-functions-key: <master key>" -H "Content-Type: application/json" -d '{
  "identities": { "maya": "<object id>", "lena": "<object id>", "arjun": "<object id>", "sam": "<object id>" },
  "projects": { "PHX": { "groupId": "<group id>", "plannerPlanId": "<plan id>" }, "UNI": { "groupId": "<group id>", "plannerPlanId": "<plan id>" } }
}'
```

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
