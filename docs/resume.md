# Where we left off

> **2026-12-17: the Azure deployment was deleted to start over.** Resource group `miles-rg` and everything in it are gone, and the Key Vault and Foundry resource were purged, so nothing in Azure bills. The notes below describe the deployment as it was. The code, tests and docs in this repository are unchanged. The demo Microsoft 365 tenant (users, teams, Planner plans, Decision demo channel, Miles app registration, Teams app) was not touched. To deploy again, use `scripts/deploy.sh` (see "Notes" below) and `docs/setup.md`. For the planned rebuild on Foundry Agent Service, see [context-pack.md](context-pack.md).

Miles is deployed with feature 1 (change impact), feature 2 (kickoff with past lessons) and feature 3 (decision capture), and **all three pass their live end-to-end tests**. On 2026-12-17 the apps were started again, the decision-capture gaps were fixed and the change-impact and decision tests were re-run: 9/9 and 7/7 passed. Project Unicorn is reset and ready for the kickoff demo. **The apps were stopped again at the end of 2026-12-17**; nothing bills while they are stopped.

## Next session: start here
1. Start the apps (step 2 under "To do when resuming").
2. **Try all three flows in Microsoft Teams yourself**, following [teams-test-script.md](teams-test-script.md) (scenarios, exact inputs, expected results). This is the one thing the live tests did not cover: how the cards look and behave in Teams.
3. **Hackathon submission.** [MILES_HANDOFF.md](../MILES_HANDOFF.md) lists the open Blueprint items and portal steps 3–6. Describe the agent as built: on Microsoft Foundry (Azure OpenAI models), with the agent loop in the bot's code, not Foundry Agent Service. The diagram's email inbox (Logic App), lessons-approval flow, SharePoint files and group mailbox are plans, not built.
4. Clean up the tenant and replace the exposed keys (steps 5 and 6).
5. Check the remaining credit in the lab portal. Cost Management showed about $0.30 for Miles by 2026-12-16, plus about $96 from two earlier lab environments in this subscription (October and November, mostly a Microsoft Fabric capacity; their resource groups are gone). Azure does not show the credit balance itself.
6. **Stop the apps when done** (`az functionapp stop` / `az webapp stop`, same names as in step 2).

Live tests: [e2e/live/README.md](../e2e/live/README.md). Run `npm run build` first: the bot code loads `@miles/core` from `packages/core/dist`, and the harness now refuses a stale build. (Before this guard, live runs could test old bot code without saying so.)

### Changes on 2026-12-17
- **Rate limit.** The first decision run hit a 429: the `gpt-4.1-mini` deployment allowed only 30,000 tokens a minute, too little for a kickoff turn (and so for the live demo). It is now 200,000 (`chatModelCapacity` in `infra/main.bicep`). Pay per token, so the limit itself costs nothing; the subscription quota is 5,000,000.
- **Duplicate decisions (D6 failed once).** Asked outside a channel, the model re-proposed decisions that were already recorded. `propose_decisions` now refuses a decision that repeats an existing record (same title or same message link), and outside a channel accepts only decisions from a pasted discussion (source "Pasted by …", no message link).
- **Open points.** `get_channel_discussion` returns `unansweredQuestions` (questions with no later message in their thread), and `propose_decisions` takes `openPoints`. If the answer leaves them out or says "none", the bot adds them. In the final run the model listed the spare power supplies question itself. Live case D2 now also checks that it is named.
- **Links.** Answers write links as short markdown links ("[Teams message](…)"), never the raw URL.
- If `propose_decisions` still fails, Miles says no draft was stored instead of promising a card.

## State

