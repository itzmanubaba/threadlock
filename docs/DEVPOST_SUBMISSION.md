# ThreadLock

**From component change to release confidence.**

ThreadLock is a Jira-first engineering change control app for teams building complex, regulated hardware. A component change can affect assemblies, inventory decisions, controlled procedures, and several review disciplines. ThreadLock connects those controls to actual Jira ECO and BOM issues so reviewers can assess a release from traceable records rather than disconnected ticket comments.

## What it does

ThreadLock stores structured BOM and ECO data in Jira-managed entity properties, scoped to the project's live Jira records. It traverses parent assemblies, calculates configured inventory exposure, checks regulatory-profile triggers, evaluates live Confluence SOP versions when available, and reports the exact release blockers. Sign-offs are attributed to the active Jira user, require configured role-group membership, and are hash-chained to the ECO snapshot. A change to the ECO parameters invalidates approvals against the older snapshot.

The app does not create fictional sample records or simulate outcomes. Users map actual Jira issues to BOM fields and register real ECOs. It does not replace authorized human decisions, regulatory assessment, or an organization's quality system.

## Why ThreadLock is different

- **Impact, not just issue tracking:** BOM links connect an affected part to its upstream assemblies and finished products.
- **Visible disposition consequences:** Actual stock, purchase orders, costs, and dispositions feed deterministic exposure calculations and unresolved-risk blockers.
- **Approvals bound to evidence:** Role sign-offs are restricted to configured Jira groups and are verified against the current BOM snapshot.
- **One action layer, multiple Atlassian surfaces:** The Jira UI, workflow validator, and Confluence integration share deterministic actions. The same actions are declared as Rovo and Forge MCP tools, with an optional Teamwork Graph connector.
- **No fabricated readiness:** The app starts from the tenant's real Jira data. It never creates approvals, SOP acknowledgements, or a supposedly ready ECO to make a demonstration look successful.

## Category and track fit

**Target category — Apps for Specialized Industries.** ThreadLock's domain model represents manufacturing structures, inventory disposition, controlled procedures, FFF impact, review roles, and release decisions for regulated hardware workflows.

**Teamwork Graph track.** A declared Graph connector can index live BOM records and parent relationships, while a curated query supplies Jira work-item context. The query has been tested live; the connector has not been connected yet. Availability depends on tenant configuration; the canonical Jira catalog remains the source for deterministic release analysis.

**Best Agents — Rovo/Assignable Agents.** The declared Rovo agent and skill use the same actions as the app to explain returned evidence and prepare a requested DHF packet. They are instructed not to invent approvals, values, or regulatory conclusions. In live testing the agent analyzed an ECO, updated its dispositions after Rovo asked the user to confirm, and re-checked the release gate.

**Best App with Atlassian MCP.** The declared Forge MCP module exposes the shared analysis, ECO update, sign-off, gate, and DHF actions to compatible MCP clients. In live testing, Claude Code connected through Atlassian OAuth and called the analysis and release-gate tools on a real ECO. The update, sign-off, and DHF tools have not been tested over MCP. Client setup and tenant permissions are required.

## Live walkthrough

This walkthrough requires the app installed in a Jira site. Use organization-approved records, or clearly labeled samples in a dedicated demo project:

1. Open a project control tower and associate existing Jira BOM issues with their actual part, revision, cost, inventory, parent, SOP, and owner data.
2. Open a real engineering change issue and register its actual affected parts, reason, FFF impact, and current dispositions.
3. Review the upstream BOM impact, calculated inventory exposure, regulatory triggers, live SOP status, and exact release blockers.
4. As an authorized member of the relevant Jira group, record a decision and rationale. Show that the approval is tied to the current snapshot.
5. If Confluence is available, acknowledge the current live SOP revision and publish the requested DHF packet.
6. Verify the release gate and test a configured workflow transition. The result depends on the real data and controls in that Jira site; no result is assumed in advance.

## Evaluation notes

On December 21, 2026, the development build was tested on a real Jira and Confluence Cloud site, in a dedicated demo project and space with sample records for a made-up infusion pump:

- Three BOM parts and one ECO were registered, and the ECO's impact was traced from the valve to the manifold and the finished pump.
- The workflow validator refused the move to Done and listed all seven blockers, while still allowing a move to In Progress.
- After dispositions, an SOP acknowledgement, and four role sign-offs, the same move to Done was allowed. One tester held all four roles.
- The DHF packet was published to Confluence, and publishing again updated the same page to version 2.
- The Confluence SOP panel showed the linked part and ECO.

On December 22, 2026, on a Forge demo site with the same sample records:

- The Rovo agent called the analysis, update, and release-gate actions, and Jira held the change it made.
- The Teamwork Graph query returned the current user's assigned work items.

Also on December 22, 2026, on the first site, Claude Code connected to ThreadLock's Forge MCP server and called two tools on the released sample ECO. The analysis returned the valve, manifold, and pump impact (CV-100, MF-200, IP-300) and $120 exposure; the gate check returned ready with no blockers.

Not tested live: the MCP update, sign-off, and DHF tools; the Teamwork Graph connector; and sign-offs or DHF packets through Rovo. The repository does not include customer data. Site creation, role groups, workflow attachment, Confluence, Teamwork Graph, and Rovo/MCP availability require tenant-side setup. No customer metrics, adoption figures, or certification are claimed.
