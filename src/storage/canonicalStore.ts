import api, { route, type Route } from "@forge/api";
import { sha256 } from "../domain/canonical";

const BOM_CATALOG_PROPERTY_PREFIX = "threadlock.bom.catalog.";
const BOM_NODE_PROPERTY = "threadlock.bom.node";
const ECO_STATE_PROPERTY = "threadlock.eco.state";
const DHF_FALLBACK_PROPERTY = "threadlock.dhf.packet";
const GRAPH_CONNECTION_PROPERTY = "threadlock.graph.connection";
/** Jira rejects app and issue property values longer than this. */
const MAX_PROPERTY_CHARACTERS = 32_768;

type PropertyEnvelope = { value: unknown };
type RetrievedProperty = { value: unknown; etag: string | null };

function isPropertyEnvelope(value: unknown): value is PropertyEnvelope {
  return typeof value === "object" && value !== null && "value" in value;
}

function issueRoute(issueKey: string): string {
  if (!/^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(issueKey)) {
    throw new Error(`Invalid Jira issue key: ${issueKey}`);
  }
  return issueKey;
}

function projectCatalogProperty(projectKey: string): string {
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(projectKey)) {
    throw new TypeError("The Jira project key is invalid.");
  }
  return `${BOM_CATALOG_PROPERTY_PREFIX}${projectKey}`;
}

/**
 * Jira returns Forge app properties as JSON text but issue properties as parsed
 * JSON. ThreadLock stores only objects, so any string is encoded JSON.
 */
function decodeValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

async function readPropertyEntry(
  url: Route,
  label: string
): Promise<RetrievedProperty | null> {
  const response = await api.asApp().requestJira(url);
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`Unable to read ${label} (HTTP ${response.status}).`);
  }
  const payload: unknown = await response.json();
  if (!isPropertyEnvelope(payload)) {
    throw new Error(`Jira returned an invalid ${label} property response.`);
  }
  return { value: decodeValue(payload.value), etag: response.headers.get("etag") };
}

async function readProperty(url: Route, label: string): Promise<unknown | null> {
  const entry = await readPropertyEntry(url, label);
  return entry?.value ?? null;
}

async function writeProperty(
  url: Route,
  value: unknown,
  label: string,
  etag?: string | null,
  createOnly = false
): Promise<number> {
  const body = JSON.stringify(value);
  if (body.length > MAX_PROPERTY_CHARACTERS) {
    throw new RangeError(
      `${label} is ${body.length} characters, over Jira's ${MAX_PROPERTY_CHARACTERS}-character property limit. Nothing was saved.`
    );
  }
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (etag) headers["If-Match"] = etag;
  else if (createOnly) headers["If-None-Match"] = "*";
  const response = await api.asApp().requestJira(url, {
    method: "PUT",
    headers,
    body
  });
  if (response.status === 409 || response.status === 412) return response.status;
  if (!response.ok) {
    throw new Error(`Unable to write ${label} (HTTP ${response.status}).`);
  }
  return response.status;
}

export async function readBomCatalog(projectKey: string): Promise<unknown | null> {
  return readProperty(
    route`/rest/forge/1/app/properties/${projectCatalogProperty(projectKey)}`,
    "ThreadLock BOM catalog"
  );
}

/** Lists every project that has a stored BOM catalog on this site. */
export async function listBomCatalogProjects(): Promise<string[]> {
  const response = await api.asApp().requestJira(
    route`/rest/forge/1/app/properties`
  );
  if (!response.ok) {
    throw new Error(`Unable to list ThreadLock BOM catalogs (HTTP ${response.status}).`);
  }
  const payload: unknown = await response.json();
  const keys =
    typeof payload === "object" && payload !== null && "keys" in payload
      ? payload.keys
      : undefined;
  if (!Array.isArray(keys)) {
    throw new Error("Jira returned an invalid app property list.");
  }
  return keys
    .map((item: unknown) =>
      typeof item === "object" && item !== null && "key" in item ? item.key : undefined
    )
    .filter(
      (key): key is string =>
        typeof key === "string" && key.startsWith(BOM_CATALOG_PROPERTY_PREFIX)
    )
    .map((key) => key.slice(BOM_CATALOG_PROPERTY_PREFIX.length))
    .sort();
}

export async function updateBomCatalog(
  projectKey: string,
  update: (current: unknown | null) => unknown | Promise<unknown>,
  maxAttempts = 5
): Promise<unknown> {
  const url = route`/rest/forge/1/app/properties/${projectCatalogProperty(projectKey)}`;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 8) {
    throw new RangeError("BOM catalog update attempts must be between 1 and 8.");
  }
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const stored = await readPropertyEntry(url, "ThreadLock BOM catalog");
    const current = stored?.value ?? null;
    const next = await update(current);
    const latest = await readPropertyEntry(url, "ThreadLock BOM catalog");
    if (sha256(latest?.value ?? null) !== sha256(current)) {
      await new Promise((resolve) => setTimeout(resolve, 10 * 2 ** attempt));
      continue;
    }
    const status = await writeProperty(
      url,
      next,
      "ThreadLock BOM catalog",
      stored?.etag,
      stored === null
    );
    if (status === 409 || status === 412) {
      await new Promise((resolve) => setTimeout(resolve, 10 * 2 ** attempt));
      continue;
    }
    const persisted = await readPropertyEntry(url, "ThreadLock BOM catalog");
    if (sha256(persisted?.value ?? null) === sha256(next)) return next;
    await new Promise((resolve) => setTimeout(resolve, 10 * 2 ** attempt));
  }
  throw new Error(
    `Concurrent updates prevented saving the ${projectKey} ThreadLock BOM catalog; retry the action.`
  );
}

