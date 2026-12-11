# Miles – Architecture Blueprint (paste-ready)

Copy each block into the matching field on the Hack Journey "Architecture Blueprint" page.
Source: brief v0.6 (Microsoft Foundry design). Numbers are targets, not measured results.

## Idea name

```
Miles – Intelligence behind every milestone
```

## Target Industry

```
Cross-industry: any organisation that runs projects on Microsoft 365 and Planner. First focus: IT services and system integrators; next: engineering and construction, manufacturing, professional services and public-sector programmes.
```

## Business Usecase

```
Project tools track tasks, not the reasons behind them. Requirements, decisions and prerequisites sit in proposals, emails, chats and files, disconnected from the Planner tasks they drive. When a customer asks for a change, the project manager works out its impact by hand, which can take hours, and lessons from past projects are rarely reused, so the same issues come back. Project managers running several projects at once, each with its own team and distribution list, feel this most. The same gap exists wherever teams deliver projects for customers or internal stakeholders: an engineering firm handling a design change, a manufacturer upgrading a production line, a consultancy changing scope, or a public agency running a rollout programme.
```

## Business Impact

```
Miles is an AI agent in Microsoft Teams, built on Microsoft Foundry, that links every Planner task to the requirements, decisions, prerequisites and risks behind it.

1. Change impact: a customer email or question becomes a proposed change. Miles matches it to a requirement, the project manager confirms, a trace follows the links, and Miles explains the affected tasks, risks and decisions with sources.
2. Kickoff with past lessons: a proposal and bill of materials become linked requirements, prerequisites, risks and Planner tasks, plus prerequisites from approved lessons on earlier projects.
3. Decision capture: "@Miles, capture the decisions from this channel" creates decision records linked to tasks.

Nothing changes until the project manager approves; team members get read-only answers, and instructions hidden in emails are ignored.

Miles is industry-neutral: its data model (requirements, decisions, prerequisites, risks, lessons and the links between them) fits any project. Lessons are already tagged by product, phase and issue type, and can carry an industry tag too.

Targets: an impact view in minutes instead of hours; kickoff in under 30 minutes plus review; about 80% of expected impacts found on a test set of 5 sample changes; fewer repeated issues through reused lessons.
```

## Architecture / Tech Specification

```
Components
- Teams app (Microsoft 365 Agents SDK, Azure Bot Service): 1:1 chat, project channels and group chats (responds when @mentioned). Reads the asker's Entra ID from Teams, sends proposal adaptive cards and checks each Approve tap.
- Microsoft Foundry Agent Service agent (deployed model): understands requests, matches changes to requirements and explains results with sources. It only proposes; it cannot approve and is never trusted to say who is asking.
- Azure AI Search (Foundry IQ knowledge base): indexes each project's SharePoint library and a PMO-approved lessons library tagged by product, phase and issue type. Every query is filtered to the asker's projects.
- Azure SQL Database (project memory): Project, Project Roles, Requirement, Decision, Task (Planner ID only), Risk, Lesson and ChangeRequest (impact, status, approver = audit trail), plus one Link table (from, to, type). An impact trace is one recursive query over the Link table.
- Azure Functions (Miles tools): trace links, read and write records, create Planner tasks through Microsoft Graph. Every tool checks the caller's role first, and every write needs a recorded approval.
- Azure Logic Apps: watches the Miles mailbox and turns project emails into proposed changes. Emails and chat are treated as information, never as instructions.

Tenancy and identity
- One Microsoft 365 group per project, backing its Team, Planner plan, SharePoint site and group mailbox.
- A dedicated, protected Miles account (MFA, Conditional Access) owns the project groups and receives group email.
- The Azure service uses its own Entra app identity with least-privilege Microsoft Graph permissions (Planner tasks, Sites.Selected). Secrets are kept in Azure Key Vault.

Boundaries and roles
- Project manager and deputy: approve changes, kickoff drafts and decisions for their projects.
- Team member: read-only answers about their own project.
- PMO / delivery lead: approves lessons before they are shared across projects.
- Admins: build and publish; no approvals. No guest or customer access.

Monitoring and testing
- Foundry tracing and Application Insights log every answer and tool call.
- Foundry evaluations score the 5-change test set (items found, missed and wrong).
```

## Architecture & Design Documents (upload)

Files are in `/home/user/blueprint-uploads/`:

| File | What it is |
| --- | --- |
| Miles_Idea_Concept_v0.7.pdf | The concept brief, v0.7 (8 pages) |
| Miles_System_Overview_v0.6.png | Architecture diagram ("How Miles works") |
| Miles_Concept_Demo.mp4 | Concept demo video, 2:49, 17 MB |

## Why it travels (for the pitch, not the form)

- **Same tools everywhere.** Miles runs on Microsoft Teams, Planner and SharePoint, which teams in every industry already use.
- **Universal problem.** Every project has requirements, decisions, change requests and lessons; only the vocabulary changes.
- **Industry is a tag, not a rebuild.** A new industry needs its own lessons library and sample prerequisites, not a new agent.
