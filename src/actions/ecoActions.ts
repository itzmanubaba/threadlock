import api, { route } from "@forge/api";
import {
  analyzeBlastRadius,
  appendSignOff,
  calculateBomSnapshotHash,
  isBomCatalog,
  isChangeReason,
  isDisposition,
  isBomNode,
  isEcoRecord,
  isFffImpact,
  isSignOffRole,
  type BlastRadiusAnalysis,
  type BomCatalog,
  type EcoRecord,
  type BomNode,
  type FffImpact,
  type LiveSopPageMetadata,
  type SignOffRole
} from "../domain";
import {
  getLiveSopPages,
  publishDHFPage,
  type LiveSopPage,
  type SopPageReference
} from "../confluence/sopService";
import {
  deleteBomNode,
  listBomCatalogProjects,
  readBomCatalog,
  readBomNode,
  readEcoState,
  updateBomCatalog,
  updateEcoState,
  writeBomNode,
  writeDhfFallback
} from "../storage/canonicalStore";
import {
  ingestBomCatalog,
  readGraphContext,
  type GraphContextStatus
} from "../graph/twgService";

type JsonRecord = Record<string, unknown>;

interface JiraIssue {
  key: string;
  fields: {
    project?: { key?: string };
    summary?: string;
    status?: { name?: string; statusCategory?: { key?: string } };
    assignee?: { displayName?: string } | null;
    updated?: string;
  };
}

interface LoadedEco {
  eco: EcoRecord;
  catalog: BomCatalog;
  analysis: BlastRadiusAnalysis;
  liveSopPages: LiveSopPage[];
  confluenceStatus: "available" | "confluence_unavailable";
}

const ROLE_GROUPS: Record<SignOffRole, string> = {
  DESIGN_AUTHORITY: "ThreadLock Design Authority",
  MANUFACTURING: "ThreadLock Manufacturing",
  PROCUREMENT: "ThreadLock Procurement",
  QUALITY_REGULATORY: "ThreadLock Quality Regulatory"
};

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredString(input: unknown, key: string): string {
  if (!isRecord(input) || typeof input[key] !== "string" || !input[key].trim()) {
    throw new TypeError(`The ${key} input is required.`);
  }
  return input[key].trim();
}

function optionalString(input: JsonRecord, key: string): string | undefined {
  const value = input[key];
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw new TypeError(`${key} must be a string.`);
  return value;
}

function requireEcoKey(input: unknown): string {
  if (!isRecord(input)) throw new TypeError("Action input must be an object.");
  const key = input.ecoKey ?? input.issueKey;
  if (typeof key !== "string" || !key.trim()) {
    throw new TypeError("The ECO issue key is required.");
  }
  return key.trim();
}

/**
 * Who a read is made as. UI, Rovo and MCP calls act as the user. Workflow
 * validators have no documented user context, so they act as the app.
 */
type Principal = "user" | "app";

async function getIssueProject(
  issueKey: string,
  principal: Principal = "user"
): Promise<string> {
  if (!/^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(issueKey)) {
    throw new TypeError("The Jira issue key is invalid.");
  }
  const client = principal === "app" ? api.asApp() : api.asUser();
  const response = await client.requestJira(
    route`/rest/api/3/issue/${issueKey}?fields=key,project`
  );
  if (response.status === 403 || response.status === 404) {
    throw new Error(
      principal === "app"
        ? `The ThreadLock app cannot access Jira issue ${issueKey}.`
        : `The current user cannot access Jira issue ${issueKey}.`
    );
  }
  if (!response.ok) {
    throw new Error(`Unable to verify access to ${issueKey} (HTTP ${response.status}).`);
  }
  const value: unknown = await response.json();
  if (!isRecord(value) || !isRecord(value.fields) ||
      !isRecord(value.fields.project) ||
      typeof value.fields.project.key !== "string" ||
      !/^[A-Za-z][A-Za-z0-9_]*$/.test(value.fields.project.key)) {
    throw new Error(`Jira returned invalid project details for ${issueKey}.`);
  }
  return value.fields.project.key;
}

async function hasPermission(
  permission: "EDIT_ISSUES" | "ADMINISTER_PROJECTS",
  scope: { issueKey: string } | { projectKey: string }
): Promise<boolean> {
  const query = new URLSearchParams({ ...scope, permissions: permission });
  const response = await api.asUser().requestJira(
    route`/rest/api/3/mypermissions?${query}`
  );
  if (!response.ok) {
    throw new Error(`Unable to verify Jira permissions (HTTP ${response.status}).`);
  }
  const value: unknown = await response.json();
  const entry =
    isRecord(value) && isRecord(value.permissions)
      ? value.permissions[permission]
      : undefined;
  return isRecord(entry) && entry.havePermission === true;
}

async function assertIssueEditable(issueKey: string): Promise<void> {
  if (!(await hasPermission("EDIT_ISSUES", { issueKey }))) {
    throw new Error(`You need Jira edit permission on ${issueKey} to change its ThreadLock data.`);
  }
}

async function canViewIssue(issueKey: string): Promise<boolean> {
  const response = await api.asUser().requestJira(
    route`/rest/api/3/issue/${issueKey}?fields=key`
  );
  if (response.status === 403 || response.status === 404) return false;
  if (!response.ok) {
    throw new Error(`Unable to verify access to ${issueKey} (HTTP ${response.status}).`);
  }
  return true;
}

/**
 * Search checks many issues in one call, but its index lags new issues and it can
 * reject a query that names a deleted one. So search only clears issues; anything
 * it does not return is confirmed directly before access is refused.
 */
async function assertCatalogSourceVisibility(
  projectKey: string,
  catalog: BomCatalog
): Promise<void> {
  const sourceIssueKeys = catalog.nodes.map((node) => node.sourceIssueKey);
  const unconfirmed: string[] = [];
  for (let offset = 0; offset < sourceIssueKeys.length; offset += 50) {
    const batch = sourceIssueKeys.slice(offset, offset + 50);
    const params = new URLSearchParams({
      jql: `project = "${projectKey}" AND key in (${batch.join(",")})`,
      maxResults: String(batch.length),
      fields: "key"
    });
    const response = await api.asUser().requestJira(
      route`/rest/api/3/search/jql?${params}`
    );
    const payload: unknown = response.ok ? await response.json() : null;
    const visibleKeys = new Set(
      isRecord(payload) && Array.isArray(payload.issues)
        ? payload.issues.filter(isRecord).map((issue) => issue.key)
        : []
    );
    unconfirmed.push(...batch.filter((issueKey) => !visibleKeys.has(issueKey)));
  }
  const hidden: string[] = [];
  for (let offset = 0; offset < unconfirmed.length; offset += 10) {
    const batch = unconfirmed.slice(offset, offset + 10);
    const visible = await Promise.all(batch.map(canViewIssue));
    hidden.push(...batch.filter((_issueKey, index) => !visible[index]));
  }
  if (hidden.length > 0) {
    throw new Error(
      `You must be able to view every live BOM issue in ${projectKey} before ThreadLock can use its catalog. Deleted or hidden from you: ${hidden.join(", ")}.`
    );
  }
}

