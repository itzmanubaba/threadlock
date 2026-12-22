# Devpost form answers

Replace [INSTALL LINK] and [YOUTUBE LINK] before submitting.

## Project name
ThreadLock

## Tagline
Engineering change control in Jira: trace a part change to every affected assembly, and block release until the evidence and approvals are in place.

## Inspiration
In regulated hardware, a small part change is rarely small. Swapping a valve can affect the assembly above it, the finished device, stock on hand, a controlled procedure, and several teams' approvals. When that context is spread across tickets, pages, and spreadsheets, it is hard to know whether a change is ready to release. ThreadLock brings it together where the work is already tracked.

## What it does
- **Traces impact:** follows a changed part up to every parent assembly and finished product.
- **Calculates exposure:** uses stock, open purchase orders, unit costs, and dispositions to show the money at risk.
- **Checks controls:** compares acknowledged SOP versions with live Confluence pages and flags regulatory reviews to document.
- **Records approvals:** design, manufacturing, procurement, and quality sign off through Jira groups. Each sign-off is hash-chained and tied to a snapshot of the change.
- **Blocks early release:** a Jira workflow validator refuses the release and lists what is missing.
- **Publishes evidence:** creates or updates a Design History File (DHF) packet in Confluence.

The same checks are available in Jira, to a Rovo agent, and to MCP clients. ThreadLock supports human decisions; it does not replace a quality system or certify compliance.

## How we built it
ThreadLock runs on Atlassian Forge, with a TypeScript backend and a React and Vite Custom UI. BOM and ECO records are stored as Jira entity properties. Deterministic code handles impact, exposure, and release checks, so the AI explains results but does not calculate them. One set of actions serves the Jira UI, the Rovo agent, and the Forge MCP server. A Teamwork Graph query supplies the user's assigned Jira work.

## Challenges we ran into
Testing on real Atlassian sites exposed problems our automated tests had missed:
- Saved parts could not be read back, because app properties were returned as JSON strings.
- The release validator failed every move, because a status lookup returned 404 for a live status. It now reads the project's statuses.
- Our first Teamwork Graph query used an undocumented field and then an invalid operation name.
- Republishing a DHF packet needed to update the existing page instead of creating a duplicate title.

## Accomplishments that we're proud of
With sample infusion pump data on live sites:
- Jira refused a release and listed all seven blockers, then allowed it once every control was satisfied. One tester held all four approval roles.
- The Rovo agent analyzed an ECO, updated dispositions after user confirmation, and rechecked the gate.
- Claude Code called ThreadLock's analysis and gate tools over MCP.
- The DHF packet was published and then updated on the same Confluence page.

## What we learned
Release decisions need deterministic rules, with AI as a way to reach and explain them. We also learned to test early on a real site: passing tests did not reveal how live Atlassian APIs behaved.

## What's next for ThreadLock
- Connect and test the Teamwork Graph connector for BOM records.
- Test sign-offs and DHF publishing through Rovo and MCP.
- Decide how later part cost or revision edits should affect existing sign-offs.
- Trial the workflow with hardware and quality teams.

## Built with
atlassian-forge, jira, confluence, rovo, teamwork-graph, mcp, typescript, react, vite, node.js, vitest

## Category
Apps for Specialized Industries

## Bonus prizes
- **Best Agents:** includes a `rovo:agent` with reusable actions. Analysis, disposition updates, and gate checks were tested live.
- **Best App with Atlassian MCP:** exposes a Forge MCP server. Analysis and gate checks were tested live from Claude Code.
- **Best Apps with Teamwork Graph Integration:** reads assigned Jira work through a Teamwork Graph query, tested live. A BOM connector is included but has not been connected or tested.

Not entering: Best Marketplace Published App.

## How it meets the technology requirement
ThreadLock is a Forge app that integrates with Jira (project page, issue panel, entity properties, workflow validator), Confluence (SOP versions, SOP panel, DHF packets), Rovo (agent and actions), and Teamwork Graph (assigned-work query). It also exposes its actions through a Forge MCP server.

## Source code
https://github.com/itzmanubaba/threadlock

## Demo video
[YOUTUBE LINK]

## Testing instructions for judges
1. Install ThreadLock on a test site with Jira and Confluence: [INSTALL LINK]
2. Create a Jira project with four issues: three for parts and one for the change.
3. Open **ThreadLock ECO Control Tower** in the project. Register the finished product first, then each part below it, entering its parent's part ID.
4. Register the fourth issue as an ECO and select the lowest-level part as affected.
5. Review the impact, exposure, and blockers. Set a disposition for every impacted part and save.
6. To test approvals, create these Jira groups and add yourself: `ThreadLock Design Authority`, `ThreadLock Manufacturing`, `ThreadLock Procurement`, `ThreadLock Quality Regulatory`. Then record each sign-off.
7. To test release blocking, add the **ThreadLock Production Release Gate** validator to the project's transition to Done, then try the move before and after completing the controls.
8. On a site with Rovo, choose **ThreadLock ECO Assistant** and ask: "Analyze the blast radius of [issue key] and tell me what blocks its release."
9. For MCP, a site admin must turn on access to ThreadLock's tools for MCP-compatible apps.

No sample data is created automatically.
