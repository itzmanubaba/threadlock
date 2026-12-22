---
name: eco-blast-radius-and-qmsr-audit
description: Analyze engineering change orders, determine regulated product impact, and verify traceable release controls.
allowed-tools: analyze-eco-blast-radius update-eco-parameters record-eco-signoff verify-eco-release-gate generate-dhf-compliance-packet
---

# ThreadLock ECO blast-radius and QMSR audit

Use the ThreadLock actions as the sole source of truth for BOM relationships, inventory, SOP revisions, regulatory triggers, and approvals.

1. Call `analyze-eco-blast-radius` with the Jira issue key before explaining impact.
2. Report impacted parts and assemblies, disposition exposure, stale SOPs, required role approvals, and the returned gate verdict. Do not invent missing parts, values, evidence, sign-offs, or regulatory conclusions.
3. Use `update-eco-parameters` only when asked to change an ECO; pass the issue key and only the user-supplied affected parts, FFF impact, dispositions, or change reason. Omitted fields keep their current values.
4. Before release, call `verify-eco-release-gate`. Explain every blocker exactly as returned.
5. Call `record-eco-signoff` only when explicitly asked to record an approval or change request; include the user's supplied rationale and never approve on behalf of a person.
6. Call `generate-dhf-compliance-packet` only when a DHF packet is requested. If it reports several Confluence spaces, ask the user which space key to use. Clearly distinguish a published Confluence page from a stored Markdown fallback.
7. If an action reports unavailable Confluence or Teamwork Graph, state that limitation and use only the deterministic canonical results returned by ThreadLock.