async function loadCatalog(
  projectKey: string,
  principal: Principal = "user"
): Promise<BomCatalog> {
  const catalog = await readBomCatalog(projectKey);
  if (catalog === null) {
    throw new Error(
      `No live ThreadLock BOM catalog is registered for Jira project ${projectKey}. Register real BOM issues before using ECO controls.`
    );
  }
  if (!isBomCatalog(catalog)) {
    throw new Error("The canonical ThreadLock BOM catalog is invalid.");
  }
  if (principal === "user") {
    await assertCatalogSourceVisibility(projectKey, catalog);
  }
  return catalog;
}

async function loadEco(
  issueKey: string,
  principal: Principal = "user"
): Promise<EcoRecord> {
  const projectKey = await getIssueProject(issueKey, principal);
  const value = await readEcoState(issueKey);
  if (value === null) {
    throw new Error(`Jira issue ${issueKey} is not registered as a ThreadLock ECO.`);
  }
  if (!isEcoRecord(value) || value.issueKey !== issueKey ||
      value.projectKey !== projectKey) {
    throw new Error(`ThreadLock ECO state for ${issueKey} is invalid.`);
  }
  return value;
}

function getSopReferences(
  catalog: BomCatalog,
  impactedPartIds: readonly string[]
): SopPageReference[] {
  const impacted = new Set(impactedPartIds);
  const byPageId = new Map<string, SopPageReference>();
  for (const node of catalog.nodes) {
    if (!impacted.has(node.partId)) continue;
    for (const reference of node.linkedSopPages) {
      if (!byPageId.has(reference.pageId)) {
        byPageId.set(reference.pageId, reference);
      }
    }
  }
  return [...byPageId.values()].sort((a, b) =>
    a.pageId.localeCompare(b.pageId)
  );
}

async function analyzeEco(
  eco: EcoRecord,
  catalog: BomCatalog
): Promise<{
  analysis: BlastRadiusAnalysis;
  liveSopPages: LiveSopPage[];
  confluenceStatus: LoadedEco["confluenceStatus"];
}> {
  const initial = analyzeBlastRadius({
    eco,
    catalog,
    liveSopMetadata: []
  });
  const references = getSopReferences(catalog, initial.impactedPartIds);
  const sopResult = await getLiveSopPages(references);
  const liveSopMetadata: LiveSopPageMetadata[] =
    sopResult.status === "available" ? sopResult.pages : [];
  return {
    analysis: analyzeBlastRadius({ eco, catalog, liveSopMetadata }),
    liveSopPages: sopResult.pages,
    confluenceStatus: sopResult.status
  };
}

async function loadAnalysis(
  issueKey: string,
  principal: Principal = "user"
): Promise<LoadedEco> {
  const eco = await loadEco(issueKey, principal);
  const catalog = await loadCatalog(eco.projectKey, principal);
  const { analysis, liveSopPages, confluenceStatus } = await analyzeEco(
    eco,
    catalog
  );
  return { eco, catalog, analysis, liveSopPages, confluenceStatus };
}

function gateVerdict(analysis: BlastRadiusAnalysis): {
  ready: boolean;
  bomSnapshotHash: string;
  chainIntact: boolean;
  blockingReasons: string[];
  summary: string;
} {
  const blockingReasons = [...new Set(analysis.blockers)].sort();
  const ready =
    blockingReasons.length === 0 &&
    analysis.auditVerification.chainIntact &&
    analysis.requiredApprovalRoles.every(
      (role) => analysis.signOffStatus[role] === "APPROVED"
    );
  return {
    ready,
    bomSnapshotHash: analysis.bomSnapshotHash,
    chainIntact: analysis.auditVerification.chainIntact,
    blockingReasons,
    summary: ready
      ? "All required ECO controls are verified for release."
      : `Release blocked by ${blockingReasons.length} compliance control(s).`
  };
}

const BOM_NODE_FIELDS = [
  "partId",
  "name",
  "revision",
  "category",
  "regulatoryProfile",
  "unitCostUsd",
  "reworkUnitCostUsd",
  "stockOnHand",
  "nonCancelablePoQty",
  "parentPartIds",
  "linkedSopPages",
  "ownerTeam"
] as const;

function parseBomNodeInput(value: unknown, issueKey: string): BomNode {
  if (!isRecord(value)) throw new TypeError("node must be a BOM node object.");
  const allowed = new Set([...BOM_NODE_FIELDS, "supplierName"]);
  if (Object.keys(value).some((key) => !allowed.has(key)) ||
      BOM_NODE_FIELDS.some((key) => !Object.hasOwn(value, key))) {
    throw new TypeError(
      "node must contain exactly the existing BOM data fields, with supplierName optional."
    );
  }
  const node = { ...value, sourceIssueKey: issueKey };
  if (!isBomNode(node)) {
    throw new TypeError("node contains invalid BOM fields or values.");
  }
  return node;
}

async function updateBomCatalogFromIssue(
  projectKey: string,
  issueKey: string,
  registeredNode: BomNode
): Promise<BomCatalog> {
  let node = registeredNode;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const persisted = await updateBomCatalog(projectKey, async (current) => {
      const catalog = current === null ? { nodes: [] } : current;
      if (!isBomCatalog(catalog)) {
        throw new Error(`The canonical BOM catalog for ${projectKey} is invalid.`);
      }
      const collision = catalog.nodes.find(
        (candidate) =>
          candidate.partId === node.partId &&
          candidate.sourceIssueKey !== issueKey
      );
      if (collision) {
        throw new Error(
          `BOM part ${node.partId} is already registered to Jira issue ${collision.sourceIssueKey}.`
        );
      }
      const issueMapping = catalog.nodes.find(
        (candidate) => candidate.sourceIssueKey === issueKey
      );
      if (issueMapping && issueMapping.partId !== node.partId) {
        throw new Error(
          `Jira issue ${issueKey} is already mapped to BOM part ${issueMapping.partId}.`
        );
      }
      const nextCatalog = {
        nodes: [
          ...catalog.nodes.filter((candidate) => candidate.sourceIssueKey !== issueKey),
          node
        ]
      } satisfies BomCatalog;
      await assertCatalogSourceVisibility(projectKey, nextCatalog);
      return nextCatalog;
    });
    if (!isBomCatalog(persisted)) {
      throw new Error(`The canonical BOM catalog for ${projectKey} is invalid after registration.`);
    }

    const latestNode = await readBomNode(issueKey);
    if (
      !isBomNode(latestNode) ||
      latestNode.sourceIssueKey !== issueKey ||
      latestNode.partId !== registeredNode.partId
    ) {
      throw new Error(`Jira issue ${issueKey} changed to an invalid BOM mapping during registration.`);
    }
    if (JSON.stringify(latestNode) === JSON.stringify(node)) return persisted;
    node = latestNode;
  }
  throw new Error(
    `Jira issue ${issueKey} changed repeatedly during registration; retry the action.`
  );
}

