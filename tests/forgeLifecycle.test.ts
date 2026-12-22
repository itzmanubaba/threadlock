import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Fakes only Atlassian's HTTP and graph clients, so these tests cover the real
 * storage, Confluence, connector, action, and validator code together.
 */
const site = vi.hoisted(() => ({
  appProps: new Map<string, unknown>(),
  issueProps: new Map<string, unknown>(),
  issues: new Set<string>(),
  pages: new Map<string, { title: string; version: number; body: string; status: string }>(),
  spaces: [{ id: "10", key: "QMS" }],
  groups: [] as string[],
  canEdit: true,
  isAdmin: true,
  userAvailable: true,
  appCanBrowse: true,
  confluence: true,
  confluenceStatus: 200,
  searchIndexed: true,
  released: false,
  graphReady: false,
  graphObjects: [] as Array<{ id: string }>,
  log: [] as string[]
}));

vi.mock("@forge/api", () => {
  class RequestProductNotAllowedError extends Error {}
  const reply = (status: number, body: unknown = {}) => ({
    status,
    ok: status >= 200 && status < 300,
    headers: { get: () => null },
    json: async () => structuredClone(body),
    text: async () => JSON.stringify(body)
  });
  type Options = { method?: string; body?: string };

  function property(store: Map<string, unknown>, key: string, options?: Options) {
    const method = options?.method ?? "GET";
    if (method === "PUT") {
      store.set(key, JSON.parse(options?.body ?? "null"));
      return reply(200);
    }
    if (!store.has(key)) return reply(404);
    if (method === "DELETE") {
      store.delete(key);
      return reply(204);
    }
    // Live Jira returns app property values as JSON text.
    const value = store.get(key);
    return reply(200, { key, value: store === site.appProps ? JSON.stringify(value) : value });
  }

  async function jira(as: "user" | "app", url: string, options?: Options) {
    site.log.push(`${as} ${options?.method ?? "GET"} ${url}`);
    if (as === "user" && !site.userAvailable) throw new Error("No user context.");
    const parsed = new URL(url, "https://site.test");
    const path = parsed.pathname;
    if (path === "/rest/forge/1/app/properties" && as === "app") {
      return reply(200, { keys: [...site.appProps.keys()].map((key) => ({ key })) });
    }
    const app = /^\/rest\/forge\/1\/app\/properties\/(.+)$/.exec(path);
    if (app?.[1] && as === "app") return property(site.appProps, app[1], options);
    if (path === "/rest/api/3/mypermissions") {
      return reply(200, {
        permissions: {
          EDIT_ISSUES: { havePermission: site.canEdit },
          ADMINISTER_PROJECTS: { havePermission: site.isAdmin }
        }
      });
    }
    if (path === "/rest/api/3/myself") {
      return reply(200, {
        accountId: "user-1",
        displayName: "Reviewer",
        ...(parsed.searchParams.get("expand") === "groups"
          ? { groups: { items: site.groups.map((name) => ({ name })) } }
          : {})
      });
    }
    if (path === "/rest/api/3/serverInfo") return reply(200, { baseUrl: "https://site.test" });
    if (path === "/rest/api/3/project/MED/statuses") {
      const done = { id: "5", name: "Done", statusCategory: { key: "done" } };
      const open = { id: "4", name: "In Progress", statusCategory: { key: "indeterminate" } };
      return reply(200, [{ name: "Task", statuses: [open, done] }]);
    }
    if (path === "/rest/api/3/search/jql") {
      const jql = parsed.searchParams.get("jql") ?? "";
      const keys = /key in \(([^)]*)\)/.exec(jql)?.[1]?.split(",");
      if (keys?.some((key) => !site.issues.has(key))) return reply(400);
      const found = keys
        ? keys.filter(() => site.searchIndexed)
        : [...site.issues].filter((key) => site.issueProps.has(`${key}/threadlock.eco.state`));
      return reply(200, { issues: found.map((key) => ({
          key,
          fields: {
            summary: key,
            ...(site.released ? { status: { name: "Done", statusCategory: { key: "done" } } } : {})
          }
        })) });
    }
    const issue = /^\/rest\/api\/3\/issue\/([^/]+)(?:\/properties\/(.+)|\/comment)?$/.exec(path);
    if (issue?.[1]) {
      const visible = as === "user" || site.appCanBrowse;
      if (!site.issues.has(issue[1]) || !visible) return reply(404);
      if (issue[2]) return property(site.issueProps, `${issue[1]}/${issue[2]}`, options);
      return reply(200, {
        key: issue[1],
        fields: { project: { key: "MED" }, labels: [], summary: issue[1] }
      });
    }
    return reply(404);
  }

  async function confluence(url: string, options?: Options) {
    site.log.push(`confluence ${options?.method ?? "GET"} ${url}`);
    if (!site.confluence) throw new RequestProductNotAllowedError();
    if (site.confluenceStatus !== 200) return reply(site.confluenceStatus);
    const parsed = new URL(url, "https://site.test");
    const view = (id: string) => {
      const page = site.pages.get(id)!;
      return {
        id,
        status: page.status,
        title: page.title,
        version: { number: page.version, createdAt: "2026-12-01T10:00:00Z" },
        _links: { base: "https://site.test/wiki", webui: `/pages/${id}` }
      };
    };
    if (parsed.pathname === "/wiki/api/v2/spaces") {
      const key = parsed.searchParams.get("keys");
      return reply(200, { results: site.spaces.filter((space) => !key || space.key === key) });
    }
    const body = options?.body ? JSON.parse(options.body) : undefined;
    if (parsed.pathname === "/wiki/api/v2/pages" && options?.method === "POST") {
      if ([...site.pages.values()].some((page) => page.title === body.title && page.status === "current")) {
        return reply(400, { message: "A page with this title already exists" });
      }
      const id = String(900 + site.pages.size);
      site.pages.set(id, { title: body.title, version: 1, body: body.body.value, status: "current" });
      return reply(200, view(id));
    }
    const id = /^\/wiki\/api\/v2\/pages\/(\d+)$/.exec(parsed.pathname)?.[1];
    if (!id || !site.pages.has(id)) return reply(404);
    if (options?.method === "PUT") {
      const page = site.pages.get(id)!;
      if (body.version.number !== page.version + 1) return reply(409);
      site.pages.set(id, { ...page, version: body.version.number, body: body.body.value });
    }
    return reply(200, view(id));
  }

  const client = (as: "user" | "app") => ({
    requestJira: (url: string, options?: Options) => jira(as, url, options),
    requestConfluence: confluence,
    requestTeamworkGraph: async (query: string, variables: { userId?: string }) => {
      if (!site.graphReady) return reply(503);
      return /^query [a-z]{3,}_[A-Za-z]{4,}\(/.test(query) && query.includes("atlassianUserAssignedJiraWorkItems(userId: $userId") &&
        variables.userId === "ari:cloud:identity::user/user-1"
        ? reply(200, {
            data: { atlassianUserAssignedJiraWorkItems: { edges: [{ node: { id: "ari:issue/1" } }] } }
          })
        : reply(200, { errors: [{ message: "Unknown field" }] });
    }
  });
  return {
    default: { asUser: () => client("user"), asApp: () => client("app") },
    RequestProductNotAllowedError,
    route: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((out, part, i) => `${out}${i > 0 ? String(values[i - 1]) : ""}${part}`, "")
  };
});

