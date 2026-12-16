# Miles

**Intelligence behind every milestone.**

> Planner tracks what to do and when. Miles knows why.

Miles is an AI agent in Microsoft Teams, built on Microsoft Foundry, that links every Microsoft Planner task to the requirements, decisions, prerequisites and risks behind it. The name comes from "milestone".

It is a concept by the **JLKE Shellsoft Team** for the **Asia Frontier AI CoE Hack to Build Wave II**. This repository holds the concept's sources, not a working product. All data in it is synthetic.

## The problem

Project tools track tasks, not the reasons behind them. Requirements, decisions and prerequisites sit in proposals, emails, chats and files, disconnected from the tasks they drive. When a customer asks for a change, the project manager works out its impact by hand, and lessons from past projects are rarely reused.

## What Miles does

1. **Change-impact analysis** (lead feature). A customer email or question becomes a proposed change. Miles matches it to a requirement, the project manager confirms, a trace follows the links, and Miles explains the affected tasks, risks and decisions with sources.
2. **Kickoff with past lessons.** A proposal and bill of materials become linked requirements, prerequisites, risks and Microsoft Planner tasks, plus prerequisites from approved lessons on earlier projects.
3. **Decision capture in channels.** "@Miles, capture the decisions from this channel" creates decision records linked to the tasks they affect.

Miles proposes; people approve. Nothing changes until the project manager taps Approve, and instructions hidden in emails or chats are treated as information, never as commands.

## Architecture

![How Miles works](docs/Miles_System_Overview.png)

| Component | Role |
| --- | --- |
| Microsoft Teams app (Microsoft 365 Agents SDK, Azure Bot Service) | Chat, channels, group chats and @mentions; sends proposal cards and checks each Approve tap |
| Miles agent, built on Microsoft Foundry (Azure OpenAI models) | Understands requests, matches changes to requirements and explains results with sources, calling Miles's tools with the identity of the person asking. It only proposes. |
| Azure AI Search | Knowledge index of each project's SharePoint library and a PMO-approved lessons library, filtered to the asker's projects |
| Azure SQL | Project memory with one Link table; an impact trace is a recursive query over it |
| Azure Functions | Miles tools: each checks the caller's role, and every write needs a recorded approval |
| Azure Logic Apps | Turns project emails into proposed changes |

**Identity:** one Microsoft 365 group per project, a protected Miles account, and a Microsoft Entra app identity with least-privilege Microsoft Graph permissions.

**Roles**

| Role | Can do |
| --- | --- |
| Project manager and deputy | Approve changes, kickoff drafts and decisions |
| Team member | Read-only answers about their own project |
| PMO | Approves lessons before they are shared across projects |
| Admins | Build and publish only, no approvals |
| Guests | No access |

## Targets

These are targets, not measured results:

- An impact view in minutes instead of hours.
- A kickoff in under 30 minutes, plus review.
- About 80% of expected impacts found on a test set of 5 sample changes.

## Who it is for

Any organisation that runs projects on Microsoft 365 and Microsoft Planner. The first focus is IT services and system integrators, then engineering and construction, manufacturing, professional services and the public sector.

## Demo story

Maya, a project manager at Contoso, runs two projects, Phoenix and Unicorn. Arjun is a team member. The concept video (about 2:49) follows a change request on Phoenix, a kickoff on Unicorn that reuses a Phoenix lesson, and decision capture in a channel. All names and data are synthetic.

## Repository contents

