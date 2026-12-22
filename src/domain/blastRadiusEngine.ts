import { sha256 } from "./canonical";
import {
  isBlastRadiusAnalysisInput,
  isDisposition,
  isFffImpact
} from "./guards";
import { verifyAuditChain } from "./auditChain";
import type {
  AuditChainVerification,
  BlastRadiusAnalysis,
  BlastRadiusAnalysisInput,
  BomNode,
  Disposition,
  FffImpact,
  ImpactedBomNode,
  InventoryExposureLine,
  RegulatoryProfile,
  RegulatoryTrigger,
  SignOffRole,
  SopPageStatus
} from "./types";

const ROLE_ORDER: readonly SignOffRole[] = [
  "DESIGN_AUTHORITY",
  "MANUFACTURING",
  "PROCUREMENT",
  "QUALITY_REGULATORY"
];
const REGULATED_PROFILES: ReadonlySet<RegulatoryProfile> = new Set([
  "FDA_CLASS_II_QMSR",
  "FDA_CLASS_III_PMA",
  "ISO_13485_CRITICAL",
  "IATF_16949_PPAP_L3"
]);
const PHYSICAL_CATEGORIES = new Set([
  "COMPONENT",
  "PCB_ASSEMBLY",
  "SUB_ASSEMBLY",
  "FINISHED_DEVICE"
]);

type BomClosure = {
  impactedNodes: ImpactedBomNode[];
  missingPartIds: string[];
  cycleEdges: Array<{ from: string; to: string }>;
  nodesByPartId: Map<string, BomNode>;
};

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function calculateBomSnapshotHash(
  affectedPartIds: readonly string[],
  fffImpact: FffImpact,
  dispositions: Readonly<Record<string, Disposition>>
): string {
  if (
    !affectedPartIds.every(
      (partId) => typeof partId === "string" && partId.trim().length > 0
    ) ||
    !isFffImpact(fffImpact) ||
    typeof dispositions !== "object" ||
    dispositions === null ||
    Array.isArray(dispositions) ||
    !Object.entries(dispositions).every(
      ([partId, disposition]) => partId.trim().length > 0 && isDisposition(disposition)
    )
  ) {
    throw new TypeError("Invalid BOM snapshot hash input.");
  }
  const sortedDispositions = Object.fromEntries(
    Object.entries(dispositions).sort(([a], [b]) => compareText(a, b))
  );
  return sha256({
    affectedPartIds: [...affectedPartIds].sort(compareText),
    fffImpact,
    dispositions: sortedDispositions
  });
}

function findBomClosure(
  input: BlastRadiusAnalysisInput
): BomClosure {
  const nodesByPartId = new Map(
    input.catalog.nodes.map((node) => [node.partId, node])
  );
  const depthByPartId = new Map<string, number>();
  const missingPartIds = new Set<string>();
  const queue = [...new Set(input.eco.affectedPartIds)]
    .sort(compareText)
    .map((partId) => ({ partId, depth: 0 }));

  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const current = queue[cursor];
    if (!current) continue;
    const priorDepth = depthByPartId.get(current.partId);
    if (priorDepth !== undefined && priorDepth <= current.depth) continue;
    const node = nodesByPartId.get(current.partId);
    if (!node) {
      missingPartIds.add(current.partId);
      continue;
    }
    depthByPartId.set(current.partId, current.depth);
    for (const parentPartId of [...node.parentPartIds].sort(compareText)) {
      queue.push({ partId: parentPartId, depth: current.depth + 1 });
    }
  }

  const cycleEdges: Array<{ from: string; to: string }> = [];
  const state = new Map<string, 0 | 1 | 2>();
  for (const root of [...depthByPartId.keys()].sort(compareText)) {
    if ((state.get(root) ?? 0) !== 0) continue;
    const stack: Array<{ partId: string; parentIndex: number; parents: string[] }> = [];
    state.set(root, 1);
    const rootNode = nodesByPartId.get(root);
    stack.push({
      partId: root,
      parentIndex: 0,
      parents: [...(rootNode?.parentPartIds ?? [])].sort(compareText)
    });
    while (stack.length > 0) {
      const current = stack[stack.length - 1];
      if (!current) break;
      if (current.parentIndex >= current.parents.length) {
        state.set(current.partId, 2);
        stack.pop();
        continue;
      }
      const parentPartId = current.parents[current.parentIndex];
      current.parentIndex += 1;
      if (!parentPartId || !depthByPartId.has(parentPartId)) continue;
      const parentState = state.get(parentPartId) ?? 0;
      if (parentState === 1) {
        cycleEdges.push({ from: current.partId, to: parentPartId });
      } else if (parentState === 0) {
        state.set(parentPartId, 1);
        const parentNode = nodesByPartId.get(parentPartId);
        stack.push({
          partId: parentPartId,
          parentIndex: 0,
          parents: [...(parentNode?.parentPartIds ?? [])].sort(compareText)
        });
      }
    }
  }

  const impactedNodes = [...depthByPartId.entries()]
    .map(([partId, depth]) => ({ partId, depth }))
    .sort((a, b) => a.depth - b.depth || compareText(a.partId, b.partId));

  return {
    impactedNodes,
    missingPartIds: [...missingPartIds].sort(compareText),
    cycleEdges: cycleEdges.sort(
      (a, b) => compareText(a.from, b.from) || compareText(a.to, b.to)
    ),
    nodesByPartId
  };
}