export async function registerBomNode(input: unknown) {
  if (!isRecord(input)) throw new TypeError("Action input must be an object.");
  if (Object.keys(input).some((key) => !["projectKey", "issueKey", "node"].includes(key))) {
    throw new TypeError("register-bom-node accepts only projectKey, issueKey, and node.");
  }
  const projectKey = requiredString(input, "projectKey");
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(projectKey)) {
    throw new TypeError("The Jira project key is invalid.");
  }
  const issueKey = requiredString(input, "issueKey");
  const actualProjectKey = await getIssueProject(issueKey);
  if (actualProjectKey !== projectKey) {
    throw new Error(`Jira issue ${issueKey} belongs to ${actualProjectKey}, not ${projectKey}.`);
  }
  await assertIssueEditable(issueKey);
  const node = parseBomNodeInput(input.node, issueKey);
  const existingIssueNode = await readBomNode(issueKey);
  if (existingIssueNode !== null &&
      (!isBomNode(existingIssueNode) ||
       existingIssueNode.sourceIssueKey !== issueKey ||
       existingIssueNode.partId !== node.partId)) {
    throw new Error(
      `Jira issue ${issueKey} is already mapped to a different or invalid BOM node.`
    );
  }
  const existingCatalog = await readBomCatalog(projectKey);
  if (existingCatalog !== null && !isBomCatalog(existingCatalog)) {
    throw new Error(`The canonical BOM catalog for ${projectKey} is invalid.`);
  }
  if (isBomCatalog(existingCatalog)) {
    await assertCatalogSourceVisibility(projectKey, existingCatalog);
  }
  const collision = isBomCatalog(existingCatalog)
    ? existingCatalog.nodes.find(
        (candidate) =>
          candidate.partId === node.partId &&
          candidate.sourceIssueKey !== issueKey
      )
    : undefined;
  if (collision) {
    throw new Error(
      `BOM part ${node.partId} is already registered to Jira issue ${collision.sourceIssueKey}.`
    );
  }

  await writeBomNode(issueKey, node);
  let persistedCatalog: unknown;
  try {
    persistedCatalog = await updateBomCatalogFromIssue(projectKey, issueKey, node);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `The BOM node property is saved on ${issueKey}, but the project catalog was not updated (${detail}). Correct the conflict or retry registration.`
    );
  }
  if (!isBomCatalog(persistedCatalog)) {
    throw new Error(`The canonical BOM catalog for ${projectKey} is invalid after registration.`);
  }
  const graphSync = await ingestBomCatalog(persistedCatalog.nodes);
  return {
    message: `Registered BOM part ${node.partId} from Jira issue ${issueKey}.`,
    catalogNodeCount: persistedCatalog.nodes.length,
    graphSync: {
      ...graphSync,
      ...(graphSync.status === "not_connected" && !graphSync.warning
        ? { warning: "Teamwork Graph is not connected; the Jira BOM registration is saved." }
        : {})
    }
  };
}

/**
 * Removes a node from the project catalog. This is the way out when a source
 * issue was deleted, which otherwise fails the visibility check for everyone.
 */
export async function removeBomNode(input: unknown) {
  const projectKey = requiredString(input, "projectKey");
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(projectKey)) {
    throw new TypeError("The Jira project key is invalid.");
  }
  const issueKey = requiredString(input, "issueKey");
  if (!(await hasPermission("ADMINISTER_PROJECTS", { projectKey }))) {
    throw new Error(`Only a ${projectKey} project administrator can remove BOM nodes.`);
  }
  let removedPartId = "";
  await updateBomCatalog(projectKey, (current) => {
    if (!isBomCatalog(current)) {
      throw new Error(`Project ${projectKey} has no valid BOM catalog.`);
    }
    const target = current.nodes.find((node) => node.sourceIssueKey === issueKey);
    if (!target) {
      throw new Error(`Jira issue ${issueKey} has no BOM node in project ${projectKey}.`);
    }
    removedPartId = target.partId;
    return { nodes: current.nodes.filter((node) => node !== target) } satisfies BomCatalog;
  });
  await deleteBomNode(issueKey);
  return {
    message: `Removed BOM part ${removedPartId} (${issueKey}). ECOs that reference it are now blocked as missing a part.`
  };
}

function sameRegistration(
  current: EcoRecord,
  desired: Pick<EcoRecord, "projectKey" | "changeReason" | "affectedPartIds" | "fffImpact" | "dispositions">
): boolean {
  return current.projectKey === desired.projectKey &&
    current.changeReason === desired.changeReason &&
    JSON.stringify(current.affectedPartIds) === JSON.stringify(desired.affectedPartIds) &&
    JSON.stringify(current.fffImpact) === JSON.stringify(desired.fffImpact) &&
    JSON.stringify(current.dispositions) === JSON.stringify(desired.dispositions);
}