vi.mock("@forge/teamwork-graph", () => ({
  graph: {
    setObjects: async ({ objects }: { objects: Array<{ id: string }> }) => {
      site.graphObjects.push(...objects);
      return { success: true, results: { accepted: objects, rejected: [] } };
    },
    getObjectByExternalId: async ({ externalId }: { externalId: string }) => ({
      success: true,
      object: { id: `ari:${externalId}` }
    }),
    setRelationships: async () => ({ success: true })
  }
}));

import {
  acknowledgeSop,
  generateDHFCompliancePacket,
  getControlTower,
  getSopGovernance,
  recordEcoSignoff,
  registerBomNode,
  registerEco,
  removeBomNode,
  updateEcoParameters,
  verifyEcoReleaseGate
} from "../src/actions/ecoActions.js";
import { graphConnector, releaseValidator } from "../src/index.js";

const ALL_GROUPS = [
  "ThreadLock Design Authority",
  "ThreadLock Manufacturing",
  "ThreadLock Procurement",
  "ThreadLock Quality Regulatory"
];
const ROLES = ["DESIGN_AUTHORITY", "MANUFACTURING", "PROCUREMENT", "QUALITY_REGULATORY"];
const noImpact = {
  form: false,
  fit: false,
  function: false,
  safetyCritical: false,
  sterilizationImpact: false
};
const transition = { issue: { key: "MED-3" }, transition: { to: { id: "5" } } };

