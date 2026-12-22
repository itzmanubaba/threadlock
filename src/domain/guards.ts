import type {
  BlastRadiusAnalysisInput,
  BomCatalog,
  BomNode,
  ChangeReason,
  Disposition,
  EcoRecord,
  FffImpact,
  LinkedSopPage,
  LiveSopPageMetadata,
  SignOffEntry,
  SignOffPayload,
  SignOffRole
} from "./types";

const DISPOSITIONS: readonly Disposition[] = [
  "USE_AS_IS",
  "REWORK",
  "SCRAP",
  "UNDECIDED"
];
const CHANGE_REASONS: readonly ChangeReason[] = [
  "COMPONENT_OBSOLESCENCE",
  "REGULATORY_MANDATE",
  "CAPA_DEFECT_FIX",
  "COST_REDUCTION",
  "FIRMWARE_SECURITY_PATCH"
];
const SIGN_OFF_ROLES: readonly SignOffRole[] = [
  "DESIGN_AUTHORITY",
  "MANUFACTURING",
  "PROCUREMENT",
  "QUALITY_REGULATORY"
];
const BOM_CATEGORIES = [
  "COMPONENT",
  "FIRMWARE",
  "PCB_ASSEMBLY",
  "SUB_ASSEMBLY",
  "FINISHED_DEVICE"
] as const;
const REGULATORY_PROFILES = [
  "FDA_CLASS_II_QMSR",
  "FDA_CLASS_III_PMA",
  "ISO_13485_CRITICAL",
  "IATF_16949_PPAP_L3",
  "STANDARD_COMMERCIAL"
] as const;
const GENESIS_HASH = "GENESIS_THREADLOCK_QMSR_V1";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function isFiniteNonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isIsoTimestamp(value: unknown): value is string {
  return (
    typeof value === "string" &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value
  );
}

export function isDisposition(value: unknown): value is Disposition {
  return typeof value === "string" && DISPOSITIONS.includes(value as Disposition);
}

export function isChangeReason(value: unknown): value is ChangeReason {
  return typeof value === "string" && CHANGE_REASONS.includes(value as ChangeReason);
}

export function isSignOffRole(value: unknown): value is SignOffRole {
  return typeof value === "string" && SIGN_OFF_ROLES.includes(value as SignOffRole);
}

export function isFffImpact(value: unknown): value is FffImpact {
  return (
    isRecord(value) &&
    typeof value.form === "boolean" &&
    typeof value.fit === "boolean" &&
    typeof value.function === "boolean" &&
    typeof value.safetyCritical === "boolean" &&
    typeof value.sterilizationImpact === "boolean"
  );
}

export function isLinkedSopPage(value: unknown): value is LinkedSopPage {
  return (
    isRecord(value) &&
    isNonEmptyString(value.pageId) &&
    isNonEmptyString(value.title) &&
    (value.webUrl === undefined || isNonEmptyString(value.webUrl)) &&
    (value.lastVerifiedRevision === undefined ||
      isNonEmptyString(value.lastVerifiedRevision))
  );
}

export function isBomNode(value: unknown): value is BomNode {
  return (
    isRecord(value) &&
    isNonEmptyString(value.sourceIssueKey) &&
    /^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(value.sourceIssueKey) &&
    isNonEmptyString(value.partId) &&
    isNonEmptyString(value.name) &&
    isNonEmptyString(value.revision) &&
    typeof value.category === "string" &&
    BOM_CATEGORIES.includes(value.category as (typeof BOM_CATEGORIES)[number]) &&
    typeof value.regulatoryProfile === "string" &&
    REGULATORY_PROFILES.includes(
      value.regulatoryProfile as (typeof REGULATORY_PROFILES)[number]
    ) &&
    isFiniteNonNegativeNumber(value.unitCostUsd) &&
    isFiniteNonNegativeNumber(value.reworkUnitCostUsd) &&
    isFiniteNonNegativeNumber(value.stockOnHand) &&
    isFiniteNonNegativeNumber(value.nonCancelablePoQty) &&
    Number.isFinite(
      (value.stockOnHand + value.nonCancelablePoQty) *
        Math.max(value.unitCostUsd, value.reworkUnitCostUsd)
    ) &&
    Array.isArray(value.parentPartIds) &&
    value.parentPartIds.every(isNonEmptyString) &&
    Array.isArray(value.linkedSopPages) &&
    value.linkedSopPages.every(isLinkedSopPage) &&
    isNonEmptyString(value.ownerTeam) &&
    (value.supplierName === undefined || isNonEmptyString(value.supplierName))
  );
}