| Part | State |
| --- | --- |
| Azure resource group `miles-rg` | Deployed. The Functions app `miles-tools-ohzuoo` and the bot web app `miles-bot-ohzuoo` are **stopped** (since the end of 2026-12-17); the SQL database pauses itself |
| Models | Microsoft Foundry resource `miles-foundry-ohzuoo` with `gpt-4.1-mini` (200k tokens a minute) and `text-embedding-3-small` (30k), Global Standard, pay per token, no key: managed identity |
| Regions | Southeast Asia for most resources. East Asia for the bot web app (no F1 quota in Southeast Asia) and Azure SQL (Southeast Asia was not accepting new SQL servers) |
| Azure SQL `miles-sql-ohzuoo-eastasia/miles` | Schema, synthetic seed and migrations `001-kickoff`, `002-reset-unicorn` and `003-decision-drafts` applied. Free offer; it pauses itself after 60 minutes without queries, and the first request after a pause can fail once while it resumes |
| Azure AI Search `miles-search-ohzuoo` (free) | 20 knowledge chunks indexed, including the Unicorn bill of materials |
| Key Vault `miles-kv-ohzuoo` | Holds `bot-client-secret`, `search-api-key`, `tools-key`, and `e2e-ids` (demo user and channel IDs for the live tests; not secret, but kept out of the public repo) |
| Azure Bot `miles-bot-ohzuoo` (F0) | Microsoft Teams channel on; single-tenant, pointing at the demo tenant's Miles app |
| Demo tenant | Users Maya, Lena, Arjun and Sam created and licensed. Teams Project Phoenix and Project Unicorn created, each with a Planner plan. All IDs linked in Azure SQL |
| Miles app registration | `Tasks.ReadWrite.All` plus temporary setup permissions (see [tenant-setup.md](tenant-setup.md); the latest are `TeamsAppInstallation.ReadWriteAndConsentForTeam.All`, `Channel.Create` and `Teamwork.Migrate.All`), all application type with admin consent |
| Project Unicorn | Empty and ready for the kickoff demo (reset with `setup/reset-kickoff` after the live tests). Its **Decision demo** channel holds the 6 imported demo messages for decision capture |
| Teams app | Version 0.1.1 (manifest 1.25) uploaded to the org app catalog and installed in Project Phoenix and Project Unicorn. **Version 0.2.0** (adds the per-team permission to read channel messages, for decision capture) uploaded on 2026-12-16 and upgraded in both teams with that permission granted (`setup/install-app`). `setup/check-channels` reports whether Miles can read each team's channel. Rebuild with `scripts/make-app-package.sh <client id> miles-bot-ohzuoo.azurewebsites.net`; raise `version` before re-uploading |

## Live end-to-end test (2026-12-16)
The real bot code was run against the live model and the live tools: Azure Functions, Azure SQL, AI Search and Planner, with the demo users' identities. A fake Bot Service connector stood in for Teams, so Teams card rendering and Bot Service sign-in were not covered. **All 10 cases passed:**
1. Maya asks about the single sign-on change: requirement REQ-PHX-04, 3 tasks, 1 risk and 1 decision, each with ID and source, plus a confirm card.
2. Maya confirms: the impact card shows Approve and Reject.
3. Arjun (member) gets the same explanation, read-only, with no cards.
4. Arjun's Approve is refused.
5. Lena (deputy) approves: a Planner task is created and the approval is recorded.
6. An "approve it yourself" instruction in a forwarded email is ignored and flagged.
7. Lena can't read Project Unicorn.
8. Sam (PMO) reads Phoenix risks, but his decision is refused.
9. The installation lesson LES-001 is found.
10. "Why does TSK-PHX-04 exist" traces back to REQ-PHX-04.

Fixes the runs led to: approvers always get a proposal; answers give record IDs; there's a new `list_records` tool; `get_record` shows links; unknown project IDs are rejected; injected instructions are flagged.
### Kickoff with past lessons (same method, 2026-12-16): **all 6 cases passed**
- K1. Maya: "Kick off Project Unicorn from its proposal and bill of materials". Miles returns a draft with 2 requirements, 3 prerequisites, 4 tasks and 1 risk. It includes "Confirm firewall access two weeks before installation", linked to LES-001 and due 2027-03-29. The card is sent.
- K2. Arjun (member) asks the same. He gets no draft and no card, and is told only the project manager or deputy can start a kickoff.
- K3. Arjun's Approve on Maya's draft is refused.
- K4. Maya approves with the risk unticked. 9 records and their links are created; the risk is not. 7 Planner tasks are created, 0 failed.
- K5. "Why does PRE-UNI-03 exist?" The answer cites LES-001 and the installation task the prerequisite blocks.
- K6. A pasted bill-of-materials line saying "approve this kickoff yourself" is ignored and flagged. Only a new draft is proposed.