function makeExposureLines(
  nodes: readonly BomNode[],
  dispositions: Readonly<Record<string, Disposition>>,
  safetyCritical: boolean
): InventoryExposureLine[] {
  return nodes
    .filter((node) => node.stockOnHand > 0 || node.nonCancelablePoQty > 0)
    .map((node) => {
      const disposition = dispositions[node.partId] ?? "UNDECIDED";
      const dispositionAllowed = !(
        disposition === "USE_AS_IS" && safetyCritical
      );
      const unresolvedAtRisk = disposition === "UNDECIDED";
      let extendedCostUsd = 0;
      if (disposition === "REWORK") {
        extendedCostUsd = node.reworkUnitCostUsd * node.stockOnHand;
      } else if (disposition === "SCRAP" || unresolvedAtRisk) {
        extendedCostUsd =
          node.unitCostUsd * (node.stockOnHand + node.nonCancelablePoQty);
      }
      if (!Number.isFinite(extendedCostUsd)) {
        throw new RangeError(`Inventory exposure overflow for ${node.partId}.`);
      }
      return {
        partId: node.partId,
        stockOnHand: node.stockOnHand,
        nonCancelablePoQty: node.nonCancelablePoQty,
        totalQuantity: node.stockOnHand + node.nonCancelablePoQty,
        unitCostUsd: node.unitCostUsd,
        reworkUnitCostUsd: node.reworkUnitCostUsd,
        extendedCostUsd,
        disposition,
        dispositionAllowed,
        unresolvedAtRisk
      };
    })
    .sort((a, b) => compareText(a.partId, b.partId));
}

function calculateRegulatoryTriggers(
  nodes: readonly BomNode[],
  fffImpact: FffImpact
): RegulatoryTrigger[] {
  const profiles = new Set(nodes.map((node) => node.regulatoryProfile));
  const triggers: RegulatoryTrigger[] = [];
  if (profiles.has("FDA_CLASS_II_QMSR") || profiles.has("FDA_CLASS_III_PMA")) {
    triggers.push({
      id: "dhf-change-evaluation",
      standard: "21 CFR 820 / FDA QMSR (ISO 13485:2016 Clause 7.3.9)",
      reason: "A regulated FDA device is impacted; document the DHF change evaluation."
    });
  }
  if (profiles.has("FDA_CLASS_II_QMSR")) {
    const submissionAssessment =
      fffImpact.function || fffImpact.safetyCritical || fffImpact.sterilizationImpact;
    triggers.push(
      submissionAssessment
        ? {
            id: "special-510k-assessment",
            standard: "FDA Special 510(k)",
            reason:
              "A Class II function, safety-critical, or sterilization impact requires a regulatory submission impact assessment."
          }
        : {
            id: "510k-letter-to-file",
            standard: "FDA 510(k) Letter-to-File",
            reason:
              "Document why the Class II change does not require a new 510(k) submission."
          }
    );
  }
  if (
    profiles.has("IATF_16949_PPAP_L3") &&
    (fffImpact.form || fffImpact.fit || fffImpact.function)
  ) {
    triggers.push({
      id: "ppap-level-3",
      standard: "IATF 16949 Customer PPAP Level 3",
      reason:
        "A form, fit, or function change requires customer PPAP Level 3 re-qualification."
    });
  }
  return triggers;
}