async function ensureEcoLabel(issueKey: string): Promise<void> {
  const response = await api.asUser().requestJira(
    route`/rest/api/3/issue/${issueKey}?fields=labels`
  );
  if (response.status === 403 || response.status === 404) {
    throw new Error(`The current user cannot access Jira issue ${issueKey}.`);
  }
  if (!response.ok) {
    throw new Error(`Unable to read labels for ${issueKey} (HTTP ${response.status}).`);
  }
  const issue: unknown = await response.json();
  const labels =
    isRecord(issue) && isRecord(issue.fields) && Array.isArray(issue.fields.labels)
      ? issue.fields.labels
      : undefined;
  if (!labels || !labels.every((label) => typeof label === "string")) {
    throw new Error(`Jira returned invalid labels for ${issueKey}.`);
  }
  if (labels.includes("threadlock-eco")) return;
  const update = await api.asUser().requestJira(
    route`/rest/api/3/issue/${issueKey}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fields: { labels: [...labels, "threadlock-eco"] }
      })
    }
  );
  if (!update.ok) {
    throw new Error(`Unable to add the threadlock-eco label to ${issueKey} (HTTP ${update.status}).`);
  }
}

export async function registerEco(input: unknown) {
  if (!isRecord(input)) throw new TypeError("Action input must be an object.");
  if (Object.keys(input).some((key) =>
    !["issueKey", "changeReason", "affectedPartIds", "fffImpact", "dispositions"].includes(key)
  )) {
    throw new TypeError("register-eco accepts only issueKey, changeReason, affectedPartIds, fffImpact, and dispositions.");
  }
  const issueKey = requiredString(input, "issueKey");
  const actualProjectKey = await getIssueProject(issueKey);
  await assertIssueEditable(issueKey);
  const catalog = await loadCatalog(actualProjectKey);
  if (catalog.nodes.length === 0) {
    throw new Error(
      `The live BOM catalog for project ${actualProjectKey} is empty. Register real BOM issues before registering an ECO.`
    );
  }
  const changeReason = input.changeReason;
  if (!isChangeReason(changeReason)) {
    throw new TypeError("changeReason must be a supported ThreadLock change reason.");
  }
  const affectedPartIds = input.affectedPartIds;
  if (
    !Array.isArray(affectedPartIds) ||
    affectedPartIds.length === 0 ||
    !affectedPartIds.every(
      (partId) =>
        typeof partId === "string" &&
        partId.trim().length > 0 &&
        partId === partId.trim()
    ) ||
    new Set(affectedPartIds).size !== affectedPartIds.length
  ) {
    throw new TypeError("affectedPartIds must contain unique, non-empty canonical BOM part IDs.");
  }
  const fffKeys = ["form", "fit", "function", "safetyCritical", "sterilizationImpact"];
  if (!isRecord(input.fffImpact) ||
      Object.keys(input.fffImpact).length !== fffKeys.length ||
      fffKeys.some((key) => !Object.hasOwn(input.fffImpact as object, key)) ||
      !isFffImpact(input.fffImpact)) {
    throw new TypeError("fffImpact must contain exactly the five supported boolean FFF flags.");
  }
  const fffImpact = input.fffImpact as FffImpact;
  if (!isRecord(input.dispositions)) {
    throw new TypeError("dispositions must map canonical BOM part IDs to valid dispositions.");
  }
  const canonicalIds = new Set(catalog.nodes.map((node) => node.partId));
  for (const partId of affectedPartIds) {
    if (!canonicalIds.has(partId)) {
      throw new Error(`Unknown BOM part ID(s): ${partId}.`);
    }
  }
  const dispositions: EcoRecord["dispositions"] = {};
  for (const [partId, disposition] of Object.entries(input.dispositions)) {
    if (!canonicalIds.has(partId)) {
      throw new Error(`Disposition references unknown BOM part ${partId}.`);
    }
    if (!isDisposition(disposition)) {
      throw new TypeError("dispositions must map canonical BOM part IDs to valid dispositions.");
    }
    dispositions[partId] = disposition;
  }
  const desired = {
    projectKey: actualProjectKey,
    changeReason,
    affectedPartIds: [...affectedPartIds],
    fffImpact,
    dispositions
  } satisfies Pick<EcoRecord, "projectKey" | "changeReason" | "affectedPartIds" | "fffImpact" | "dispositions">;
  await updateEcoState(issueKey, (current) => {
    if (current !== null) {
      if (!isEcoRecord(current) || current.issueKey !== issueKey) {
        throw new Error(`ThreadLock ECO state for ${issueKey} is invalid.`);
      }
      if (!sameRegistration(current, desired)) {
        throw new Error(`Jira issue ${issueKey} is already registered with different ECO data.`);
      }
      return current;
    }
    return {
      issueKey,
      projectKey: actualProjectKey,
      ecoCreatedAt: new Date().toISOString(),
      changeReason,
      affectedPartIds: [...affectedPartIds],
      fffImpact: { ...fffImpact },
      dispositions,
      acknowledgedSopVersions: {},
      signOffLedger: []
    } satisfies EcoRecord;
  });
  try {
    await ensureEcoLabel(issueKey);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      message: `ThreadLock ECO state for ${issueKey} is saved.`,
      warning: `ECO state is saved, but the threadlock-eco label was not applied (${detail}). Retry registration to finish discovery.`
    };
  }
  return { message: `Registered Jira issue ${issueKey} as a ThreadLock ECO.` };
}

function toControlEco(issue: JiraIssue, loaded: LoadedEco) {
  const impacted = new Set(loaded.analysis.impactedPartIds);
  const impactedNodes = loaded.catalog.nodes.filter((node) =>
    impacted.has(node.partId)
  );
  const productNames = impactedNodes
    .filter((node) => node.category === "FINISHED_DEVICE")
    .map((node) => node.name);
  const roles = loaded.analysis.requiredApprovalRoles;
  const signoffs = roles.map((role) => {
    const entry = [...loaded.eco.signOffLedger]
      .reverse()
      .find((candidate) => candidate.role === role);
    return {
      role,
      name: entry?.actorDisplayName ?? "",
      status: loaded.analysis.signOffStatus[role],
      ...(entry ? { date: entry.timestamp } : {})
    };
  });
  const sops = loaded.analysis.sopStatuses.map((status) => ({
    id: status.pageId,
    title: status.title,
    revision:
      status.liveVersion === undefined ? "Unavailable" : String(status.liveVersion),
    acknowledged: !status.stale
  }));
  const gate = gateVerdict(loaded.analysis);
  return {
    ecoKey: issue.key,
    title: issue.fields.summary ?? issue.key,
    status: issue.fields.status?.name ?? "Unknown",
    product: productNames.join(", ") || "Unspecified product",
    affectedParts: loaded.analysis.affectedPartIds,
    impactedParts: loaded.analysis.impactedNodes,
    regulatoryTriggers: loaded.analysis.regulatoryTriggers,
    inventoryExposure: loaded.analysis.inventoryExposure.totalExposureUsd,
    affectedUnits: loaded.analysis.inventoryExposure.lines.reduce(
      (total, line) => total + line.totalQuantity,
      0
    ),
    owner: issue.fields.assignee?.displayName ?? "Unassigned",
    ...(issue.fields.updated ? { updatedAt: issue.fields.updated } : {}),
    changeReason: loaded.eco.changeReason,
    fffImpact: JSON.stringify(loaded.eco.fffImpact),
    dispositions: loaded.eco.dispositions,
    blockers: gate.blockingReasons,
    readiness: gate.ready ? 100 : 0,
    signoffs,
    sops,
    ...(loaded.eco.dhfPacketUrl ? { dhfPacketUrl: loaded.eco.dhfPacketUrl } : {})
  };
}

type ControlTowerEco = ReturnType<typeof toControlEco>;
type ControlTowerResult = {
  bomNodes: BomNode[];
  ecos: ControlTowerEco[];
  kpis: { open: number; blocked: number; ready: number; parts: number };
  contextSource: GraphContextStatus["contextSource"];
  graphWarning?: string;
  dataSetup?:
    | { status: "project_required"; message: string }
    | { status: "catalog_missing"; projectKey: string; message: string };
};

function isJiraIssue(value: unknown): value is JiraIssue {
  return (
    isRecord(value) &&
    typeof value.key === "string" &&
    isRecord(value.fields)
  );
}

async function findEcoIssues(projectKey: string): Promise<JiraIssue[]> {
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(projectKey)) {
    throw new TypeError("The Jira project key is invalid.");
  }
  const jql = `project = "${projectKey}" AND labels = threadlock-eco ORDER BY created DESC`;
  const params = new URLSearchParams({
    jql,
    maxResults: "50",
    fields: "summary,status,assignee,updated"
  });
  const response = await api.asUser().requestJira(
    route`/rest/api/3/search/jql?${params}`
  );
  if (!response.ok) {
    throw new Error(`Unable to load ECO issues (HTTP ${response.status}).`);
  }
  const payload: unknown = await response.json();
  if (!isRecord(payload) || !Array.isArray(payload.issues)) {
    throw new Error("Jira returned an invalid ECO search response.");
  }
  return payload.issues.filter(isJiraIssue);
}

async function loadVisibleEcos(
  issues: readonly JiraIssue[],
  projectKey: string,
  catalog: BomCatalog
): Promise<Array<{ issue: JiraIssue; loaded: LoadedEco }>> {
  const results: Array<{ issue: JiraIssue; loaded: LoadedEco }> = [];
  for (let offset = 0; offset < issues.length; offset += 5) {
    const batch = issues.slice(offset, offset + 5);
    const loadedBatch = await Promise.all(
      batch.map(async (issue) => {
        const value = await readEcoState(issue.key);
        if (value === null) return null;
        if (!isEcoRecord(value) || value.issueKey !== issue.key ||
            value.projectKey !== projectKey) {
          throw new Error(`ThreadLock ECO state for ${issue.key} is invalid.`);
        }
        const analyzed = await analyzeEco(value, catalog);
        return {
          issue,
          loaded: { eco: value, catalog, ...analyzed }
        };
      })
    );
    results.push(...loadedBatch.filter((item): item is NonNullable<typeof item> => item !== null));
  }
  return results;
}

export async function getControlTower(input: unknown): Promise<ControlTowerResult> {
  const root = isRecord(input) ? input : {};
  const context = isRecord(root.context) ? root.context : {};
  const extension = isRecord(context.extension) ? context.extension : {};
  const projectContext = isRecord(extension.project) ? extension.project : {};
  const issueContext = isRecord(extension.issue) ? extension.issue : {};
  const issueKey =
    (typeof root.issueKey === "string" && root.issueKey) ||
    (typeof issueContext.key === "string" && issueContext.key) ||
    undefined;
  const projectKey =
    (typeof root.projectKey === "string" && root.projectKey) ||
    (typeof projectContext.key === "string" && projectContext.key) ||
    (issueKey ? await getIssueProject(issueKey) : undefined);
  if (projectKey && !/^[A-Za-z][A-Za-z0-9_]*$/.test(projectKey)) {
    throw new TypeError("The Jira project key is invalid.");
  }
  const graphContext = await readGraphContext();
  const catalogValue = projectKey ? await readBomCatalog(projectKey) : null;
  if (catalogValue !== null && !isBomCatalog(catalogValue)) {
    throw new Error(`The canonical BOM catalog for ${projectKey} is invalid.`);
  }
  const catalog = isBomCatalog(catalogValue) ? catalogValue : { nodes: [] };
  if (projectKey && catalogValue !== null) {
    await assertCatalogSourceVisibility(projectKey, catalog);
  }
  let issues: JiraIssue[] = [];
  if (projectKey && catalogValue !== null) {
    if (issueKey) {
      const currentProjectKey = await getIssueProject(issueKey);
      if (currentProjectKey !== projectKey) {
        throw new Error(`Issue ${issueKey} does not belong to project ${projectKey}.`);
      }
      const response = await api.asUser().requestJira(
        route`/rest/api/3/issue/${issueKey}?fields=summary,status,assignee,updated,project`
      );
      if (response.status === 403 || response.status === 404) {
        throw new Error(`The current user cannot access Jira issue ${issueKey}.`);
      }
      if (!response.ok) {
        throw new Error(`Unable to load Jira issue ${issueKey} (HTTP ${response.status}).`);
      }
      const issue: unknown = await response.json();
      if (isJiraIssue(issue)) issues = [issue];
    } else {
      issues = await findEcoIssues(projectKey);
    }
  }
  const items = projectKey && catalogValue !== null
    ? await loadVisibleEcos(issues, projectKey, catalog)
    : [];
  const ecos = items.map(({ issue, loaded }) => toControlEco(issue, loaded));
  // Released ECOs stay in the list but no longer count toward the totals.
  const openEcos = ecos.filter(
    (_, index) => items[index]?.issue.fields.status?.statusCategory?.key !== "done"
  );
  const blocked = openEcos.filter((eco) => eco.readiness === 0).length;
  return {
    bomNodes: catalog.nodes,
    ecos,
    kpis: {
      open: openEcos.length,
      blocked,
      ready: openEcos.length - blocked,
      parts: new Set(openEcos.flatMap((eco) => eco.impactedParts.map((part) => part.partId))).size
    },
    ...(!projectKey
      ? {
          dataSetup: {
            status: "project_required",
            message: "Open ThreadLock from a Jira project or issue to load live project data."
          }
        }
      : catalogValue === null
        ? {
            dataSetup: {
              status: "catalog_missing",
              projectKey,
              message: `No live BOM catalog is registered for Jira project ${projectKey}. Register real BOM Jira issues to begin.`
            }
          }
        : {}),
    contextSource: graphContext.contextSource,
    ...(graphContext.warning ? { graphWarning: graphContext.warning } : {})
  };
}

/** For the Confluence byline: which visible parts and ECOs rely on this page. */
export async function getSopGovernance(input: unknown) {
  const pageId = requiredString(input, "pageId");
  if (!/^\d+$/.test(pageId)) throw new TypeError("The Confluence page ID is invalid.");
  const parts: Array<{ partId: string; name: string; issueKey: string }> = [];
  const ecos: Array<{ issueKey: string; title: string; acknowledged: boolean }> = [];
  for (const projectKey of await listBomCatalogProjects()) {
    const catalog = await readBomCatalog(projectKey);
    if (!isBomCatalog(catalog)) continue;
    const linked = catalog.nodes.filter((node) =>
      node.linkedSopPages.some((page) => page.pageId === pageId)
    );
    if (linked.length === 0) continue;
    try {
      await assertCatalogSourceVisibility(projectKey, catalog);
    } catch {
      // Say nothing about projects this user cannot fully see.
      continue;
    }
    parts.push(
      ...linked.map((node) => ({
        partId: node.partId,
        name: node.name,
        issueKey: node.sourceIssueKey
      }))
    );
    const issues = await findEcoIssues(projectKey);
    for (const { issue, loaded } of await loadVisibleEcos(issues, projectKey, catalog)) {
      const statuses = loaded.analysis.sopStatuses.filter((sop) => sop.pageId === pageId);
      if (statuses.length === 0) continue;
      ecos.push({
        issueKey: issue.key,
        title: issue.fields.summary ?? issue.key,
        acknowledged: statuses.every((sop) => !sop.stale)
      });
    }
  }
  return { pageId, parts, ecos };
}

export async function analyzeEcoBlastRadius(input: unknown) {
  const issueKey = requireEcoKey(input);
  const loaded = await loadAnalysis(issueKey);
  const graphContext = await readGraphContext();
  return {
    analysis: loaded.analysis,
    contextSource: graphContext.contextSource,
    confluenceStatus: loaded.confluenceStatus,
    message: loaded.analysis.blockers.length === 0
      ? "The ECO blast radius is clear and all required controls are verified."
      : `${loaded.analysis.blockers.length} release blocker(s) found.`,
    ...(graphContext.warning ? { graphWarning: graphContext.warning } : {})
  };
}

export async function verifyEcoReleaseGate(input: unknown) {
  const issueKey = requireEcoKey(input);
  const loaded = await loadAnalysis(issueKey);
  return gateVerdict(loaded.analysis);
}

export async function updateEcoParameters(input: unknown) {
  if (!isRecord(input)) throw new TypeError("Action input must be an object.");
  if (typeof input.parametersJson === "string") {
    let parsedParameters: unknown;
    try {
      parsedParameters = JSON.parse(input.parametersJson) as unknown;
    } catch {
      throw new TypeError("parametersJson must contain valid JSON.");
    }
    if (!isRecord(parsedParameters)) {
      throw new TypeError("parametersJson must be a JSON object.");
    }
    // The JSON must not be able to redirect the update to another issue.
    input = { ...parsedParameters, ...input, ecoKey: requireEcoKey(input) };
  }
  if (!isRecord(input)) throw new TypeError("Action input must be an object.");
  const issueKey = requireEcoKey(input);
  const eco = await loadEco(issueKey);
  await assertIssueEditable(issueKey);
  const catalog = await loadCatalog(eco.projectKey);
  const knownParts = new Set(catalog.nodes.map((node) => node.partId));

  const rawPartIds = input.affectedParts ?? input.affectedPartIds;
  let affectedPartIds: string[] | undefined;
  if (rawPartIds !== undefined) {
    if (
      !Array.isArray(rawPartIds) ||
      rawPartIds.length === 0 ||
      !rawPartIds.every(
        (partId) => typeof partId === "string" && partId.trim().length > 0
      )
    ) {
      throw new TypeError("affectedPartIds must contain at least one valid BOM part ID.");
    }
    affectedPartIds = [...new Set(rawPartIds.map((partId: string) => partId.trim()))];
    const unknownParts = affectedPartIds.filter((partId) => !knownParts.has(partId));
    if (unknownParts.length > 0) {
      throw new Error(`Unknown BOM part ID(s): ${unknownParts.join(", ")}.`);
    }
  }

  const changeReason = input.changeReason;
  if (changeReason !== undefined && !isChangeReason(changeReason)) {
    throw new TypeError("changeReason must be a supported ThreadLock change reason.");
  }

  let fffImpact: unknown = input.fffImpact;
  if (typeof fffImpact === "string") {
    try {
      fffImpact = JSON.parse(fffImpact) as unknown;
    } catch {
      throw new TypeError("fffImpact must be a JSON object with boolean FFF flags.");
    }
  }
  if (fffImpact !== undefined && !isRecord(fffImpact)) {
    throw new TypeError("fffImpact must be a JSON object with boolean FFF flags.");
  }
  const impactChanges = fffImpact;

  const dispositions: EcoRecord["dispositions"] = {};
  if (input.dispositions !== undefined) {
    if (!isRecord(input.dispositions)) {
      throw new TypeError("dispositions must map BOM part IDs to valid dispositions.");
    }
    for (const [partId, disposition] of Object.entries(input.dispositions)) {
      if (!knownParts.has(partId)) {
        throw new Error(`Disposition references unknown BOM part ${partId}.`);
      }
      if (!isDisposition(disposition)) {
        throw new TypeError("dispositions must map BOM part IDs to valid dispositions.");
      }
      dispositions[partId] = disposition;
    }
  }
  if (
    !affectedPartIds &&
    changeReason === undefined &&
    impactChanges === undefined &&
    Object.keys(dispositions).length === 0
  ) {
    throw new TypeError(
      "Provide at least one of affectedPartIds, changeReason, fffImpact, or dispositions."
    );
  }

  let approvalsInvalidated = false;
  await updateEcoState(issueKey, (current) => {
    if (!isEcoRecord(current) || current.issueKey !== issueKey ||
        current.projectKey !== eco.projectKey) {
      throw new Error(`ThreadLock ECO state for ${issueKey} is invalid.`);
    }
    const mergedImpact: unknown = { ...current.fffImpact, ...impactChanges };
    if (!isFffImpact(mergedImpact) || Object.keys(mergedImpact).length !== 5) {
      throw new TypeError(
        "fffImpact accepts only boolean form, fit, function, safetyCritical, and sterilizationImpact flags."
      );
    }
    const next = {
      ...current,
      affectedPartIds: affectedPartIds ?? current.affectedPartIds,
      changeReason: changeReason ?? current.changeReason,
      fffImpact: mergedImpact,
      dispositions: { ...current.dispositions, ...dispositions }
    } satisfies EcoRecord;
    const snapshot = (record: EcoRecord) =>
      calculateBomSnapshotHash(record.affectedPartIds, record.fffImpact, record.dispositions);
    approvalsInvalidated =
      current.signOffLedger.length > 0 && snapshot(current) !== snapshot(next);
    return next;
  });
  return {
    message: approvalsInvalidated
      ? "ECO parameters updated. Earlier sign-offs were for the previous snapshot, so re-approval is required."
      : "ECO parameters updated."
  };
}

async function currentUserIdentity(): Promise<{
  accountId: string;
  displayName: string;
  groupNames: string[];
}> {
  // Reading your own groups here avoids /user/groups, which needs the global
  // "Browse users and groups" permission that ordinary approvers may lack.
  const response = await api.asUser().requestJira(
    route`/rest/api/3/myself?expand=groups`
  );
  if (!response.ok) {
    throw new Error(`Unable to identify the current Jira user (HTTP ${response.status}).`);
  }
  const value: unknown = await response.json();
  if (
    !isRecord(value) ||
    typeof value.accountId !== "string" ||
    typeof value.displayName !== "string"
  ) {
    throw new Error("Jira returned incomplete identity details for the current user.");
  }
  const groups = isRecord(value.groups) ? value.groups.items : undefined;
  if (!Array.isArray(groups)) {
    throw new Error("Jira returned invalid group membership details.");
  }
  return {
    accountId: value.accountId,
    displayName: value.displayName,
    groupNames: groups
      .filter(isRecord)
      .map((group) => group.name)
      .filter((name): name is string => typeof name === "string")
  };
}

function assertRoleMembership(
  groupNames: readonly string[],
  role: SignOffRole
): void {
  const groupName = ROLE_GROUPS[role];
  if (!groupNames.includes(groupName)) {
    throw new Error(`You are not a member of the ${groupName} Jira group.`);
  }
}

async function addAuditComment(
  issueKey: string,
  message: string
): Promise<void> {
  const response = await api.asApp().requestJira(
    route`/rest/api/3/issue/${issueKey}/comment`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        body: {
          type: "doc",
          version: 1,
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: message }]
            }
          ]
        }
      })
    }
  );
  if (!response.ok) {
    throw new Error(`Unable to add the sign-off audit comment (HTTP ${response.status}).`);
  }
}

export async function recordEcoSignoff(input: unknown) {
  if (!isRecord(input)) throw new TypeError("Action input must be an object.");
  const issueKey = requireEcoKey(input);
  if (!isSignOffRole(input.role)) {
    throw new TypeError("role must be a supported ThreadLock sign-off role.");
  }
  const decision =
    input.decision === "APPROVED" || input.decision === "CHANGES_REQUESTED"
      ? input.decision
      : undefined;
  if (!decision) {
    throw new TypeError("decision must be APPROVED or CHANGES_REQUESTED.");
  }
  const rationale =
    typeof input.comment === "string"
      ? input.comment.trim()
      : typeof input.rationale === "string"
        ? input.rationale.trim()
        : "";
  if (!rationale) throw new TypeError("A sign-off rationale is required.");
  if (rationale.length > 2000) {
    throw new RangeError("Sign-off rationale must be 2,000 characters or fewer.");
  }
  const role = input.role;
  const eco = await loadEco(issueKey);
  const [catalog, identity] = await Promise.all([
    loadCatalog(eco.projectKey),
    currentUserIdentity()
  ]);
  assertRoleMembership(identity.groupNames, role);
  let signedSnapshotHash = "";
  const updated = await updateEcoState(issueKey, async (current) => {
    if (!isEcoRecord(current) || current.issueKey !== issueKey ||
        current.projectKey !== eco.projectKey) {
      throw new Error(`ThreadLock ECO state for ${issueKey} is invalid.`);
    }
    const { analysis } = await analyzeEco(current, catalog);
    if (!analysis.requiredApprovalRoles.includes(role)) {
      throw new Error(`${role} is not a required approval role for this ECO.`);
    }
    signedSnapshotHash = analysis.bomSnapshotHash;
    return {
      ...current,
      signOffLedger: appendSignOff(current.signOffLedger, {
        issueKey,
        role,
        actorAccountId: identity.accountId,
        actorDisplayName: identity.displayName,
        decision,
        rationale,
        timestamp: new Date().toISOString(),
        bomSnapshotHash: analysis.bomSnapshotHash
      })
    } satisfies EcoRecord;
  });
  if (!isEcoRecord(updated)) {
    throw new Error(`ThreadLock ECO state for ${issueKey} is invalid after sign-off.`);
  }
  let auditCommentWarning: string | undefined;
  try {
    await addAuditComment(
      issueKey,
      `ThreadLock sign-off: ${role} ${decision} by ${identity.displayName}. Snapshot ${signedSnapshotHash.slice(0, 12)}. Rationale: ${rationale}`
    );
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    auditCommentWarning =
      `The sign-off is saved in ThreadLock's hash-chained ledger, but its Jira audit comment could not be posted (${detail}). Do not retry the sign-off solely to create the comment.`;
  }
  return {
    message: `${role} ${decision === "APPROVED" ? "approval" : "change request"} recorded.`,
    ...(auditCommentWarning ? { warning: auditCommentWarning } : {})
  };
}

