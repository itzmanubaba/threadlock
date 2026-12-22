export type Disposition =
  | "USE_AS_IS"
  | "REWORK"
  | "SCRAP"
  | "UNDECIDED";

export type ChangeReason =
  | "COMPONENT_OBSOLESCENCE"
  | "REGULATORY_MANDATE"
  | "CAPA_DEFECT_FIX"
  | "COST_REDUCTION"
  | "FIRMWARE_SECURITY_PATCH";

export type SignOffRole =
  | "DESIGN_AUTHORITY"
  | "MANUFACTURING"
  | "PROCUREMENT"
  | "QUALITY_REGULATORY";

export type SignOffDecision = "APPROVED" | "CHANGES_REQUESTED";
export type BomCategory =
  | "COMPONENT"
  | "FIRMWARE"
  | "PCB_ASSEMBLY"
  | "SUB_ASSEMBLY"
  | "FINISHED_DEVICE";
export type RegulatoryProfile =
  | "FDA_CLASS_II_QMSR"
  | "FDA_CLASS_III_PMA"
  | "ISO_13485_CRITICAL"
  | "IATF_16949_PPAP_L3"
  | "STANDARD_COMMERCIAL";

export type FffImpact = {
  form: boolean;
  fit: boolean;
  function: boolean;
  safetyCritical: boolean;
  sterilizationImpact: boolean;
};

export type LinkedSopPage = {
  pageId: string;
  title: string;
  webUrl?: string;
  lastVerifiedRevision?: string;
};

export type BomNode = {
  sourceIssueKey: string;
  partId: string;
  name: string;
  revision: string;
  category: BomCategory;
  regulatoryProfile: RegulatoryProfile;
  unitCostUsd: number;
  reworkUnitCostUsd: number;
  stockOnHand: number;
  nonCancelablePoQty: number;
  parentPartIds: string[];
  linkedSopPages: LinkedSopPage[];
  ownerTeam: string;
  supplierName?: string;
};

export type BomCatalog = {
  nodes: BomNode[];
};

export type SignOffPayload = {
  issueKey: string;
  role: SignOffRole;
  actorAccountId: string;
  actorDisplayName: string;
  decision: SignOffDecision;
  rationale: string;
  timestamp: string;
  bomSnapshotHash: string;
};

export type SignOffEntry = SignOffPayload & {
  sequence: number;
  prevEntryHash: string;
  entryHash: string;
};

export type EcoRecord = {
  issueKey: string;
  projectKey: string;
  ecoCreatedAt: string;
  changeReason: ChangeReason;
  affectedPartIds: string[];
  fffImpact: FffImpact;
  dispositions: Record<string, Disposition>;
  acknowledgedSopVersions: Record<string, number>;
  dhfPacketPageId?: string;
  dhfPacketUrl?: string;
  dhfPacketMarkdownFallback?: string;
  dhfPacketSnapshotHash?: string;
  signOffLedger: SignOffEntry[];
};

export type LiveSopPageMetadata = {
  pageId: string;
  title: string;
  version: number;
  createdAt: string;
};

export type BlastRadiusAnalysisInput = {
  eco: EcoRecord;
  catalog: BomCatalog;
  liveSopMetadata: LiveSopPageMetadata[];
};

export type InventoryExposureLine = {
  partId: string;
  stockOnHand: number;
  nonCancelablePoQty: number;
  totalQuantity: number;
  unitCostUsd: number;
  reworkUnitCostUsd: number;
  extendedCostUsd: number;
  disposition: Disposition;
  dispositionAllowed: boolean;
  unresolvedAtRisk: boolean;
};

export type InventoryExposure = {
  lines: InventoryExposureLine[];
  totalExposureUsd: number;
  unresolvedAtRiskExposureUsd: number;
};

export type ImpactedBomNode = {
  partId: string;
  depth: number;
};

export type SopPageStatus = {
  pageId: string;
  title: string;
  partId: string;
  expectedVersion?: number;
  liveVersion?: number;
  stale: boolean;
  reason?: "missing" | "not-acknowledged" | "version-mismatch";
};

export type RegulatoryTrigger = {
  id: string;
  standard: string;
  reason: string;
};

export type BlastRadiusAnalysis = {
  issueKey: string;
  affectedPartIds: string[];
  impactedPartIds: string[];
  impactedNodes: ImpactedBomNode[];
  missingPartIds: string[];
  cycleEdges: Array<{ from: string; to: string }>;
  inventoryExposure: InventoryExposure;
  sopStatuses: SopPageStatus[];
  regulatoryTriggers: RegulatoryTrigger[];
  requiredApprovalRoles: SignOffRole[];
  signOffStatus: Record<
    SignOffRole,
    "APPROVED" | "PENDING" | "CHANGES_REQUESTED" | "STALE_REAPPROVAL_REQUIRED"
  >;
  auditVerification: AuditChainVerification;
  blockers: string[];
  bomSnapshotHash: string;
};

export type StaleSignOffEntry = {
  sequence: number;
  entryHash: string;
  bomSnapshotHash: string;
  status: "STALE_SNAPSHOT";
};

export type AuditChainVerification = {
  chainIntact: boolean;
  isCurrentSnapshot: boolean;
  staleEntries: StaleSignOffEntry[];
  errors: string[];
};