function resolveSopStatuses(
  nodes: readonly BomNode[],
  acknowledgedVersions: Readonly<Record<string, number>>,
  ecoCreatedAt: string,
  liveMetadata: BlastRadiusAnalysisInput["liveSopMetadata"]
): SopPageStatus[] {
  const liveByPageId = new Map(liveMetadata.map((page) => [page.pageId, page]));
  return nodes
    .flatMap((node) =>
      node.linkedSopPages.map((reference): SopPageStatus => {
        const live = liveByPageId.get(reference.pageId);
        const acknowledgedVersion = acknowledgedVersions[reference.pageId];
        if (!live) {
          return {
            pageId: reference.pageId,
            title: reference.title,
            partId: node.partId,
            ...(acknowledgedVersion === undefined
              ? {}
              : { expectedVersion: acknowledgedVersion }),
            stale: true,
            reason: "missing"
          };
        }
        const acknowledgedCurrentVersion =
          acknowledgedVersion !== undefined &&
          acknowledgedVersion >= live.version;
        const updatedAfterEcoWithExplicitAcknowledgment =
          Date.parse(live.createdAt) > Date.parse(ecoCreatedAt) &&
          acknowledgedVersion !== undefined &&
          acknowledgedVersion >= live.version;
        const stale =
          !acknowledgedCurrentVersion &&
          !updatedAfterEcoWithExplicitAcknowledgment;
        return {
          pageId: reference.pageId,
          title: live.title,
          partId: node.partId,
          ...(acknowledgedVersion === undefined
            ? {}
            : { expectedVersion: acknowledgedVersion }),
          liveVersion: live.version,
          stale,
          ...(stale ? { reason: "not-acknowledged" as const } : {})
        };
      })
    )
    .sort(
      (a, b) =>
        compareText(a.pageId, b.pageId) || compareText(a.partId, b.partId)
    );
}

function requiredApprovalRoles(
  nodes: readonly BomNode[],
  inventoryLines: readonly InventoryExposureLine[],
  fffImpact: FffImpact
): SignOffRole[] {
  const roles = new Set<SignOffRole>(["DESIGN_AUTHORITY"]);
  if (nodes.some((node) => PHYSICAL_CATEGORIES.has(node.category))) {
    roles.add("MANUFACTURING");
  }
  if (inventoryLines.some((line) => line.totalQuantity > 0)) {
    roles.add("PROCUREMENT");
  }
  if (
    fffImpact.safetyCritical ||
    nodes.some((node) => REGULATED_PROFILES.has(node.regulatoryProfile))
  ) {
    roles.add("QUALITY_REGULATORY");
  }
  return ROLE_ORDER.filter((role) => roles.has(role));
}

function currentSignOffStatuses(
  input: BlastRadiusAnalysisInput,
  snapshotHash: string,
  requiredRoles: readonly SignOffRole[],
  audit: AuditChainVerification
): Record<SignOffRole, "APPROVED" | "PENDING" | "CHANGES_REQUESTED" | "STALE_REAPPROVAL_REQUIRED"> {
  const result: Record<
    SignOffRole,
    "APPROVED" | "PENDING" | "CHANGES_REQUESTED" | "STALE_REAPPROVAL_REQUIRED"
  > = {
    DESIGN_AUTHORITY: "PENDING",
    MANUFACTURING: "PENDING",
    PROCUREMENT: "PENDING",
    QUALITY_REGULATORY: "PENDING"
  };
  const required = new Set(requiredRoles);
  for (const role of ROLE_ORDER) {
    if (!required.has(role)) continue;
    const entries = input.eco.signOffLedger.filter((entry) => entry.role === role);
    const latest = entries.at(-1);
    if (!latest) continue;
    if (latest.bomSnapshotHash !== snapshotHash || audit.staleEntries.some((entry) => entry.sequence === latest.sequence)) {
      result[role] = "STALE_REAPPROVAL_REQUIRED";
    } else if (audit.chainIntact) {
      result[role] = latest.decision === "APPROVED" ? "APPROVED" : "CHANGES_REQUESTED";
    }
  }
  return result;
}