export async function acknowledgeSop(input: unknown) {
  if (!isRecord(input)) throw new TypeError("Action input must be an object.");
  const issueKey = requireEcoKey(input);
  const pageId = requiredString(input, "sopId");
  if (input.acknowledged !== true) {
    throw new TypeError("SOP acknowledgement must be explicitly confirmed.");
  }
  await assertIssueEditable(issueKey);
  const loaded = await loadAnalysis(issueKey);
  const livePage = loaded.liveSopPages.find((page) => page.pageId === pageId);
  if (!livePage) {
    throw new Error(
      loaded.confluenceStatus === "confluence_unavailable"
        ? "Confluence is unavailable; the SOP revision cannot be verified."
        : `SOP page ${pageId} is not linked to this ECO's blast radius, or ThreadLock cannot read it in Confluence.`
    );
  }
  await updateEcoState(issueKey, (current) => {
    if (!isEcoRecord(current) || current.issueKey !== issueKey ||
        current.projectKey !== loaded.eco.projectKey) {
      throw new Error(`ThreadLock ECO state for ${issueKey} is invalid.`);
    }
    return {
      ...current,
      acknowledgedSopVersions: {
        ...current.acknowledgedSopVersions,
        [pageId]: livePage.version
      }
    } satisfies EcoRecord;
  });
  return {
    message: `Acknowledged Confluence page version ${livePage.version} for ${pageId}.`
  };
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const FFF_LABELS: Array<[keyof EcoRecord["fffImpact"], string]> = [
  ["form", "Form"],
  ["fit", "Fit"],
  ["function", "Function"],
  ["safetyCritical", "Safety critical"],
  ["sterilizationImpact", "Sterilization impact"]
];

function renderDHFHtml(loaded: LoadedEco): string {
  const { eco, catalog, analysis } = loaded;
  const nodesById = new Map(catalog.nodes.map((node) => [node.partId, node]));
  const bomRows = analysis.impactedNodes
    .map(({ partId, depth }) => {
      const node = nodesById.get(partId);
      if (!node) return "";
      return `<tr><td>${escapeHtml(partId)}</td><td>${escapeHtml(node.name)}</td><td>${escapeHtml(node.revision)}</td><td>${depth}</td><td>${node.category}</td><td>${node.regulatoryProfile}</td></tr>`;
    })
    .join("");
  const inventoryRows = analysis.inventoryExposure.lines
    .map(
      (line) =>
        `<tr><td>${escapeHtml(line.partId)}</td><td>${line.disposition}</td><td>${line.stockOnHand}</td><td>${line.nonCancelablePoQty}</td><td>$${line.extendedCostUsd.toFixed(2)}</td><td>${line.unresolvedAtRisk ? "Unresolved At-Risk Exposure" : ""}</td></tr>`
    )
    .join("");
  const regulatoryRows = analysis.regulatoryTriggers
    .map(
      (trigger) =>
        `<tr><td>${escapeHtml(trigger.standard)}</td><td>${escapeHtml(trigger.reason)}</td></tr>`
    )
    .join("");
  const sopRows = analysis.sopStatuses
    .map(
      (sop) =>
        `<tr><td>${escapeHtml(sop.title)}</td><td>${escapeHtml(sop.pageId)}</td><td>${sop.liveVersion ?? "Unavailable"}</td><td>${sop.stale ? "STALE" : "Verified"}</td></tr>`
    )
    .join("");
  const signatureRows = eco.signOffLedger
    .map(
      (entry) =>
        `<tr><td>${entry.sequence}</td><td>${entry.role}</td><td>${escapeHtml(entry.actorDisplayName)}</td><td>${entry.decision}</td><td>${escapeHtml(entry.timestamp)}</td><td><code>${entry.bomSnapshotHash}</code></td><td><code>${entry.prevEntryHash}</code></td><td><code>${entry.entryHash}</code></td></tr>`
    )
    .join("");
  const impactRows = FFF_LABELS.map(
    ([key, label]) => `<tr><td>${label}</td><td>${eco.fffImpact[key] ? "Yes" : "No"}</td></tr>`
  ).join("");
  const gate = gateVerdict(analysis);
  return `<h1>Design History File Change Evaluation - ${escapeHtml(eco.issueKey)}</h1>
<p>Change reason: ${eco.changeReason}. Created: ${escapeHtml(eco.ecoCreatedAt)}. Snapshot SHA-256: <code>${analysis.bomSnapshotHash}</code>.</p>
<h2>FFF and safety impact</h2><table><tbody><tr><th>Area</th><th>Impacted</th></tr>${impactRows}</tbody></table>
<h2>Impacted BOM</h2><table><tbody><tr><th>Part</th><th>Name</th><th>Revision</th><th>Hop depth</th><th>Category</th><th>Regulatory profile</th></tr>${bomRows}</tbody></table>
<h2>Inventory disposition ledger</h2><p>Total exposure: $${analysis.inventoryExposure.totalExposureUsd.toFixed(2)}; unresolved at-risk exposure: $${analysis.inventoryExposure.unresolvedAtRiskExposureUsd.toFixed(2)}.</p><table><tbody><tr><th>Part</th><th>Disposition</th><th>Stock</th><th>Non-cancelable PO</th><th>Exposure USD</th><th>Note</th></tr>${inventoryRows}</tbody></table>
<h2>Regulatory triggers</h2><table><tbody><tr><th>Requirement</th><th>Rationale</th></tr>${regulatoryRows}</tbody></table>
<h2>SOP revision traceability</h2><table><tbody><tr><th>SOP</th><th>Page ID</th><th>Live version</th><th>Status</th></tr>${sopRows}</tbody></table>
<h2>Cryptographic sign-off ledger</h2><p>Chain integrity: ${analysis.auditVerification.chainIntact ? "VERIFIED" : "INVALID"}; snapshot current: ${analysis.auditVerification.isCurrentSnapshot ? "YES" : "NO"}.</p><table><tbody><tr><th>Sequence</th><th>Role</th><th>Actor</th><th>Decision</th><th>Timestamp</th><th>Snapshot</th><th>Previous hash</th><th>Entry hash</th></tr>${signatureRows}</tbody></table>
<h2>Release gate</h2><p>${gate.ready ? "READY" : "BLOCKED"}: ${escapeHtml(gate.summary)}</p><ul>${gate.blockingReasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join("")}</ul>`;
}

function renderDHFMarkdown(loaded: LoadedEco): string {
  const { eco, analysis } = loaded;
  return [
    `# Design History File Change Evaluation - ${eco.issueKey}`,
    "",
    `Change reason: ${eco.changeReason}`,
    `ECO created at: ${eco.ecoCreatedAt}`,
    `BOM snapshot SHA-256: ${analysis.bomSnapshotHash}`,
    "",
    "## Impacted BOM",
    ...analysis.impactedNodes.map(
      ({ partId, depth }) => `- ${partId} (hop depth ${depth})`
    ),
    "",
    "## Inventory disposition and exposure",
    `Total exposure: $${analysis.inventoryExposure.totalExposureUsd.toFixed(2)} USD`,
    `Unresolved at-risk exposure: $${analysis.inventoryExposure.unresolvedAtRiskExposureUsd.toFixed(2)} USD`,
    ...analysis.inventoryExposure.lines.map(
      (line) =>
        `- ${line.partId}: ${line.disposition}, $${line.extendedCostUsd.toFixed(2)} USD${line.unresolvedAtRisk ? " (unresolved at-risk exposure)" : ""}`
    ),
    "",
    "## Regulatory triggers",
    ...analysis.regulatoryTriggers.map(
      (trigger) => `- ${trigger.standard}: ${trigger.reason}`
    ),
    "",
    "## SOP status",
    ...analysis.sopStatuses.map(
      (sop) => `- ${sop.title} (${sop.pageId}): ${sop.stale ? "STALE" : "verified"}`
    ),
    "",
    "## SHA-256 sign-off ledger",
    ...eco.signOffLedger.map(
      (entry) =>
        `- #${entry.sequence} ${entry.role} ${entry.decision} by ${entry.actorDisplayName}; snapshot ${entry.bomSnapshotHash}; previous ${entry.prevEntryHash}; entry ${entry.entryHash}`
    ),
    "",
    `Release gate: ${gateVerdict(analysis).ready ? "READY" : "BLOCKED"}`,
    ...gateVerdict(analysis).blockingReasons.map((reason) => `- ${reason}`)
  ].join("\n");
}

export async function generateDHFCompliancePacket(input: unknown) {
  if (!isRecord(input)) throw new TypeError("Action input must be an object.");
  const issueKey = requireEcoKey(input);
  const spaceKey = optionalString(input, "spaceKey");
  await assertIssueEditable(issueKey);
  const loaded = await loadAnalysis(issueKey);
  const title = `${issueKey} - DHF Change Evaluation`;
  const result = await publishDHFPage(title, renderDHFHtml(loaded), {
    ...(spaceKey ? { spaceKey: spaceKey.trim() } : {}),
    ...(loaded.eco.dhfPacketPageId
      ? { existingPageId: loaded.eco.dhfPacketPageId }
      : {})
  });
  if (!("pageId" in result)) {
    const markdown = renderDHFMarkdown(loaded);
    await writeDhfFallback(issueKey, {
      markdown,
      bomSnapshotHash: loaded.analysis.bomSnapshotHash,
      generatedAt: new Date().toISOString()
    });
    return {
      status: "markdown_fallback",
      message: "Confluence is unavailable, so nothing was published. The DHF packet was saved on the Jira issue as Markdown.",
      markdown
    };
  }
  await updateEcoState(issueKey, (current) => {
    if (!isEcoRecord(current) || current.issueKey !== issueKey ||
        current.projectKey !== loaded.eco.projectKey) {
      throw new Error(`ThreadLock ECO state for ${issueKey} is invalid.`);
    }
    const {
      dhfPacketMarkdownFallback: _oldMarkdown,
      dhfPacketUrl: _oldPageUrl,
      ...priorEco
    } = current;
    return {
      ...priorEco,
      dhfPacketPageId: result.pageId,
      ...(result.url ? { dhfPacketUrl: result.url } : {}),
      dhfPacketSnapshotHash: loaded.analysis.bomSnapshotHash
    } satisfies EcoRecord;
  });
  return {
    status: "published",
    pageId: result.pageId,
    ...(result.url ? { url: result.url } : {}),
    message: `${result.updated ? "Updated" : "Published"} the DHF packet in Confluence: ${result.url ?? `page ${result.pageId}`}`
  };
}

/**
 * A missing property and an unreadable issue both return 404, so confirm the app
 * can read the issue first. Otherwise a hidden ECO would pass as a normal issue.
 */
export async function hasEcoStateForWorkflow(issueKey: string): Promise<boolean> {
  await getIssueProject(issueKey, "app");
  return (await readEcoState(issueKey)) !== null;
}

export function getReleaseGateForWorkflow(issueKey: string) {
  return loadAnalysis(issueKey, "app").then(({ analysis }) => gateVerdict(analysis));
}