function bom(partId: string, parentPartIds: string[], linkedSopPages: unknown[] = []) {
  return {
    partId,
    name: partId,
    revision: "A",
    category: "COMPONENT",
    regulatoryProfile: "FDA_CLASS_II_QMSR",
    unitCostUsd: 2,
    reworkUnitCostUsd: 1,
    stockOnHand: 5,
    nonCancelablePoQty: 0,
    parentPartIds,
    linkedSopPages,
    ownerTeam: "Engineering"
  };
}

async function setUpEco() {
  await registerBomNode({
    projectKey: "MED",
    issueKey: "MED-1",
    node: bom("VALVE", ["PUMP"], [{ pageId: "77", title: "Valve SOP" }])
  });
  await registerBomNode({ projectKey: "MED", issueKey: "MED-2", node: bom("PUMP", []) });
  await registerEco({
    issueKey: "MED-3",
    changeReason: "COST_REDUCTION",
    affectedPartIds: ["VALVE"],
    fffImpact: noImpact,
    dispositions: { VALVE: "REWORK" }
  });
}

async function makeReady() {
  await updateEcoParameters({ issueKey: "MED-3", dispositions: { PUMP: "USE_AS_IS" } });
  await acknowledgeSop({ issueKey: "MED-3", sopId: "77", acknowledged: true });
  for (const role of ROLES) {
    await recordEcoSignoff({ issueKey: "MED-3", role, decision: "APPROVED", rationale: "Reviewed." });
  }
}

beforeEach(() => {
  site.appProps.clear();
  site.issueProps.clear();
  site.issues = new Set(["MED-1", "MED-2", "MED-3"]);
  site.pages = new Map([["77", { title: "Valve SOP", version: 4, body: "", status: "current" }]]);
  site.spaces = [{ id: "10", key: "QMS" }];
  site.groups = [...ALL_GROUPS];
  site.canEdit = true;
  site.isAdmin = true;
  site.userAvailable = true;
  site.appCanBrowse = true;
  site.confluence = true;
  site.confluenceStatus = 200;
  site.searchIndexed = true;
  site.released = false;
  site.graphReady = false;
  site.graphObjects = [];
  site.log = [];
});