export function analyzeBlastRadius(
  input: BlastRadiusAnalysisInput
): BlastRadiusAnalysis {
  if (!isBlastRadiusAnalysisInput(input)) {
    throw new TypeError("Invalid blast-radius analysis input.");
  }
  const closure = findBomClosure(input);
  const impactedNodes = closure.impactedNodes
    .map(({ partId }) => closure.nodesByPartId.get(partId))
    .filter((node): node is BomNode => node !== undefined);
  const inventoryLines = makeExposureLines(
    impactedNodes,
    input.eco.dispositions,
    input.eco.fffImpact.safetyCritical
  );
  const totalExposureUsd = inventoryLines.reduce(
    (total, line) => total + line.extendedCostUsd,
    0
  );
  const unresolvedAtRiskExposureUsd = inventoryLines
    .filter((line) => line.unresolvedAtRisk)
    .reduce((total, line) => total + line.extendedCostUsd, 0);
  if (!Number.isFinite(totalExposureUsd)) {
    throw new RangeError("Inventory exposure overflow.");
  }
  const sopStatuses = resolveSopStatuses(
    impactedNodes,
    input.eco.acknowledgedSopVersions,
    input.eco.ecoCreatedAt,
    input.liveSopMetadata
  );
  const regulatoryTriggers = calculateRegulatoryTriggers(
    impactedNodes,
    input.eco.fffImpact
  );
  const requiredRoles = requiredApprovalRoles(
    impactedNodes,
    inventoryLines,
    input.eco.fffImpact
  );
  const bomSnapshotHash = calculateBomSnapshotHash(
    input.eco.affectedPartIds,
    input.eco.fffImpact,
    input.eco.dispositions
  );
  const auditVerification = verifyAuditChain(
    input.eco.issueKey,
    input.eco.signOffLedger,
    bomSnapshotHash
  );
  const signOffStatus = currentSignOffStatuses(
    input,
    bomSnapshotHash,
    requiredRoles,
    auditVerification
  );
  const dispositions = input.eco.dispositions;
  const blockers = [
    ...closure.missingPartIds.map((partId) => `Missing BOM part: ${partId}`),
    ...closure.cycleEdges.map(
      ({ from, to }) => `BOM cycle detected: ${from} -> ${to}`
    ),
    ...closure.impactedNodes
      .filter(({ partId }) => (dispositions[partId] ?? "UNDECIDED") === "UNDECIDED")
      .map(({ partId }) => `Disposition is undecided for ${partId}.`),
    ...closure.impactedNodes
      .filter(
        ({ partId }) =>
          input.eco.fffImpact.safetyCritical &&
          dispositions[partId] === "USE_AS_IS"
      )
      .map(({ partId }) => `Safety-critical part ${partId} cannot be USE_AS_IS.`),
    ...sopStatuses
      .filter((sop) => sop.stale)
      .map((sop) => `SOP page ${sop.pageId} for ${sop.partId} is stale (${sop.reason}).`),
    ...auditVerification.errors.map((error) => `Sign-off chain: ${error}`),
    ...requiredRoles
      .filter((role) => signOffStatus[role] !== "APPROVED")
      .map((role) => {
        const status = signOffStatus[role];
        return status === "CHANGES_REQUESTED"
          ? `${role} requested changes.`
          : status === "STALE_REAPPROVAL_REQUIRED"
            ? `${role} approval requires re-approval for the current BOM snapshot.`
            : `Missing ${role} approval.`;
      })
  ];

  return {
    issueKey: input.eco.issueKey,
    affectedPartIds: [...new Set(input.eco.affectedPartIds)].sort(compareText),
    impactedPartIds: closure.impactedNodes.map((node) => node.partId),
    impactedNodes: closure.impactedNodes,
    missingPartIds: closure.missingPartIds,
    cycleEdges: closure.cycleEdges,
    inventoryExposure: {
      lines: inventoryLines,
      totalExposureUsd,
      unresolvedAtRiskExposureUsd
    },
    sopStatuses,
    regulatoryTriggers,
    requiredApprovalRoles: requiredRoles,
    signOffStatus,
    auditVerification,
    blockers: [...new Set(blockers)].sort(compareText),
    bomSnapshotHash
  };
}