export async function readBomNode(issueKey: string): Promise<unknown | null> {
  return readProperty(
    route`/rest/api/3/issue/${issueRoute(issueKey)}/properties/${BOM_NODE_PROPERTY}`,
    `ThreadLock BOM node for ${issueKey}`
  );
}

export async function writeBomNode(issueKey: string, node: unknown): Promise<void> {
  await writeProperty(
    route`/rest/api/3/issue/${issueRoute(issueKey)}/properties/${BOM_NODE_PROPERTY}`,
    node,
    `ThreadLock BOM node for ${issueKey}`
  );
}

export async function deleteBomNode(issueKey: string): Promise<void> {
  const response = await api.asApp().requestJira(
    route`/rest/api/3/issue/${issueRoute(issueKey)}/properties/${BOM_NODE_PROPERTY}`,
    { method: "DELETE" }
  );
  // 404 is expected when the source issue itself has been deleted.
  if (!response.ok && response.status !== 404) {
    throw new Error(`Unable to delete the BOM node on ${issueKey} (HTTP ${response.status}).`);
  }
}

/**
 * The Markdown packet has its own property so a long packet cannot push the
 * sign-off ledger past Jira's property size limit.
 */
export async function writeDhfFallback(issueKey: string, packet: unknown): Promise<void> {
  await writeProperty(
    route`/rest/api/3/issue/${issueRoute(issueKey)}/properties/${DHF_FALLBACK_PROPERTY}`,
    packet,
    `ThreadLock DHF packet for ${issueKey}`
  );
}

export async function readGraphConnectionId(): Promise<string | null> {
  const value = await readProperty(
    route`/rest/forge/1/app/properties/${GRAPH_CONNECTION_PROPERTY}`,
    "ThreadLock Teamwork Graph connection"
  );
  if (value === null) return null;
  if (
    typeof value !== "object" ||
    value === null ||
    !("connectionId" in value) ||
    typeof value.connectionId !== "string"
  ) {
    throw new Error("Stored Teamwork Graph connection metadata is invalid.");
  }
  return value.connectionId;
}

export async function writeGraphConnectionId(connectionId: string): Promise<void> {
  if (!connectionId.trim()) throw new Error("Teamwork Graph connection ID is required.");
  await writeProperty(
    route`/rest/forge/1/app/properties/${GRAPH_CONNECTION_PROPERTY}`,
    { connectionId },
    "ThreadLock Teamwork Graph connection"
  );
}

export async function deleteGraphConnectionId(): Promise<void> {
  const response = await api.asApp().requestJira(
    route`/rest/forge/1/app/properties/${GRAPH_CONNECTION_PROPERTY}`,
    { method: "DELETE" }
  );
  if (!response.ok && response.status !== 404) {
    throw new Error(
      `Unable to remove the Teamwork Graph connection metadata (HTTP ${response.status}).`
    );
  }
}

export async function readEcoState(issueKey: string): Promise<unknown | null> {
  return readProperty(
    route`/rest/api/3/issue/${issueRoute(issueKey)}/properties/${ECO_STATE_PROPERTY}`,
    `ThreadLock ECO state for ${issueKey}`
  );
}

export async function writeEcoState(issueKey: string, state: unknown): Promise<void> {
  await writeProperty(
    route`/rest/api/3/issue/${issueRoute(issueKey)}/properties/${ECO_STATE_PROPERTY}`,
    state,
    `ThreadLock ECO state for ${issueKey}`
  );
}

export async function updateEcoState(
  issueKey: string,
  update: (current: unknown | null) => unknown | Promise<unknown>,
  maxAttempts = 4
): Promise<unknown> {
  const url = route`/rest/api/3/issue/${issueRoute(issueKey)}/properties/${ECO_STATE_PROPERTY}`;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 8) {
    throw new RangeError("ECO state update attempts must be between 1 and 8.");
  }
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const stored = await readPropertyEntry(
      url,
      `ThreadLock ECO state for ${issueKey}`
    );
    const current = stored?.value ?? null;
    const next = await update(current);
    const latest = await readPropertyEntry(
      url,
      `ThreadLock ECO state for ${issueKey}`
    );
    if (sha256(latest?.value ?? null) !== sha256(current)) {
      await new Promise((resolve) => setTimeout(resolve, 10 * 2 ** attempt));
      continue;
    }
    const writeStatus = await writeProperty(
      url,
      next,
      `ThreadLock ECO state for ${issueKey}`,
      stored?.etag,
      stored === null
    );
    if (writeStatus === 409 || writeStatus === 412) {
      await new Promise((resolve) => setTimeout(resolve, 10 * 2 ** attempt));
      continue;
    }
    const persisted = await readPropertyEntry(
      url,
      `ThreadLock ECO state for ${issueKey}`
    );
    if (sha256(persisted?.value ?? null) === sha256(next)) return next;
    await new Promise((resolve) => setTimeout(resolve, 10 * 2 ** attempt));
  }
  throw new Error(
    `Concurrent updates prevented saving ThreadLock ECO state for ${issueKey}; retry the action.`
  );
}

export async function deleteEcoState(issueKey: string): Promise<void> {
  const response = await api.asApp().requestJira(
    route`/rest/api/3/issue/${issueRoute(issueKey)}/properties/${ECO_STATE_PROPERTY}`,
    { method: "DELETE" }
  );
  if (!response.ok && response.status !== 404) {
    throw new Error(`Unable to delete ThreadLock ECO state for ${issueKey} (HTTP ${response.status}).`);
  }
}
