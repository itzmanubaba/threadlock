# ThreadLock live Jira field mapping

ThreadLock uses app-managed Jira entity properties, not Jira custom fields. The mapping below binds structured, user-supplied values to existing Jira issues. Enter values from the organization's current controlled source; ThreadLock does not supply or infer production BOM data.

## BOM node record

Attach one real Jira issue to each BOM node. The issue's entity property is `threadlock.bom.node`; the project catalog is stored in a project-scoped Jira app property named `threadlock.bom.catalog.<PROJECT_KEY>`.

| Property key | Type | Meaning |
| --- | --- | --- |
| `sourceIssueKey` | string | Existing Jira issue used as the BOM record |
| `partId` | string | Unique part identifier used by BOM edges and ECOs |
| `name` | string | Controlled part or assembly name |
| `revision` | string | Current revision identifier |
| `category` | enum | `COMPONENT`, `FIRMWARE`, `PCB_ASSEMBLY`, `SUB_ASSEMBLY`, or `FINISHED_DEVICE` |
| `regulatoryProfile` | enum | `FDA_CLASS_II_QMSR`, `FDA_CLASS_III_PMA`, `ISO_13485_CRITICAL`, `IATF_16949_PPAP_L3`, or `STANDARD_COMMERCIAL` |
| `unitCostUsd` | number | Current unit cost in USD |
| `reworkUnitCostUsd` | number | Per-unit rework cost in USD |
| `stockOnHand` | number | Current on-hand quantity |
| `nonCancelablePoQty` | number | Quantity on non-cancelable purchase orders |
| `parentPartIds` | string array | Direct parent part IDs; relationships are directed from part to parent |
| `linkedSopPages` | array | Confluence SOP references, each with a page ID and title; optional URL and last-verified revision may also be supplied |
| `ownerTeam` | string | Accountable engineering or operations team |
| `supplierName` | string, optional | Supplier name when applicable |

`unitCostUsd`, `reworkUnitCostUsd`, `stockOnHand`, and `nonCancelablePoQty` must be finite non-negative numbers. Part IDs must be unique within the project catalog. Every linked parent must eventually be registered; unresolved references are not treated as verified relationships.

## ECO record

Register a real Jira issue as an ECO. ThreadLock stores the state in the issue property `threadlock.eco.state`:

| Property key | Type | Meaning |
| --- | --- | --- |
| `issueKey` | string | Jira issue key for the ECO |
| `projectKey` | string | Jira project containing the ECO and its project-scoped BOM catalog |
| `ecoCreatedAt` | ISO-8601 timestamp | Time ThreadLock registered the ECO |
| `changeReason` | enum | `COMPONENT_OBSOLESCENCE`, `REGULATORY_MANDATE`, `CAPA_DEFECT_FIX`, `COST_REDUCTION`, or `FIRMWARE_SECURITY_PATCH` |
| `affectedPartIds` | string array | Actual BOM node IDs affected by this ECO |
| `fffImpact` | object | Boolean `form`, `fit`, `function`, `safetyCritical`, and `sterilizationImpact` values |
| `dispositions` | object | Part ID to `USE_AS_IS`, `REWORK`, `SCRAP`, or `UNDECIDED` |
| `acknowledgedSopVersions` | object | Confluence page ID to the live version explicitly acknowledged |
| `dhfPacketPageId`, `dhfPacketUrl`, `dhfPacketSnapshotHash` | string, optional | The published Confluence packet and the snapshot it describes |
| `signOffLedger` | array | Starts empty; only authorized live users can append sign-offs |

When Confluence is unavailable, the Markdown packet is stored separately in the issue property `threadlock.dhf.packet`.

Registration creates no approvals or SOP acknowledgements. Those controls remain unresolved until authorized people review the current records and act.

## Access and source-of-truth boundaries

- The Jira issue is the human-manageable record; its ThreadLock entity property stores the structured mapping.
- The project-scoped app property is the canonical catalog used for traversal and analysis. Registering a node writes both the issue property and the project catalog.
- Do not put credentials, secrets, or protected data in these properties. Access to catalog-backed analysis must follow the tenant's Jira permissions.
- Confluence page IDs and live versions are verified against Confluence when available; user-entered titles alone are not proof of an approved SOP revision.
- Teamwork Graph is optional indexing. Its status does not replace the Jira-backed canonical record.
- Use only real, authorized source values. The application has no demo seeder or runtime simulation mode.