export function isBomCatalog(value: unknown): value is BomCatalog {
  if (!isRecord(value) || !Array.isArray(value.nodes) || !value.nodes.every(isBomNode)) {
    return false;
  }
  const partIds = value.nodes.map((node) => (node as BomNode).partId);
  return new Set(partIds).size === partIds.length;
}

export function isSignOffPayload(value: unknown): value is SignOffPayload {
  return (
    isRecord(value) &&
    isNonEmptyString(value.issueKey) &&
    isSignOffRole(value.role) &&
    isNonEmptyString(value.actorAccountId) &&
    isNonEmptyString(value.actorDisplayName) &&
    (value.decision === "APPROVED" || value.decision === "CHANGES_REQUESTED") &&
    typeof value.rationale === "string" &&
    isIsoTimestamp(value.timestamp) &&
    typeof value.bomSnapshotHash === "string" &&
    /^[a-f0-9]{64}$/i.test(value.bomSnapshotHash)
  );
}

export function isSignOffEntry(value: unknown): value is SignOffEntry {
  if (!isSignOffPayload(value) || !isRecord(value)) return false;
  const entry = value as SignOffPayload & Record<string, unknown>;
  return (
    Number.isInteger(entry.sequence) &&
    (entry.sequence as number) > 0 &&
    (entry.prevEntryHash === GENESIS_HASH ||
      (typeof entry.prevEntryHash === "string" &&
        /^[a-f0-9]{64}$/i.test(entry.prevEntryHash))) &&
    typeof entry.entryHash === "string" &&
    /^[a-f0-9]{64}$/i.test(entry.entryHash)
  );
}

export function isEcoRecord(value: unknown): value is EcoRecord {
  if (
    !isRecord(value) ||
    !isNonEmptyString(value.issueKey) ||
    !/^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(value.issueKey) ||
    !isNonEmptyString(value.projectKey) ||
    !/^[A-Za-z][A-Za-z0-9_]*$/.test(value.projectKey) ||
    !isIsoTimestamp(value.ecoCreatedAt) ||
    !isChangeReason(value.changeReason) ||
    !Array.isArray(value.affectedPartIds) ||
    !value.affectedPartIds.every(isNonEmptyString) ||
    new Set(value.affectedPartIds).size !== value.affectedPartIds.length ||
    !isFffImpact(value.fffImpact) ||
    !isRecord(value.dispositions) ||
    !Object.values(value.dispositions).every(isDisposition) ||
    !isRecord(value.acknowledgedSopVersions) ||
    !Object.values(value.acknowledgedSopVersions).every(
      (version) => Number.isInteger(version) && (version as number) >= 0
    ) ||
    !Array.isArray(value.signOffLedger) ||
    !value.signOffLedger.every(isSignOffEntry) ||
    (value.dhfPacketPageId !== undefined && !isNonEmptyString(value.dhfPacketPageId)) ||
    (value.dhfPacketUrl !== undefined && !isNonEmptyString(value.dhfPacketUrl)) ||
    (value.dhfPacketMarkdownFallback !== undefined &&
      typeof value.dhfPacketMarkdownFallback !== "string") ||
    (value.dhfPacketSnapshotHash !== undefined &&
      (typeof value.dhfPacketSnapshotHash !== "string" ||
        !/^[a-f0-9]{64}$/i.test(value.dhfPacketSnapshotHash)))
  ) {
    return false;
  }
  return true;
}

export function isLiveSopPageMetadata(
  value: unknown
): value is LiveSopPageMetadata {
  return (
    isRecord(value) &&
    isNonEmptyString(value.pageId) &&
    isNonEmptyString(value.title) &&
    Number.isInteger(value.version) &&
    (value.version as number) >= 0 &&
    isIsoTimestamp(value.createdAt)
  );
}

export function isBlastRadiusAnalysisInput(
  value: unknown
): value is BlastRadiusAnalysisInput {
  return (
    isRecord(value) &&
    isEcoRecord(value.eco) &&
    isBomCatalog(value.catalog) &&
    Array.isArray(value.liveSopMetadata) &&
    value.liveSopMetadata.every(isLiveSopPageMetadata)
  );
}