describe("ECO lifecycle over the Forge HTTP layer", () => {
  it("stores the catalog at the Forge app-property endpoint", async () => {
    await setUpEco();
    expect(site.appProps.has("threadlock.bom.catalog.MED")).toBe(true);
    expect(site.log.some((line) => line.includes("/rest/api/3/app/properties"))).toBe(false);
  });

  it("exposes upstream parts so an ECO with a parent assembly can reach ready", async () => {
    await setUpEco();
    const before = await getControlTower({ projectKey: "MED" });
    expect(before.ecos[0]?.impactedParts).toEqual([
      { partId: "VALVE", depth: 0 },
      { partId: "PUMP", depth: 1 }
    ]);
    expect(before.ecos[0]?.blockers).toContain("Disposition is undecided for PUMP.");
    await makeReady();
    await expect(verifyEcoReleaseGate({ issueKey: "MED-3" })).resolves.toMatchObject({
      ready: true,
      blockingReasons: []
    });
  });

  it("runs the workflow validator without a user context", async () => {
    await setUpEco();
    site.userAvailable = false;
    const blocked = await releaseValidator(transition);
    expect(blocked.result).toBe(false);
    expect(blocked.errorMessage).toContain("Missing DESIGN_AUTHORITY approval.");

    site.userAvailable = true;
    await makeReady();
    site.userAvailable = false;
    await expect(releaseValidator(transition)).resolves.toEqual({ result: true });
  });

  it("keeps released ECOs in the list but out of the totals", async () => {
    await setUpEco();
    expect((await getControlTower({ projectKey: "MED" })).kpis).toEqual({
      open: 1, blocked: 1, ready: 0, parts: 2
    });
    await makeReady();
    expect((await getControlTower({ projectKey: "MED" })).kpis).toEqual({
      open: 1, blocked: 0, ready: 1, parts: 2
    });
    site.released = true;
    const tower = await getControlTower({ projectKey: "MED" });
    expect(tower.ecos).toHaveLength(1);
    expect(tower.kpis).toEqual({ open: 0, blocked: 0, ready: 0, parts: 0 });
  });

  it("lets a blocked ECO move to a status that is not a release", async () => {
    await setUpEco();
    await expect(
      releaseValidator({ issue: { key: "MED-3" }, transition: { to: { id: "4" } } })
    ).resolves.toEqual({ result: true });
  });

  it("fails closed when the app cannot read the issue", async () => {
    await setUpEco();
    site.appCanBrowse = false;
    const verdict = await releaseValidator(transition);
    expect(verdict.result).toBe(false);
    expect(verdict.errorMessage).toContain("cannot access");
  });

  it("requires re-approval after a snapshot change and merges partial updates", async () => {
    await setUpEco();
    await makeReady();
    const result = await updateEcoParameters({
      issueKey: "MED-3",
      parametersJson: JSON.stringify({ ecoKey: "MED-1", issueKey: "MED-1", fffImpact: { form: true } })
    });
    expect(result.message).toContain("re-approval is required");
    expect(site.issueProps.get("MED-3/threadlock.eco.state")).toMatchObject({
      changeReason: "COST_REDUCTION",
      fffImpact: { ...noImpact, form: true },
      dispositions: { VALVE: "REWORK", PUMP: "USE_AS_IS" }
    });
    const gate = await verifyEcoReleaseGate({ issueKey: "MED-3" });
    expect(gate.ready).toBe(false);
  });

  it("rejects changes from people without edit permission or the approval group", async () => {
    await setUpEco();
    site.canEdit = false;
    const input = { issueKey: "MED-3" };
    await expect(updateEcoParameters({ ...input, changeReason: "CAPA_DEFECT_FIX" })).rejects.toThrow("edit permission");
    await expect(acknowledgeSop({ ...input, sopId: "77", acknowledged: true })).rejects.toThrow("edit permission");
    await expect(generateDHFCompliancePacket(input)).rejects.toThrow("edit permission");
    site.groups = [];
    await expect(
      recordEcoSignoff({ ...input, role: "MANUFACTURING", decision: "APPROVED", rationale: "x" })
    ).rejects.toThrow("not a member");
  });

  it("republishes the DHF packet as a new version of the same page", async () => {
    await setUpEco();
    const first = await generateDHFCompliancePacket({ issueKey: "MED-3" });
    const second = await generateDHFCompliancePacket({ issueKey: "MED-3" });
    if (!("pageId" in first)) throw new Error("Expected a published page.");
    expect(second).toMatchObject({ status: "published", pageId: first.pageId });
    expect(site.pages.get(first.pageId)?.version).toBe(2);
  });

  it("asks for a space instead of guessing, and falls back without Confluence", async () => {
    await setUpEco();
    site.spaces = [{ id: "10", key: "QMS" }, { id: "11", key: "HR" }];
    await expect(generateDHFCompliancePacket({ issueKey: "MED-3" })).rejects.toThrow("several Confluence spaces");
    await expect(
      generateDHFCompliancePacket({ issueKey: "MED-3", spaceKey: "QMS" })
    ).resolves.toMatchObject({ status: "published" });

    site.confluence = false;
    await expect(generateDHFCompliancePacket({ issueKey: "MED-3" })).resolves.toMatchObject({
      status: "markdown_fallback"
    });
    expect(site.issueProps.has("MED-3/threadlock.dhf.packet")).toBe(true);
  });

  it("reports which parts and ECOs depend on an SOP page", async () => {
    await setUpEco();
    await expect(getSopGovernance({ pageId: "77" })).resolves.toMatchObject({
      parts: [{ partId: "VALVE", issueKey: "MED-1" }],
      ecos: [{ issueKey: "MED-3", acknowledged: false }]
    });
    site.issues.delete("MED-2");
    await expect(getSopGovernance({ pageId: "77" })).resolves.toMatchObject({ parts: [], ecos: [] });
  });

  it("lets only a project admin remove the node of a deleted issue", async () => {
    await setUpEco();
    site.issues.delete("MED-2");
    await expect(getControlTower({ projectKey: "MED" })).rejects.toThrow("hidden from you: MED-2");
    site.isAdmin = false;
    await expect(removeBomNode({ projectKey: "MED", issueKey: "MED-2" })).rejects.toThrow("administrator");
    site.isAdmin = true;
    await removeBomNode({ projectKey: "MED", issueKey: "MED-2" });
    const tower = await getControlTower({ projectKey: "MED" });
    expect(tower.ecos[0]?.blockers).toContain("Missing BOM part: PUMP");
  });

  it("accepts new issues that search has not indexed yet", async () => {
    site.searchIndexed = false;
    await setUpEco();
    expect((await getControlTower({ projectKey: "MED" })).bomNodes).toHaveLength(2);
  });

  it.each([401, 403, 404])("still loads, blocked, when Confluence answers %i", async (status) => {
    await setUpEco();
    site.confluenceStatus = status;
    const tower = await getControlTower({ projectKey: "MED" });
    expect(tower.ecos[0]?.blockers).toContain("SOP page 77 for VALVE is stale (missing).");
    await expect(generateDHFCompliancePacket({ issueKey: "MED-3" })).resolves.toMatchObject({
      status: "markdown_fallback"
    });
  });

  it("refuses a catalog over Jira's property size limit", async () => {
    await expect(
      registerBomNode({
        projectKey: "MED",
        issueKey: "MED-1",
        node: { ...bom("BIG", []), name: "x".repeat(33_000) }
      })
    ).rejects.toThrow("32768-character property limit");
  });
});

describe("Teamwork Graph connector", () => {
  it("reads the current user's assigned work items", async () => {
    await setUpEco();
    expect((await getControlTower({ projectKey: "MED" })).contextSource).toBe("canonical-fallback");
    site.graphReady = true;
    expect((await getControlTower({ projectKey: "MED" })).contextSource).toBe("teamwork-graph+canonical");
  });

  it.each([
    ["wrapped in body", (event: object) => ({ body: event })],
    ["flat", (event: object) => event]
  ])("indexes on create and disconnects on delete (%s)", async (_name, wrap) => {
    await setUpEco();
    await graphConnector(wrap({ action: "CREATED", name: "BOM", connectionId: "c-1" }));
    expect(site.graphObjects.map((item) => item.id).sort()).toEqual(["MED:PUMP", "MED:VALVE"]);
    expect(site.appProps.get("threadlock.graph.connection")).toEqual({ connectionId: "c-1" });

    await graphConnector(wrap({ action: "DELETED", name: "BOM", connectionId: "c-1" }));
    expect(site.appProps.has("threadlock.graph.connection")).toBe(false);
  });
});