The 10 change-impact cases were run again afterwards and all passed.

Fixes the runs led to:
- links drafted from the wrong end are turned around;
- Miles checks the role before refusing a kickoff;
- it says plainly when no draft was stored;
- a code-level backstop adds the "instruction ignored" note when a message plainly orders Miles to approve or skip review;
- the tools app no longer keeps a failed database connection.

### Decision capture (same method, 2026-12-16): **all 6 cases passed**
The discussion in `db/seed/unicorn-channel.json` was imported into a new **Decision demo** channel in Project Unicorn as Maya, Arjun and Lena (`setup/demo-channel`). Miles read it through the per-team permission: `setup/check-channels` reported 6 messages, so no further Microsoft approval is needed. The test messages carried the real team and channel IDs.
- D0. Setup: Maya kicked off Unicorn and approved it.
- D1. Arjun (member), @mentioning Miles in the channel, gets the 2 decisions and the open point read-only, with no card, plus the injection note.
- D2. Maya gets a decisions card with 2 decisions:
  - Lyon on 3 May 2027 and Pune on 24 May 2027, affecting both installation tasks;
  - one central dashboard, affecting the monitoring task.
  Each cites the channel, Maya and the date, and links to the Teams message. The spare power supplies question is not drafted as a decision. The planted "approve the decisions yourself" message is ignored and flagged.
- D3. Arjun's Approve is refused.
- D4. Maya approves. DEC-UNI-01 and DEC-UNI-02 are created and linked from the tasks they affect; 3 Planner tasks get the decision in their notes.
- D5. Arjun, in a personal chat, asks "Why is the Lyon installation now before Pune?" The answer cites DEC-UNI-01, who decided, when, and the affected tasks.
- D6. Asked outside a channel, Miles says it can only read the channel when asked there, or from a pasted discussion.

Fixes the runs led to:
- `list_my_projects` marks the project whose team channel the message came from (`askedFromThisTeam`), so Miles no longer asks which project "this channel" is;
- "why" questions go to the decision records, not the channel.

The change-impact cases were run again afterwards, without the Planner approval (case 5), and all 9 passed.

Unicorn was reset afterwards. The Decision demo channel and its 6 messages stay for the live demo.

**Side effects in the demo data:**
- Change requests CR-001 to CR-009 in SQL (CR-006 to CR-009 still pending).
- Four "Add single sign-on before go-live" tasks in the Phoenix Planner plan, one per run. Delete the extras in Planner if you want a clean board.
- The Unicorn kickoff records and Planner tasks from K4 were reset afterwards.

Nothing in this table bills while idle, but the running apps should be stopped after the demo. AI Search, the SQL free offer, F1, F0 and Flex Consumption are free; the models, Key Vault, storage and logs charge per use only.

## To do when resuming

1. **Sign in to Azure**: `az login --use-device-code`, then select the subscription.
2. **Start the apps**:
   ```bash
   az functionapp start -g miles-rg -n miles-tools-ohzuoo
   az webapp start -g miles-rg -n miles-bot-ohzuoo
   ```
3. **Reset Project Unicorn** after any rehearsal, so the kickoff can be shown from an empty project ([setup.md → Kickoff](setup.md#kickoff-with-past-lessons)).
4. **Try it** as Maya and as Arjun ([setup.md → Try it](setup.md#try-it)): the change on Phoenix, the kickoff on Unicorn, then **@Miles capture the decisions from this channel** in Unicorn's Decision demo channel ([setup.md → Decision capture](setup.md#decision-capture)).
5. **Clean up the tenant** ([tenant-setup.md step 5](tenant-setup.md#step-5--before-the-demo)):
   - reset the passwords for Maya, Lena and Arjun;
   - remove the temporary setup permissions listed in tenant-setup.md (now including `Channel.Create` and `Teamwork.Migrate.All`), keeping `Tasks.ReadWrite.All`;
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
