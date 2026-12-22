import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requestJira: vi.fn(),
  readEcoState: vi.fn(),
  readBomCatalog: vi.fn(),
  updateEcoState: vi.fn(),
  getLiveSopPages: vi.fn()
}));

vi.mock("@forge/api", () => ({
  default: {
    asUser: () => ({ requestJira: mocks.requestJira }),
    asApp: () => ({ requestJira: mocks.requestJira })
  },
  route: (strings: TemplateStringsArray, ...values: unknown[]) =>
    strings.reduce(
      (result, part, index) =>
        `${result}${index > 0 ? String(values[index - 1]) : ""}${part}`,
      ""
    )
}));

vi.mock("../src/storage/canonicalStore.js", () => ({
  readEcoState: mocks.readEcoState,
  readBomCatalog: mocks.readBomCatalog,
  updateEcoState: mocks.updateEcoState
}));

vi.mock("../src/confluence/sopService.js", () => ({
  publishDHFPage: vi.fn(),
  getLiveSopPages: mocks.getLiveSopPages
}));

vi.mock("../src/graph/twgService.js", () => ({
  readGraphContext: vi.fn()
}));

import { recordEcoSignoff } from "../src/actions/ecoActions.js";
import type { EcoRecord } from "../src/domain/types.js";

const currentEco: EcoRecord = {
  issueKey: "ECO-17",
  projectKey: "ECO",
  ecoCreatedAt: "2026-12-15T12:00:00.000Z",
  changeReason: "COST_REDUCTION",
  affectedPartIds: ["PART-A"],
  fffImpact: {
    form: false,
    fit: false,
    function: false,
    safetyCritical: false,
    sterilizationImpact: false
  },
  dispositions: { "PART-A": "UNDECIDED" },
  acknowledgedSopVersions: { "SOP-A": 1 },
  signOffLedger: []
};
const catalog = {
  nodes: [{
    sourceIssueKey: "ECO-18",
    partId: "PART-A",
    name: "Part A",
    revision: "A",
    category: "COMPONENT",
    regulatoryProfile: "STANDARD_COMMERCIAL",
    unitCostUsd: 10,
    reworkUnitCostUsd: 3,
    stockOnHand: 2,
    nonCancelablePoQty: 0,
    parentPartIds: [],
    linkedSopPages: [],
    ownerTeam: "test"
  }]
};

describe("recordEcoSignoff", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requestJira.mockResolvedValue({
      status: 200,
      ok: true,
      json: async () => ({ key: currentEco.issueKey })
    });
    mocks.readEcoState.mockResolvedValue(currentEco);
    mocks.readBomCatalog.mockResolvedValue(catalog);
  });

  it("reports a failed Jira comment without implying the saved sign-off failed", async () => {
      let persisted: unknown;
      mocks.getLiveSopPages.mockResolvedValue({ status: "available", pages: [] });
      mocks.updateEcoState.mockImplementation(async (_issueKey, update) => {
        persisted = await update(currentEco);
        return persisted;
      });
      mocks.requestJira.mockImplementation(async (url: string) => {
        if (url === "/rest/api/3/issue/ECO-17?fields=key,project") {
          return {
            status: 200,
            ok: true,
            json: async () => ({ key: "ECO-17", fields: { project: { key: "ECO" } } })
          };
        }
        if (url.includes("/search/jql")) {
          return {
            status: 200,
            ok: true,
            json: async () => ({ issues: [{ key: "ECO-18" }] })
          };
        }
        if (url === "/rest/api/3/myself?expand=groups") {
          return {
            status: 200,
            ok: true,
            json: async () => ({
              accountId: "approver-1",
              displayName: "Design Approver",
              groups: { size: 1, items: [{ name: "ThreadLock Design Authority" }] }
            })
          };
        }
        if (url === "/rest/api/3/issue/ECO-17/comment") {
          return { status: 503, ok: false, json: async () => ({}) };
        }
        throw new Error(`Unexpected Jira request ${url}`);
      });

      const result = await recordEcoSignoff({
        issueKey: "ECO-17",
        role: "DESIGN_AUTHORITY",
        decision: "APPROVED",
        rationale: "Reviewed the proposed component change."
      });

      expect(result.message).toContain("DESIGN_AUTHORITY approval recorded.");
      expect(result.warning).toContain("saved in ThreadLock's hash-chained ledger");
      expect(result.warning).toContain("could not be posted");
      expect(persisted).toMatchObject({
        issueKey: "ECO-17",
        signOffLedger: [{ role: "DESIGN_AUTHORITY", decision: "APPROVED" }]
      });
      expect(mocks.updateEcoState).toHaveBeenCalledTimes(1);
  });
});
