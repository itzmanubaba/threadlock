import api, {
  type APIResponse,
  RequestProductNotAllowedError,
  route,
  type Route
} from "@forge/api";

export interface SopPageReference {
  pageId: string;
  title: string;
  webUrl?: string;
  lastVerifiedRevision?: string;
}

export interface LiveSopPage {
  pageId: string;
  title: string;
  version: number;
  createdAt: string;
  webUrl?: string;
}

export type SopLookupResult =
  | { status: "available"; pages: LiveSopPage[] }
  | { status: "confluence_unavailable"; pages: [] };

type PageResponse = {
  id?: string;
  status?: string;
  title?: string;
  version?: { number?: number; createdAt?: string };
  _links?: { webui?: string; base?: string };
};

function isPageResponse(value: unknown): value is PageResponse {
  return typeof value === "object" && value !== null;
}

function unavailableStatus(status: number): boolean {
  return status === 404 || status === 410;
}

export async function getLiveSopPages(
  references: readonly SopPageReference[]
): Promise<SopLookupResult> {
  if (references.length === 0) return { status: "available", pages: [] };
  let productUnavailable = false;
  const pages = await Promise.all(
    references.map(async (reference): Promise<LiveSopPage | null> => {
      let response: APIResponse;
      try {
        response = await api.asApp().requestConfluence(
          route`/wiki/api/v2/pages/${reference.pageId}`
        );
      } catch {
        // Not installed or unreachable. The SOP then counts as unverified, which
        // blocks release without taking down the rest of the analysis.
        productUnavailable = true;
        return null;
      }
      if (response.status === 401 || response.status === 403) {
        productUnavailable = true;
        return null;
      }
      if (unavailableStatus(response.status)) return null;
      if (!response.ok) {
        throw new Error(
          `Unable to read Confluence SOP ${reference.pageId} (HTTP ${response.status}).`
        );
      }
      const payload: unknown = await response.json();
      if (!isPageResponse(payload) || typeof payload.id !== "string") {
        throw new Error(`Confluence returned invalid page metadata for ${reference.pageId}.`);
      }
      const version = payload.version?.number;
      const createdAt = payload.version?.createdAt;
      if (typeof version !== "number" || !Number.isInteger(version) || typeof createdAt !== "string" || !Number.isFinite(Date.parse(createdAt))) {
        throw new Error(`Confluence page ${reference.pageId} is missing version metadata.`);
      }
      const webui = payload._links?.webui;
      const base = payload._links?.base;
      return {
        pageId: payload.id,
        title: typeof payload.title === "string" ? payload.title : reference.title,
        version,
        createdAt: new Date(createdAt).toISOString(),
        ...(webui ? { webUrl: base ? `${base}${webui}` : webui } : {})
      };
    })
  );
  if (productUnavailable && pages.every((page) => page === null)) {
    return { status: "confluence_unavailable", pages: [] };
  }
  return { status: "available", pages: pages.filter((page): page is LiveSopPage => page !== null) };
}

type SpaceListResponse = {
  results?: Array<{ id?: string; key?: string }>;
};

function isSpaceListResponse(value: unknown): value is SpaceListResponse {
  if (typeof value !== "object" || value === null || !("results" in value)) return false;
  const results = value.results;
  return (
    results === undefined ||
    (Array.isArray(results) &&
      results.every((space) => typeof space === "object" && space !== null))
  );
}

export type DhfPublishResult =
  | { pageId: string; url?: string; updated: boolean }
  | { status: "confluence_unavailable" };

/** Returns null when Confluence is not available to this app. */
async function confluence(
  url: Route,
  options?: { method: string; body: string }
): Promise<APIResponse | null> {
  try {
    return await api.asApp().requestConfluence(
      url,
      options
        ? { ...options, headers: { "Content-Type": "application/json" } }
        : undefined
    );
  } catch (error) {
    if (error instanceof RequestProductNotAllowedError) return null;
    throw error;
  }
}

async function resolveSpaceId(requestedSpaceKey?: string): Promise<string | null> {
  const query = new URLSearchParams(
    requestedSpaceKey
      ? { limit: "1", keys: requestedSpaceKey }
      : { limit: "2", type: "global", status: "current" }
  );
  const response = await confluence(route`/wiki/api/v2/spaces?${query}`);
  if (
    !response ||
    unavailableStatus(response.status) ||
    response.status === 401 ||
    response.status === 403
  ) {
    return null;
  }
  if (!response.ok) {
    throw new Error(`Unable to locate a Confluence space (HTTP ${response.status}).`);
  }
  const payload: unknown = await response.json();
  if (!isSpaceListResponse(payload)) {
    throw new Error("Confluence returned an invalid response while listing spaces.");
  }
  const spaces = payload.results ?? [];
  if (requestedSpaceKey && spaces.length === 0) {
    throw new Error(`Confluence space ${requestedSpaceKey} was not found.`);
  }
  // Never guess where a controlled record is published.
  if (spaces.length > 1) {
    throw new Error(
      "This site has several Confluence spaces. Enter the key of the space that should hold the DHF packet."
    );
  }
  return typeof spaces[0]?.id === "string" ? spaces[0].id : null;
}

async function publishedPage(
  response: APIResponse,
  updated: boolean
): Promise<DhfPublishResult> {
  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 300);
    throw new Error(
      `Unable to publish the DHF packet (HTTP ${response.status}).${detail ? ` ${detail}` : ""}`
    );
  }
  const payload: unknown = await response.json();
  if (!isPageResponse(payload) || typeof payload.id !== "string") {
    throw new Error("Confluence returned an invalid response when publishing the DHF packet.");
  }
  const webui = payload._links?.webui;
  const base = payload._links?.base;
  return {
    pageId: payload.id,
    updated,
    ...(webui ? { url: base ? `${base}${webui}` : webui } : {})
  };
}

/**
 * Publishes the packet. A republish adds a version to the existing page, because
 * Confluence does not allow two pages with one title in a space.
 */
export async function publishDHFPage(
  title: string,
  storageBody: string,
  options: { spaceKey?: string; existingPageId?: string } = {}
): Promise<DhfPublishResult> {
  const body = { representation: "storage", value: storageBody };
  if (options.existingPageId) {
    const pageUrl = route`/wiki/api/v2/pages/${options.existingPageId}`;
    const current = await confluence(pageUrl);
    if (!current) return { status: "confluence_unavailable" };
    if (!current.ok && !unavailableStatus(current.status)) {
      throw new Error(`Unable to read the existing DHF packet (HTTP ${current.status}).`);
    }
    const page: unknown = current.ok ? await current.json() : null;
    // A deleted or trashed page falls through and is created again.
    if (isPageResponse(page) && (page.status ?? "current") === "current") {
      const version = page.version?.number;
      if (typeof version !== "number") {
        throw new Error("The existing DHF packet page has no version number.");
      }
      const response = await confluence(pageUrl, {
        method: "PUT",
        body: JSON.stringify({
          id: options.existingPageId,
          status: "current",
          title,
          body,
          version: { number: version + 1, message: "Republished by ThreadLock" }
        })
      });
      if (!response) return { status: "confluence_unavailable" };
      return publishedPage(response, true);
    }
  }
  const spaceId = await resolveSpaceId(options.spaceKey);
  if (!spaceId) return { status: "confluence_unavailable" };
  const response = await confluence(route`/wiki/api/v2/pages`, {
    method: "POST",
    body: JSON.stringify({ spaceId, status: "current", title, body })
  });
  if (!response) return { status: "confluence_unavailable" };
  return publishedPage(response, false);
}
