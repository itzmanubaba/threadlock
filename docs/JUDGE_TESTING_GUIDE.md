# ThreadLock live tenant setup and verification

ThreadLock evaluates actual Jira records and user-provided BOM values. It includes no runtime demo seeder, fake data, or what-if simulator. Use only data approved for the Jira site and project where the app is installed. For evaluation, create a separate demo project and label its records as samples.

## What this checkout can and cannot do

The source implements a Jira control tower, issue panel, project-scoped BOM catalog, ECO state on Jira issues, deterministic release analysis, role-gated hash-chained sign-offs, a Jira workflow validator, and optional Confluence, Teamwork Graph, Rovo, and Forge MCP modules.

The manifest holds a registered Forge app ID, but this checkout includes no Jira site. See the evaluation notes in `DEVPOST_SUBMISSION.md` for what has been tested live. An Atlassian account and Jira Cloud site must be created by the tenant owner. Forge registration/deployment, project permissions, approval groups, workflow attachment, and optional products must be configured on that site. The app cannot create an Atlassian account or claim that tenant setup is complete.

## Build and install

Use Node.js 22.x:

```sh
npm ci
npm run typecheck
npm test
npm run build
npx forge login
npx forge deploy
npx forge install --product jira
npx forge install --product confluence
```

Follow the Forge CLI prompts for the environment and site, and approve the declared scopes. Open the target Jira project's **ThreadLock ECO Control Tower** page. If you do not own the registered app, run `npx forge register` before deploying to create your own copy.

## Configure approvals and the workflow

Create these Jira groups and grant membership only according to the organization's authorization policy:

| ThreadLock role | Jira group |
| --- | --- |
| `DESIGN_AUTHORITY` | `ThreadLock Design Authority` |
| `MANUFACTURING` | `ThreadLock Manufacturing` |
| `PROCUREMENT` | `ThreadLock Procurement` |
| `QUALITY_REGULATORY` | `ThreadLock Quality Regulatory` |

Attach **ThreadLock Production Release Gate** to the target workflow's production/release transitions and publish that workflow. App installation does not attach a validator automatically. Verify the target Jira project's issue permissions permit authorized users to manage ThreadLock BOM and ECO properties.

## Register actual BOM records and ECOs

1. In the control tower, select an existing Jira issue representing a real component, assembly, firmware item, or finished device.
2. Register the node with its controlled part ID, name, revision, category, regulatory profile, actual costs and inventory quantities, direct parent IDs, live SOP page references, and accountable team. ThreadLock validates the values and associates them with that Jira issue. No custom fields are created.
3. Repeat for the actual nodes needed to represent the relevant product structure. Resolve parent IDs using real catalog records; missing references remain visible and are not assumed correct.
4. Open an existing Jira issue for a real engineering change. Click the apps button beside the issue title and choose **ThreadLock Blast Radius & Regulatory Gate** to add the panel. Register it as an ECO using the actual affected parts, change reason, FFF impact, and current dispositions. Registration creates no sign-offs and no SOP acknowledgements.
5. Set a disposition for every impacted part, including the parent assemblies. The gate stays blocked while any is undecided.
6. Review the calculated blast radius, disposition exposure, applicable regulatory triggers, SOP revision state, current-snapshot approvals, and exact gate blockers.
7. Authorized role members can record decisions with rationale. A parameter change makes approvals bound to the old snapshot stale; a `CHANGES_REQUESTED` entry never counts as an approval.
8. Verify the gate and attempt a configured production transition. The validator should block an ECO with unresolved controls, allow a verified ECO, and pass through non-ECO issues. Failures to verify controls fail closed.

All examples in this guide are procedural, not sample records. In production projects, use actual organization-approved values and never enter fabricated inventory, supplier, regulatory, or approval data. Keep sample data in a dedicated demo project.

## Field mapping

See [`JIRA_FIELD_MAPPING.md`](JIRA_FIELD_MAPPING.md) for the full schema. Briefly:

- Each BOM issue stores `threadlock.bom.node`; the project catalog is stored under a project-scoped Jira app property.
- Each ECO issue stores `threadlock.eco.state`.
- Parent relationships use part IDs; SOP references use live Confluence page IDs and versions.
- The app uses Jira entity properties rather than custom fields.

## Optional integrations

**Confluence:** If installed and accessible, ThreadLock checks live page metadata and can publish a DHF packet. Enter a space key if the site has more than one space. Otherwise, the handled fallback stores the packet on the Jira ECO. Confirm the returned outcome; a Markdown fallback is not a published Confluence page.

**Teamwork Graph:** A configured connector can index actual BOM records and relationships. To connect it, a site admin opens **Atlassian Administration > Apps > Sites > (site) > Connected apps > ThreadLock > Connections** and selects **Connect** for **ThreadLock BOM Catalog**. Ingestion may be unavailable or partial; the Jira catalog remains the deterministic source for the release gate.

**Rovo and Forge MCP:** The manifest declares tools backed by the shared action layer. Their availability depends on tenant enablement, permissions, and client configuration. See the evaluation notes in `DEVPOST_SUBMISSION.md` for what has been tested live.

- **Rovo:** open **Ask Rovo**, open the agent menu, search for **ThreadLock ECO Assistant**, and ask it to analyze an ECO key. Rovo asks for confirmation before it changes an ECO. Atlassian does not enable Rovo for organizations registered with a generic email domain such as gmail.com; a Forge demo site (`forge site provision`) includes it.
- **MCP:** a site admin turns on **Expose tools to MCP-compatible apps** on ThreadLock's app details page. Then add `https://mcp.atlassian.com/forge/e9b4a34d-081b-4f6e-a9ba-4a366f61efdd` to an MCP client and approve the Atlassian sign-in.

## Data integrity and operational boundaries

There is no demo reset operation. Do not delete Jira property data or issues to "reset" a production workspace. Use Jira's approved change and retention processes. ThreadLock's deterministic gate supports review; it does not certify regulatory compliance, replace the organization's quality system, or authorize a human decision.
