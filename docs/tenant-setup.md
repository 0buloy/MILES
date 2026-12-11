# Demo tenant setup (by hand, about 25 minutes)

Do this signed in as the **demo Microsoft 365 tenant's global admin**, in a browser.
You send back only IDs (they are not secrets). **Never send passwords or client secrets** — secrets go straight into Azure Key Vault in Part 4.

All names below are synthetic. Replace `<tenant>` with your tenant's domain, e.g. `contoso.onmicrosoft.com`.

---

## Part 1 – Miles app registration (3 minutes)
Microsoft Entra admin center: <https://entra.microsoft.com>

1. **Identity → Applications → App registrations → + New registration**
   - Name: `Miles`
   - Supported account types: **Accounts in this organizational directory only (Single tenant)**
   - Redirect URI: leave empty → **Register**
2. On the app's **Overview**, copy the **Application (client) ID**. → *send it back*
3. **API permissions → + Add a permission → Microsoft Graph → Application permissions**
   - Search `Tasks.ReadWrite.All`, tick it → **Add permissions**
   - Click **Grant admin consent for …** → **Yes**. The status column turns into a green tick.
4. Do **not** create a client secret yet; that is Part 4, once the Key Vault exists.

## Part 2 – Four demo users (8 minutes)
Microsoft 365 admin center: <https://admin.microsoft.com> → **Users → Active users → Add a user**

| First name | Last name | Display name | Username |
| --- | --- | --- | --- |
| Maya | Chen | Maya Chen | `maya@<tenant>` |
| Lena | Ortiz | Lena Ortiz | `lena@<tenant>` |
| Arjun | Rao | Arjun Rao | `arjun@<tenant>` |
| Sam | Okafor | Sam Okafor | `sam@<tenant>` |

For each user:
- **Password:** your choice; keep them yourself (you will sign in as Maya and Arjun for the demo).
- **Licence:** one that includes **Microsoft Teams** (for example Microsoft 365 E5 or Office 365 E5). If no licence is free, stop and say so.
- Location: your country.

Then in **Entra admin center → Identity → Users → All users**, open each user and copy the **Object ID**. → *send them back*

## Part 3 – Teams for Phoenix and Unicorn (8 minutes)
Teams admin center: <https://admin.teams.microsoft.com>

1. **Teams → Manage teams → + Add**
   - Name `Phoenix`, privacy **Private**, owners **Maya Chen** and **you (admin)**.
   - Open the team → **Members → + Add**: Lena Ortiz, Arjun Rao (members).
2. Again for `Unicorn`: owners Maya Chen and you; member Arjun Rao.
3. A Planner plan for each team: in Microsoft Teams (as admin), open **Phoenix → General → + (Add a tab) → Planner** ("Tasks by Planner and To Do") → **Create a new plan** named `Phoenix plan`. Same for Unicorn (`Unicorn plan`).
4. Group IDs: **Entra admin center → Identity → Groups → All groups** → open Phoenix, then Unicorn → copy each **Object ID**. → *send them back*
   (Plan IDs are not needed: Miles finds each group's plan itself.)
5. Allow custom apps: Teams admin center → **Teams apps → Setup policies → Global (Org-wide default)** → **Upload custom apps: On** → Save.

## Part 4 – Secrets into Key Vault (after Claude deploys Azure)
Two secrets, pasted by you, never sent in chat:
1. Entra admin center → App registrations → **Miles → Certificates & secrets → + New client secret** (180 days). Copy the **Value** (shown once).
2. Azure portal (your Azure account) → Key Vault `miles-kv-…` → **Objects → Secrets → + Generate/Import**:
   - Name `bot-client-secret`, value: the client secret from step 1
   - Name `openai-api-key`, value: your OpenAI API key

## What to send back
```
App (client) ID: <guid>
Maya object ID:  <guid>
Lena object ID:  <guid>
Arjun object ID: <guid>
Sam object ID:   <guid>
Phoenix group ID: <guid>
Unicorn group ID: <guid>
```