| Path | What |
| --- | --- |
| [`MILES_HANDOFF.md`](MILES_HANDOFF.md) | Handoff note: decisions, rules, status and next steps. Read this first. |
| [`docs/setup.md`](docs/setup.md) | How to set up and deploy milestone 1, with the cost table |
| [`docs/resume.md`](docs/resume.md) | Where the build was paused and what to do next |
| [`packages/core/`](packages/core/) | Project memory, impact trace, kickoff drafts, role-checked tools, agent loop, Teams cards |
| [`apps/bot/`](apps/bot/) | Microsoft Teams bot (Microsoft 365 Agents SDK) |
| [`apps/functions/`](apps/functions/) | Miles tools on Azure Functions, plus admin setup endpoints |
| [`infra/`](infra/) | Bicep for all Azure resources, and a budget with alerts |
| [`db/`](db/) | Azure SQL schema, run-once migrations and synthetic seed (`seed/phoenix-unicorn.json` is the source) |
| [`knowledge/`](knowledge/) | Synthetic project documents and approved lessons |
| [`appPackage/`](appPackage/) | Microsoft Teams app manifest template and generic icons |
| [`scripts/`](scripts/) | Bundle, deploy, Teams package, seed generation |
| [`Miles_Blueprint_Form.md`](Miles_Blueprint_Form.md) | Paste-ready text for the portal's Architecture Blueprint step |
| [`diagram/diagram_miles.html`](diagram/diagram_miles.html) | Source of the architecture diagram ([rendered](docs/Miles_System_Overview.png)) |
| [`video-project/`](video-project/) | explainroo source for the concept video |

The concept brief (PDF and DOCX), the video and its captions are kept in the handoff pack, not in this repository.

## Build status

- **Feature 1, change impact:** built, deployed and tested live (10 of 10 end-to-end cases).
- **Feature 2, kickoff with past lessons:** built, deployed and tested live (6 of 6 cases). A project manager asks Miles to kick off a project. Miles drafts requirements, prerequisites, tasks and risks from the proposal and bill of materials, adds prerequisites from approved lessons, and shows them on a card with a tick box per item. On Approve, the records, links and Microsoft Planner tasks are created, and each Planner task says why it exists.
- **Feature 3, decision capture:** built, deployed and tested live (6 of 6 cases), reading a real Project Unicorn channel through the 0.2.0 Teams app's per-team permission. "@Miles, capture the decisions from this channel" makes Miles read the channel (or thread) and propose the decisions people agreed on, linked to the tasks they affect. On Approve, the decision records are created and the affected Planner tasks get the decision added to their notes.
- `npm test` covers the trace, role checks, approval gating, kickoff validation, prompt-injection cases and the bot endpoint. See [docs/resume.md](docs/resume.md) for the current state.
- **Model:** Azure OpenAI (`gpt-4.1-mini`) in a Microsoft Foundry resource, billed per token to the Azure subscription and called with managed identity (no key). `MODEL_PROVIDER=openai` switches to the OpenAI API.

```bash
npm install
npm test
```

## Re-render the video

From `video-project/`:

```bash
export NODE_USE_ENV_PROXY=1   # only needed behind the Claude Code cloud proxy
npx --yes explainroo@0.6.2 doctor --fetch
npx --yes explainroo@0.6.2 voice
npx --yes explainroo@0.6.2 check
npx --yes explainroo@0.6.2 render
```

The voice is Kokoro `af_heart`. The voice and speech-check models download from Hugging Face (`huggingface.co`, `cas-bridge.xethub.hf.co`, `cdn-lfs.hf.co`, `cdn-lfs-us-1.hf.co`, `us.aws.cdn.hf.co`).

## Render the diagram

Open `diagram/diagram_miles.html` in Playwright's Chromium with a 1600×1000 viewport and `deviceScaleFactor: 2`, and take a screenshot. The page loads nothing from the network.

## Cloud sessions

Claude Code cloud sessions for this repository can use the personal **MILES** environment. It allows the Hugging Face hosts above, and its setup script prefetches explainroo and its models.

## Rules for this project

- Synthetic data only.
- No Microsoft logos, icons or altered screenshots.
- Write product names in full (Microsoft Teams, Microsoft Planner, Microsoft Foundry, Azure AI Search, Azure SQL, Azure Functions).
- Use target numbers only, never measured results.
- Refer to the agent as "it".

## Trademarks

Microsoft, Microsoft Teams, Microsoft Planner, Microsoft Foundry, Microsoft 365, SharePoint and Azure are trademarks of the Microsoft group of companies. Miles is an independent concept and is not affiliated with or endorsed by Microsoft.
