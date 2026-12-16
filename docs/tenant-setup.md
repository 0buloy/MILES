# Demo tenant setup (about 10 minutes of clicks)

Most of the demo tenant is set up by Miles itself. An admin-only Azure Functions endpoint (`setup/tenant`) signs in **as the Miles app**, using client credentials with no user, so security defaults do not block it. It then:

- creates the four synthetic users and licenses them;
- creates the Phoenix and Unicorn teams, with a Planner plan for each;
- records every ID in Azure SQL.

The code is in [`packages/core/src/tenantSetup.ts`](../packages/core/src/tenantSetup.ts).

You do only what Microsoft requires a human admin to do. Send back **IDs only**. **Never send passwords or client secrets**: secrets go straight into Azure Key Vault.

---

## Step 1 – Miles app registration ✅
Microsoft Entra admin center → **Identity → Applications → App registrations → + New registration**. Name it `Miles`, choose **Single tenant**, and leave the redirect URI empty.

→ *Send back the **Application (client) ID** from the app's Overview page.*

## Step 2 – Permissions and admin consent (3 minutes)
App registrations → **Miles → API permissions → + Add a permission → Microsoft Graph → Application permissions**. Tick all of these, then click **Add permissions**:

| Permission | Why | Keep? |
| --- | --- | --- |
| `Tasks.ReadWrite.All` | Miles creates Planner tasks after a project manager approves | **Keep** |
| `User.ReadWrite.All` | Create the four demo users and assign their licences | Remove after setup |
| `LicenseAssignment.Read.All` | Find a licence that includes Microsoft Teams | Remove after setup |
| `Organization.Read.All` | Read the tenant's domain and country | Remove after setup |
| `Team.Create` | Create the Phoenix and Unicorn teams | Remove after setup |
| `TeamMember.ReadWriteNonOwnerRole.All` | Add Lena and Arjun to the teams | Remove after setup |
| `AppCatalog.Read.All` | Find the uploaded Miles app | Remove after setup |
| `TeamsAppInstallation.ReadWriteForTeam.All` | Add Miles to the two teams (the "Self" variant is refused: Teams does not link the uploaded app to the Miles app registration) | Remove after setup |
| `TeamsAppInstallation.ReadWriteAndConsentForTeam.All` | Upgrade Miles in the two teams and grant the team-scoped permission to read channel messages (decision capture, app 0.2.0) | Remove after setup |
| `Channel.Create` | Create the "Decision demo" channel in Project Unicorn (`setup/demo-channel`) | Remove after setup |
| `Teamwork.Migrate.All` | Switch that channel to import mode and import the synthetic discussion as Maya, Arjun and Lena with their original dates (`setup/demo-channel`) | Remove after setup |

Click **Grant admin consent for …** → **Yes**. Every row should now show a green tick.

## Step 3 – Secrets into Key Vault (after Azure is deployed)
1. App registrations → **Miles → Certificates & secrets → + New client secret** (180 days). Copy the **Value**; it is shown only once.
2. In the Azure portal, signed in with your Azure account, open Key Vault `miles-kv-…` → **Objects → Secrets → + Generate/Import** and add:
   - `bot-client-secret` = the client secret value
   - `openai-api-key` = your OpenAI API key

   If the portal says you are not authorized to view secrets, give your own account the **Key Vault Secrets Officer** role on that vault (Access control (IAM) → Add role assignment).

Then setup runs `setup/tenant`, which creates these users:

| User | Username | Role in Miles | Team |
| --- | --- | --- | --- |
| Maya Chen | `maya@<tenant>` | Project manager, Phoenix and Unicorn | Owner of both |
| Lena Ortiz | `lena@<tenant>` | Deputy, Phoenix | Member of Phoenix |
| Arjun Rao | `arjun@<tenant>` | Member, Phoenix and Unicorn | Member of both |
| Sam Okafor | `sam@<tenant>` | PMO (reads everything) | None |

Passwords are random and are never shown or stored. Each user must change their password at first sign-in.

## Step 4 – Upload the Teams app (2 minutes)
Microsoft Graph does not let an app identity publish to the app catalog, so this step is yours:
1. Teams admin center → **Teams apps → Manage apps → Actions → Upload new app**, then choose `miles-teams-app.zip` (Claude sends it to you).
2. Teams admin center → **Teams apps → Setup policies → Global (Org-wide default)**: set **Upload custom apps** to **On** and save. You only need this if your organization blocks custom apps. The change can take a few hours to apply.

Then setup runs `setup/install-app`, which adds Miles to both teams.

## Step 5 – Before the demo
1. Microsoft 365 admin center → **Users → Active users**: open Maya, Lena and Arjun in turn and choose **Reset password**. Keep the passwords yourself.
2. App registrations → Miles → API permissions: **remove** every permission marked "Remove after setup" above (⋯ → Remove permission). Then click **Grant admin consent** again. Only `Tasks.ReadWrite.All` stays.

## If something stops
- **"No licence that includes Microsoft Teams has N free seat(s)"**: free some seats or add a trial licence in the Microsoft 365 admin center, then run setup again.
- **`pending` in the result**: a new team takes a few minutes to reach Planner. Run `setup/tenant` again later. It continues where it stopped and creates nothing twice.
- **403 from Microsoft Graph**: one of the permissions in Step 2 is missing admin consent.
