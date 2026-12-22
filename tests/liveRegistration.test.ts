import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requestJira: vi.fn(),
  readBomCatalog: vi.fn(),
  readBomNode: vi.fn(),
  writeBomNode: vi.fn(),
  updateBomCatalog: vi.fn(),
  readEcoState: vi.fn(),
  updateEcoState: vi.fn(),
  ingestBomCatalog: vi.fn(),
  readGraphContext: vi.fn(),
  resolverHandlers: undefined as Record<string, unknown> | undefined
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

vi.mock("@forge/resolver", () => ({
  makeResolver: (handlers: Record<string, unknown>) => {
    mocks.resolverHandlers = handlers;
    return handlers;
  }
}));

vi.mock("../src/storage/canonicalStore.js", () => ({
  readBomCatalog: mocks.readBomCatalog,
  readBomNode: mocks.readBomNode,
  writeBomNode: mocks.writeBomNode,
  updateBomCatalog: mocks.updateBomCatalog,
  readEcoState: mocks.readEcoState,
  updateEcoState: mocks.updateEcoState
}));

vi.mock("../src/confluence/sopService.js", () => ({
  publishDHFPage: vi.fn(),
  getLiveSopPages: vi.fn(async () => ({ status: "available", pages: [] }))
}));

vi.mock("../src/graph/twgService.js", () => ({
  ingestBomCatalog: mocks.ingestBomCatalog,
  readGraphContext: mocks.readGraphContext
}));

import {
  getControlTower,
  registerBomNode,
  registerEco
} from "../src/actions/ecoActions.js";
import "../src/resolvers/uiResolver.js";

const node = {
  partId: "PART-1",
  name: "Live part",
  revision: "B",
  category: "COMPONENT",
  regulatoryProfile: "STANDARD_COMMERCIAL",
  unitCostUsd: 12,
  reworkUnitCostUsd: 4,
  stockOnHand: 3,
  nonCancelablePoQty: 1,
  parentPartIds: [],
  linkedSopPages: [],
  ownerTeam: "Engineering"
};
const fffImpact = {
  form: false,
  fit: false,
  function: false,
  safetyCritical: false,
  sterilizationImpact: false
};
let persistedBomNode: unknown | null = null;

function jiraIssue(projectKey: string) {
  return {
    status: 200,
    ok: true,
    json: async () => ({ key: "JIRA-1", fields: { project: { key: projectKey } } })
  };
}

