# ThreadLock

ThreadLock is an Atlassian Forge app for engineering change control in regulated hardware programs. It connects real Jira ECOs and BOM issues to Confluence SOP revisions, inventory disposition exposure, and a traceable release gate.

## What it does

- Traverses affected BOM parts to identify upstream assemblies and products, including cycle-safe handling.
- Calculates disposition exposure and flags unresolved or disallowed decisions.
- Evaluates regulatory triggers, required role approvals, stale SOP acknowledgements, and release blockers.
- Records sign-offs in a SHA-256 hash chain bound to the ECO snapshot; changed ECO parameters can make prior approvals stale.
- Publishes a DHF change packet to Confluence and adds a new page version on each republish. Without Confluence, it stores a Markdown packet on the Jira issue.
- Shows, from a Confluence SOP page byline, which parts and ECOs depend on that page.
- Offers a Jira project control tower, issue panel, workflow validator, Rovo agent/skill, MCP tools, and optional Teamwork Graph integration.
- Registers user-provided BOM values on real Jira issues using app-managed entity properties; no Jira custom fields, demo records, or simulated what-if mode are used.

ThreadLock provides deterministic evidence and workflow controls; it does not replace an organization's quality system, regulatory assessment, or authorized human approval. The repository does not contain a Jira account, site, or real product data.

## Develop

Use Node.js 22.x and npm:

```sh
npm ci
npm run typecheck
npm test
npm run build
```

The UI build is emitted to `static/threadlock-ui/dist`, which is the Forge resource directory.

## Deploy and install

`manifest.yml` already holds a registered Forge app ID. The account that owns that app can deploy with Node.js 22 or 24:

```sh
npx forge login
npm run build
npx forge lint
npx forge deploy
npx forge install --product jira
npx forge install --product confluence   # optional: SOP checks and DHF publishing
```

To run your own copy, use `npx forge register` first, which replaces the app ID. Always run `npm run build` before deploying, because Forge uploads the built UI from `static/threadlock-ui/dist`.

## Tenant setup

The Atlassian account and Jira Cloud site must be created by the tenant owner. ThreadLock cannot create accounts or sites. Once installed, open a project control tower and register actual BOM data on existing Jira issues. From an issue panel, register a real ECO and select its affected parts. All fields are explicitly entered from the organization's source records; the app supplies no fixture values.

See [`docs/JIRA_FIELD_MAPPING.md`](docs/JIRA_FIELD_MAPPING.md) for the app-managed issue-property schema. BOM catalogs are scoped by Jira project. Existing Jira issues remain the records of reference, while ThreadLock stores the structured engineering data in Jira issue properties and its project catalog app property.

Create these Jira groups and assign members according to the tenant's approved authorization policy:

| ThreadLock approval role | Jira group |
| --- | --- |
| `DESIGN_AUTHORITY` | `ThreadLock Design Authority` |
| `MANUFACTURING` | `ThreadLock Manufacturing` |
| `PROCUREMENT` | `ThreadLock Procurement` |
| `QUALITY_REGULATORY` | `ThreadLock Quality Regulatory` |

Sign-offs are attributed to the current Jira user and require membership in the matching group. The app persists canonical cross-product data in Jira app and issue properties. Confluence SOP verification and DHF publishing require Confluence to be installed and accessible; Teamwork Graph features require a configured connection and may fall back to canonical Jira-backed results.

No demo seeder, sample records, what-if simulator, or fake sign-offs are shipped in the application. Automated tests use isolated test fixtures only; they are not installed into Jira.

## Permissions

- Changing an ECO, acknowledging an SOP, or generating a packet needs Jira edit permission on the issue.
- Signing off needs membership of the matching approval group.
- Removing a BOM node needs project administrator permission. Use it when a source issue was deleted.
- Using a project's catalog needs permission to view every BOM source issue in it.
- The workflow validator runs as the app, so its blocker messages can name parts the person making the transition cannot open. If the app cannot read an issue, the transition is blocked.

## Known limits

- Jira caps each property at 32,768 characters. That limits the size of one project's BOM catalog and of one ECO's sign-off ledger. ThreadLock refuses an oversized write and saves nothing.
- The control tower lists the 50 most recent ECOs in a project.
- Approvals are bound to the affected parts, FFF impact, and dispositions. Editing a BOM record, such as its cost or revision, does not by itself make approvals stale.
- Connecting Teamwork Graph shares part IDs, names, revisions, owner teams, and SOP links with everyone in the Atlassian workspace. Costs and stock are not sent.

## Project layout

- `src/domain/`: pure BOM analysis, validation, canonical hashing, and audit-chain logic.
- `src/actions/`: shared Forge action layer used by the UI and agent-facing tools.
- `src/storage/`: Jira app-property and issue-property persistence.
- `src/graph/`, `src/confluence/`: optional Atlassian integrations.
- `src/validators/`: Jira production-release workflow validator.
- `static/threadlock-ui/`: React Custom UI.
- `tests/`: domain tests, plus full ECO lifecycle tests that fake only the Atlassian HTTP layer.
- `docs/JUDGE_TESTING_GUIDE.md`: tenant setup and evaluation walkthrough.
- `docs/DEVPOST_SUBMISSION.md`: product pitch and live-data walkthrough.
- `docs/JIRA_FIELD_MAPPING.md`: live Jira issue-property schema.
