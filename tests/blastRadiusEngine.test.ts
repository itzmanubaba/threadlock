import { describe, expect, it } from "vitest";
import {
  analyzeBlastRadius,
  calculateBomSnapshotHash,
  type BlastRadiusAnalysisInput,
  type BomNode,
  type EcoRecord
} from "../src/domain/index.js";

function node(
  partId: string,
  parentPartIds: string[] = [],
  overrides: Partial<BomNode> = {}
): BomNode {
  return {
    sourceIssueKey: `BOM-${partId.length}`,
    partId,
    name: `Part ${partId}`,
    revision: "A",
    category: "SUB_ASSEMBLY",
    regulatoryProfile: "FDA_CLASS_II_QMSR",
    unitCostUsd: 0,
    reworkUnitCostUsd: 0,
    stockOnHand: 0,
    nonCancelablePoQty: 0,
    parentPartIds,
    linkedSopPages: [],
    ownerTeam: "engineering",
    ...overrides
  };
}

function eco(overrides: Partial<EcoRecord> = {}): EcoRecord {
  return {
    issueKey: "ECO-1",
    projectKey: "ECO",
    ecoCreatedAt: "2026-12-15T12:00:00.000Z",
    changeReason: "COST_REDUCTION",
    affectedPartIds: ["A"],
    fffImpact: {
      form: false,
      fit: false,
      function: false,
      safetyCritical: false,
      sterilizationImpact: false
    },
    dispositions: {},
    acknowledgedSopVersions: {},
    signOffLedger: [],
    ...overrides
  };
}

function input(
  ecoRecord: EcoRecord,
  nodes: BomNode[],
  liveSopMetadata: BlastRadiusAnalysisInput["liveSopMetadata"] = []
): BlastRadiusAnalysisInput {
  return {
    eco: ecoRecord,
    catalog: { nodes },
    liveSopMetadata
  };
}

describe("analyzeBlastRadius", () => {
  it("traverses a diamond once and terminates on a cycle", () => {
    const result = analyzeBlastRadius(
      input(eco(), [
        node("A", ["B", "C"]),
        node("B", ["D"]),
        node("C", ["D"]),
        node("D", ["A"])
      ])
    );

    expect(result.impactedPartIds).toEqual(["A", "B", "C", "D"]);
    expect(result.impactedNodes).toEqual([
      { partId: "A", depth: 0 },
      { partId: "B", depth: 1 },
      { partId: "C", depth: 1 },
      { partId: "D", depth: 2 }
    ]);
    expect(result.cycleEdges).toEqual([{ from: "D", to: "A" }]);
    expect(result.blockers).toContain("BOM cycle detected: D -> A");
  });

  it("computes disposition-specific USD exposure and restricts safety-critical USE_AS_IS", () => {
    const result = analyzeBlastRadius(
      input(
        eco({
          affectedPartIds: ["A", "B"],
          fffImpact: {
            form: false,
            fit: false,
            function: false,
            safetyCritical: true,
            sterilizationImpact: false
          },
          dispositions: { A: "USE_AS_IS", B: "REWORK" }
        }),
        [
          node("A", [], {
            stockOnHand: 3,
            nonCancelablePoQty: 2,
            unitCostUsd: 2.5,
            reworkUnitCostUsd: 1.25
          }),
          node("B", [], {
            stockOnHand: 1,
            unitCostUsd: 5,
            reworkUnitCostUsd: 2
          })
        ]
      )
    );

    expect(result.inventoryExposure.totalExposureUsd).toBe(2);
    expect(result.inventoryExposure.lines[0]).toMatchObject({
      stockOnHand: 3,
      nonCancelablePoQty: 2,
      extendedCostUsd: 0,
      disposition: "USE_AS_IS",
      dispositionAllowed: false
    });
    expect(result.inventoryExposure.lines[1]).toMatchObject({
      partId: "B",
      disposition: "REWORK",
      extendedCostUsd: 2
    });
    expect(result.blockers).toContain("Safety-critical part A cannot be USE_AS_IS.");
    expect(result.requiredApprovalRoles).toContain("MANUFACTURING");
  });

  it("applies FFF regulatory triggers and compares acknowledged SOP versions to live pages", () => {
    const result = analyzeBlastRadius(
      input(
        eco({
          fffImpact: {
            form: true,
            fit: false,
            function: true,
            safetyCritical: true,
            sterilizationImpact: true
          },
          acknowledgedSopVersions: {
            "page-old": 3,
            "page-current": 2
          }
        }),
        [
          node("A", [], {
            linkedSopPages: [
              { pageId: "page-old", title: "Old SOP", lastVerifiedRevision: "Rev C" },
              { pageId: "page-current", title: "Current SOP" },
              { pageId: "page-missing", title: "Missing SOP" }
            ]
          })
        ],
        [
          {
            pageId: "page-old",
            title: "Old SOP",
            version: 4,
            createdAt: "2020-01-01T00:00:00.000Z"
          },
          {
            pageId: "page-current",
            title: "Current SOP",
            version: 2,
            createdAt: "2020-01-02T00:00:00.000Z"
          }
        ]
      )
    );

    expect(result.regulatoryTriggers.map((trigger) => trigger.id)).toEqual([
      "dhf-change-evaluation",
      "special-510k-assessment"
    ]);
    expect(
      Object.fromEntries(
        result.sopStatuses.map((status) => [status.pageId, status.reason])
      )
    ).toEqual({
      "page-current": undefined,
      "page-missing": "missing",
      "page-old": "not-acknowledged"
    });
  });

  it("computes worst-case scrap exposure for undecided inventory and PPAP triggers", () => {
      const result = analyzeBlastRadius(
        input(
          eco({
            affectedPartIds: ["A"],
            fffImpact: {
              form: true,
              fit: false,
              function: false,
              safetyCritical: false,
              sterilizationImpact: false
            },
            dispositions: { A: "UNDECIDED" }
          }),
          [
            node("A", [], {
              regulatoryProfile: "IATF_16949_PPAP_L3",
              stockOnHand: 10,
              nonCancelablePoQty: 4,
              unitCostUsd: 3,
              reworkUnitCostUsd: 1
            })
          ]
        )
      );
      expect(result.inventoryExposure.totalExposureUsd).toBe(42);
      expect(result.inventoryExposure.unresolvedAtRiskExposureUsd).toBe(42);
      expect(result.regulatoryTriggers.map((trigger) => trigger.id)).toContain(
        "ppap-level-3"
      );
      expect(result.blockers).toContain("Disposition is undecided for A.");
  });

  it("hashes only sorted affected IDs, FFF impact, and sorted dispositions", () => {
    const impact = {
      form: true,
      fit: false,
      function: false,
      safetyCritical: false,
      sterilizationImpact: false
    };
    const first = calculateBomSnapshotHash(
      ["B", "A"],
      impact,
      { B: "REWORK", A: "SCRAP" }
    );
    const sorted = calculateBomSnapshotHash(
      ["A", "B"],
      impact,
      { A: "SCRAP", B: "REWORK" }
    );

    expect(first).toBe(sorted);
  });
});