describe("live Jira registration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    persistedBomNode = null;
    mocks.requestJira.mockImplementation(async (url: string) => {
      if (url.includes("mypermissions")) {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            permissions: { EDIT_ISSUES: { havePermission: true } }
          })
        };
      }
      if (url.includes("fields=labels")) {
        return { status: 200, ok: true, json: async () => ({ fields: { labels: [] } }) };
      }
      if (url === "/rest/api/3/issue/JIRA-1") {
        return { status: 204, ok: true, json: async () => ({}) };
      }
      if (url.includes("/search/jql") && url.includes("key+in")) {
        return {
          status: 200,
          ok: true,
          json: async () => ({ issues: [{ key: "PROJ-9" }, { key: "JIRA-1" }] })
        };
      }
      return jiraIssue("PROJ");
    });
    mocks.readBomCatalog.mockResolvedValue({
      nodes: [{ ...node, sourceIssueKey: "PROJ-9" }]
    });
    mocks.readBomNode.mockImplementation(async () => persistedBomNode);
    mocks.writeBomNode.mockImplementation(async (_issueKey, value) => {
      persistedBomNode = value;
    });
    mocks.updateBomCatalog.mockImplementation(async (_projectKey, update) =>
      update(null)
    );
    mocks.updateEcoState.mockImplementation(async (_issueKey, update) =>
      update(null)
    );
    mocks.ingestBomCatalog.mockResolvedValue({ status: "not_connected", accepted: 0, rejected: [] });
  });

  it("writes a live issue mapping and only then ingests the project catalog", async () => {
    const calls: string[] = [];
    mocks.readBomCatalog.mockResolvedValue({ nodes: [] });
    mocks.writeBomNode.mockImplementation(async (_issueKey, value) => {
      persistedBomNode = value;
      calls.push("issue-property");
    });
    mocks.updateBomCatalog.mockImplementation(async (_projectKey, update) => {
      const catalog = await update({ nodes: [] });
      calls.push("project-catalog");
      return catalog;
    });
    mocks.ingestBomCatalog.mockImplementation(async () => {
      calls.push("teamwork-graph");
      return { status: "not_connected", accepted: 0, rejected: [] };
    });
    const result = await registerBomNode({
      projectKey: "PROJ",
      issueKey: "JIRA-1",
      node
    });

    expect(mocks.writeBomNode).toHaveBeenCalledWith(
      "JIRA-1",
      { ...node, sourceIssueKey: "JIRA-1" }
    );
    expect(mocks.ingestBomCatalog).toHaveBeenCalledWith([
      { ...node, sourceIssueKey: "JIRA-1" }
    ]);
    expect(calls).toEqual(["issue-property", "project-catalog", "teamwork-graph"]);
    expect(result.catalogNodeCount).toBe(1);
    expect(result.graphSync.warning).toContain("not connected");
  });

  it("updates the mapped issue's live BOM values without creating a duplicate node", async () => {
    const existing = { ...node, sourceIssueKey: "JIRA-1" };
    const updated = { ...node, revision: "C", sourceIssueKey: "JIRA-1" };
    persistedBomNode = existing;
    mocks.readBomCatalog.mockResolvedValue({ nodes: [existing] });
    mocks.updateBomCatalog.mockImplementation(async (_projectKey, update) =>
      update({ nodes: [existing] })
    );

    await registerBomNode({
      projectKey: "PROJ",
      issueKey: "JIRA-1",
      node: { ...node, revision: "C" }
    });

    expect(mocks.writeBomNode).toHaveBeenCalledWith("JIRA-1", updated);
    expect(mocks.ingestBomCatalog).toHaveBeenCalledWith([updated]);
  });

  it("reconciles the project catalog if the issue property changes during registration", async () => {
    const concurrentUpdate = { ...node, revision: "C", sourceIssueKey: "JIRA-1" };
    mocks.readBomCatalog.mockResolvedValue({ nodes: [] });
    let catalogUpdates = 0;
    mocks.updateBomCatalog.mockImplementation(async (_projectKey, update) => {
      const catalog = await update({ nodes: [] });
      catalogUpdates += 1;
      if (catalogUpdates === 1) persistedBomNode = concurrentUpdate;
      return catalog;
    });

    await registerBomNode({ projectKey: "PROJ", issueKey: "JIRA-1", node });

    expect(catalogUpdates).toBe(2);
    expect(mocks.ingestBomCatalog).toHaveBeenCalledWith([concurrentUpdate]);
  });

  it("does not publish the catalog entry when the Jira issue-property write fails", async () => {
    mocks.readBomCatalog.mockResolvedValue({ nodes: [] });
    mocks.writeBomNode.mockRejectedValue(new Error("issue property unavailable"));

    await expect(
      registerBomNode({ projectKey: "PROJ", issueKey: "JIRA-1", node })
    ).rejects.toThrow("issue property unavailable");
    expect(mocks.updateBomCatalog).not.toHaveBeenCalled();
    expect(mocks.ingestBomCatalog).not.toHaveBeenCalled();
  });

  it("uses only the Jira issue's project catalog and creates empty approval state", async () => {
    const result = await registerEco({
      issueKey: "JIRA-1",
      changeReason: "COST_REDUCTION",
      affectedPartIds: ["PART-1"],
      fffImpact,
      dispositions: { "PART-1": "REWORK" }
    });

    expect(mocks.readBomCatalog).toHaveBeenCalledWith("PROJ");
    expect(mocks.updateEcoState).toHaveBeenCalledWith(
      "JIRA-1",
      expect.any(Function)
    );
    const saved = await mocks.updateEcoState.mock.results[0]?.value;
    expect(saved).toMatchObject({
      issueKey: "JIRA-1",
      projectKey: "PROJ",
      signOffLedger: [],
      acknowledgedSopVersions: {}
    });
    expect(result.message).toContain("Registered Jira issue JIRA-1");
    expect(mocks.requestJira).toHaveBeenCalledWith(
      "/rest/api/3/issue/JIRA-1",
      expect.objectContaining({ method: "PUT" })
    );
  });

  it("rejects cross-project mapping and missing edit permission before writing", async () => {
    mocks.requestJira.mockImplementation(async (url: string) => {
      if (url.includes("mypermissions")) {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            permissions: { EDIT_ISSUES: { havePermission: false } }
          })
        };
      }
      return jiraIssue("OTHER");
    });
    await expect(
      registerBomNode({ projectKey: "PROJ", issueKey: "JIRA-1", node })
    ).rejects.toThrow("belongs to OTHER, not PROJ");
    expect(mocks.writeBomNode).not.toHaveBeenCalled();

    await expect(
      registerEco({
        issueKey: "JIRA-1",
        changeReason: "COST_REDUCTION",
        affectedPartIds: ["PART-1"],
        fffImpact,
        dispositions: { "PART-1": "REWORK" }
      })
    ).rejects.toThrow("need Jira edit permission");
    expect(mocks.readBomCatalog).not.toHaveBeenCalled();
  });

  it("rejects a part already mapped to a different Jira issue", async () => {
    mocks.readBomCatalog.mockResolvedValue({ nodes: [] });
    mocks.updateBomCatalog.mockImplementation(async (_projectKey, update) =>
      update({ nodes: [{ ...node, sourceIssueKey: "OTHER-2" }] })
    );
    await expect(
      registerBomNode({ projectKey: "PROJ", issueKey: "JIRA-1", node })
    ).rejects.toThrow("project catalog was not updated");
    expect(mocks.writeBomNode).toHaveBeenCalledWith(
      "JIRA-1",
      { ...node, sourceIssueKey: "JIRA-1" }
    );
    expect(mocks.ingestBomCatalog).not.toHaveBeenCalled();
  });

  it("reports when ECO state saves but Jira label discovery fails", async () => {
    mocks.requestJira.mockImplementation(async (url: string, options?: { method?: string }) => {
      if (url.includes("mypermissions")) {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            permissions: { EDIT_ISSUES: { havePermission: true } }
          })
        };
      }
      if (url.includes("fields=labels")) {
        return { status: 200, ok: true, json: async () => ({ fields: { labels: [] } }) };
      }
      if (url.includes("/search/jql")) {
        return {
          status: 200,
          ok: true,
          json: async () => ({ issues: [{ key: "PROJ-9" }, { key: "JIRA-1" }] })
        };
      }
      if (options?.method === "PUT") {
        return { status: 403, ok: false, json: async () => ({}) };
      }
      return jiraIssue("PROJ");
    });
    const result = await registerEco({
      issueKey: "JIRA-1",
      changeReason: "COST_REDUCTION",
      affectedPartIds: ["PART-1"],
      fffImpact,
      dispositions: { "PART-1": "REWORK" }
    });

    expect(result.message).toContain("state for JIRA-1 is saved");
    expect(result.warning).toContain("label was not applied");
    expect(result.warning).toContain("Retry registration");
  });

  it("returns an explicit setup state for a project without live catalog data", async () => {
    mocks.readBomCatalog.mockResolvedValue(null);
    mocks.readGraphContext.mockResolvedValue({
      contextSource: "canonical-fallback",
      teamworkGraphItemCount: 0
    });
    const result = await getControlTower({ projectKey: "PROJ" });

    expect(result.bomNodes).toEqual([]);
    expect(result.ecos).toEqual([]);
    expect("dataSetup" in result && result.dataSetup.status).toBe("catalog_missing");
    expect("dataSetup" in result && result.dataSetup.message).toContain("Register real BOM Jira issues");
    expect("dataSetup" in result && result.dataSetup.message).not.toContain("demo");
  });

  it("does not expose project BOM data when a source issue is hidden from the caller", async () => {
    mocks.readGraphContext.mockResolvedValue({
      contextSource: "canonical-fallback",
      teamworkGraphItemCount: 0
    });
    mocks.requestJira.mockImplementation(async (url: string) => {
      if (url.includes("/search/jql")) {
        return { status: 200, ok: true, json: async () => ({ issues: [] }) };
      }
      if (url.includes("/issue/PROJ-9")) {
        return { status: 404, ok: false, json: async () => ({}) };
      }
      return jiraIssue("PROJ");
    });

    await expect(getControlTower({ projectKey: "PROJ" })).rejects.toThrow(
      "view every live BOM issue"
    );
  });

  it("limits issue-panel control-tower data to the requested issue", async () => {
    mocks.readEcoState.mockResolvedValue(null);
    mocks.readGraphContext.mockResolvedValue({
      contextSource: "canonical-fallback",
      teamworkGraphItemCount: 0
    });
    const result = await getControlTower({
      projectKey: "PROJ",
      issueKey: "JIRA-1"
    });

    expect(result.bomNodes).toHaveLength(1);
    expect(result.ecos).toEqual([]);
    expect(
      mocks.requestJira.mock.calls.some(
        ([url]) =>
          typeof url === "string" &&
          url.includes("labels+%3D+threadlock-eco")
      )
    ).toBe(false);
    expect(mocks.readEcoState).toHaveBeenCalledWith("JIRA-1");
  });

  it("does not expose simulation or demo-seed resolver endpoints", () => {
    expect(mocks.resolverHandlers).toBeDefined();
    expect(Object.keys(mocks.resolverHandlers ?? {})).not.toContain("simulate-eco-options");
    expect(Object.keys(mocks.resolverHandlers ?? {})).not.toContain("seed-demo-workspace");
    expect(Object.keys(mocks.resolverHandlers ?? {})).not.toContain("reset-demo-workspace");
  });
});
