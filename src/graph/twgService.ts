import api, { route } from "@forge/api";
import { graph, types } from "@forge/teamwork-graph";
import { isBomCatalog } from "../domain/guards";
import {
  listBomCatalogProjects,
  readBomCatalog,
  readGraphConnectionId,
  writeGraphConnectionId
} from "../storage/canonicalStore";
import type { BomNode } from "../domain/types";

type DocumentObject = types.DocumentObject;
type RelationshipPayload = types.RelationshipPayload;

const OBJECT_TYPE = "atlassian:document";
const OBJECT_BATCH_SIZE = 100;
const CURATED_QUERY = `query threadlock_assignedWorkItems($userId: ID!) {
  atlassianUserAssignedJiraWorkItems(userId: $userId, first: 25) {
    edges {
      node {
        ... on JiraWorkItem {
          id
        }
      }
    }
  }
}`;

export type ContextSource =
  | "teamwork-graph+canonical"
  | "canonical-fallback";

export interface GraphContextStatus {
  contextSource: ContextSource;
  teamworkGraphItemCount: number;
  warning?: string;
}

export interface GraphIngestionResult {
  status: "synced" | "not_connected" | "unavailable" | "partial";
  accepted: number;
  rejected: Array<{ partId: string; messages: string[] }>;
  warning?: string;
}

function messageFrom(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Part IDs are only unique within a project, and one connection serves the site. */
function externalId(node: BomNode, partId = node.partId): string {
  const projectKey = node.sourceIssueKey.slice(0, node.sourceIssueKey.lastIndexOf("-"));
  return `${projectKey}:${partId}`;
}

function graphNode(
  node: BomNode,
  workspaceUrl: string,
  now: string
): DocumentObject {
  const graphSummary = {
    partId: node.partId,
    name: node.name,
    revision: node.revision,
    category: node.category,
    regulatoryProfile: node.regulatoryProfile,
    parentPartIds: [...node.parentPartIds].sort(),
    ownerTeam: node.ownerTeam,
    linkedSopPages: node.linkedSopPages.map(({ pageId, title }) => ({
      pageId,
      title
    }))
  };
  return {
    schemaVersion: "1.0",
    id: externalId(node),
    updateSequenceNumber: Date.now(),
    displayName: `${node.partId}: ${node.name}`,
    description: `${node.category} - ${node.regulatoryProfile}`,
    url: `${workspaceUrl}/browse/${node.sourceIssueKey}`,
    createdAt: now,
    lastUpdatedAt: now,
    permissions: {
      accessControls: [
        { principals: [{ type: "ATLASSIAN_WORKSPACE" }] }
      ]
    },
    "atlassian:document": {
      type: { category: "DOCUMENT", mimeType: "application/json" },
      content: {
        mimeType: "application/json",
        text: JSON.stringify(graphSummary)
      }
    }
  };
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    result.push(items.slice(start, start + size));
  }
  return result;
}

export async function ingestBomCatalog(
  nodes: readonly BomNode[],
  connectionId?: string
): Promise<GraphIngestionResult> {
  let resolvedConnectionId = connectionId;
  try {
    resolvedConnectionId ??= await readGraphConnectionId() ?? undefined;
  } catch (error) {
    return {
      status: "unavailable",
      accepted: 0,
      rejected: [],
      warning: messageFrom(error)
    };
  }
  if (!resolvedConnectionId) {
    return { status: "not_connected", accepted: 0, rejected: [] };
  }

  let workspaceUrl: string;
  try {
    const response = await api.asApp().requestJira(
      route`/rest/api/3/serverInfo`
    );
    if (!response.ok) {
      return {
        status: "unavailable",
        accepted: 0,
        rejected: [],
        warning: `Unable to resolve the Jira workspace URL (HTTP ${response.status}).`
      };
    }
    const body: unknown = await response.json();
    if (!isRecord(body) || typeof body.baseUrl !== "string") {
      return {
        status: "unavailable",
        accepted: 0,
        rejected: [],
        warning: "Jira returned invalid server information for Teamwork Graph links."
      };
    }
    workspaceUrl = body.baseUrl;
  } catch (error) {
    return {
      status: "unavailable",
      accepted: 0,
      rejected: [],
      warning: messageFrom(error)
    };
  }

  const now = new Date().toISOString();
  const rejected: GraphIngestionResult["rejected"] = [];
  let accepted = 0;
  const warnings: string[] = [];
  try {
    for (const batch of chunks(nodes, OBJECT_BATCH_SIZE)) {
      const response = await graph.setObjects({
        connectionId: resolvedConnectionId,
        objects: batch.map((node) => graphNode(node, workspaceUrl, now))
      });
      accepted += response.results?.accepted?.length ?? 0;
      for (const item of response.results?.rejected ?? []) {
        const entityId = Object.values(item.key.entityId).join(":");
        const node = batch.find((candidate) => externalId(candidate) === entityId);
        rejected.push({
          partId: node?.partId ?? entityId,
          messages: item.errors.map((error) => error.message)
        });
      }
      if (!response.success && response.error) {
        rejected.push({
          partId: "*",
          messages: [response.error]
        });
      } else if (!response.success) {
        rejected.push({
          partId: "*",
          messages: ["Teamwork Graph rejected a BOM object batch."]
        });
      }
    }

    const objectIds = new Map<string, string>();
    for (const node of nodes) {
      const result = await graph.getObjectByExternalId({
        objectType: OBJECT_TYPE,
        externalId: externalId(node),
        connectionId: resolvedConnectionId
      });
      if (result.success && typeof result.object?.id === "string") {
        objectIds.set(externalId(node), result.object.id);
      } else {
        warnings.push(
          `Teamwork Graph did not return an indexed object for ${node.partId}.`
        );
      }
    }
    const relationships: RelationshipPayload[] = [];
    for (const node of nodes) {
      const childId = objectIds.get(externalId(node));
      if (!childId) continue;
      for (const parentPartId of node.parentPartIds) {
        const parentId = objectIds.get(externalId(node, parentPartId));
        if (!parentId) continue;
        relationships.push({
          from: { type: OBJECT_TYPE, value: { entityId: childId } },
          to: { type: OBJECT_TYPE, value: { entityId: parentId } },
          type: "THREADLOCK_PART_OF_ASSEMBLY"
        });
      }
    }
    for (const batch of chunks(relationships, OBJECT_BATCH_SIZE)) {
      const response = await graph.setRelationships({
        connectionId: resolvedConnectionId,
        relationships: batch
      });
      if (!response.success) {
        rejected.push({
          partId: "*",
          messages: [
            response.error ?? "Teamwork Graph rejected BOM relationships."
          ]
        });
      }
    }
  } catch (error) {
    return {
      status: accepted > 0 ? "partial" : "unavailable",
      accepted,
      rejected,
      warning: messageFrom(error)
    };
  }
  if (warnings.length > 0) {
    rejected.push({ partId: "*", messages: warnings });
  }
  return {
    status: rejected.length === 0 ? "synced" : "partial",
    accepted,
    rejected,
    ...(warnings.length > 0
      ? { warning: warnings.join("; ") }
      : {})
  };
}

/** Stores the connection, then indexes the catalogs that already exist. */
export async function registerGraphConnection(
  connectionId: string
): Promise<GraphIngestionResult> {
  await writeGraphConnectionId(connectionId);
  try {
    const nodes: BomNode[] = [];
    for (const projectKey of await listBomCatalogProjects()) {
      const catalog = await readBomCatalog(projectKey);
      if (isBomCatalog(catalog)) nodes.push(...catalog.nodes);
    }
    if (nodes.length === 0) return { status: "synced", accepted: 0, rejected: [] };
    return await ingestBomCatalog(nodes, connectionId);
  } catch (error) {
    return {
      status: "unavailable",
      accepted: 0,
      rejected: [],
      warning: messageFrom(error)
    };
  }
}

export async function readGraphContext(): Promise<GraphContextStatus> {
  const status = await queryGraphContext();
  if (status.warning) console.warn(`ThreadLock Teamwork Graph: ${status.warning}`);
  return status;
}

async function queryGraphContext(): Promise<GraphContextStatus> {
  try {
    const myself = await api.asUser().requestJira(route`/rest/api/3/myself`);
    const user: unknown = myself.ok ? await myself.json() : undefined;
    if (!isRecord(user) || typeof user.accountId !== "string") {
      return {
        contextSource: "canonical-fallback",
        teamworkGraphItemCount: 0,
        warning: `Unable to identify the current user (HTTP ${myself.status}).`
      };
    }
    const response = await api.asUser().requestTeamworkGraph(
      CURATED_QUERY,
      { userId: `ari:cloud:identity::user/${user.accountId}` },
      "threadlock_assignedWorkItems"
    );
    if (!response.ok) {
      return {
        contextSource: "canonical-fallback",
        teamworkGraphItemCount: 0,
        warning: `Teamwork Graph returned HTTP ${response.status}.`
      };
    }
    const payload: unknown = await response.json();
    if (!isRecord(payload)) {
      return {
        contextSource: "canonical-fallback",
        teamworkGraphItemCount: 0,
        warning: "Teamwork Graph returned an invalid response."
      };
    }
    if (Array.isArray(payload.errors) && payload.errors.length > 0) {
      const messages = payload.errors
        .filter(isRecord)
        .map((item) =>
          typeof item.message === "string" ? item.message : "Graph query failed."
        );
      return {
        contextSource: "canonical-fallback",
        teamworkGraphItemCount: 0,
        warning: messages.join("; ")
      };
    }
    const data = isRecord(payload.data) ? payload.data : undefined;
    const workItems =
      data && isRecord(data.atlassianUserAssignedJiraWorkItems)
        ? data.atlassianUserAssignedJiraWorkItems
        : undefined;
    const count = workItems && Array.isArray(workItems.edges)
      ? workItems.edges.length
      : 0;
    return count > 0
      ? { contextSource: "teamwork-graph+canonical", teamworkGraphItemCount: count }
      : {
          contextSource: "canonical-fallback",
          teamworkGraphItemCount: 0,
          warning: "Teamwork Graph returned no visible Jira work items."
        };
  } catch (error) {
    return {
      contextSource: "canonical-fallback",
      teamworkGraphItemCount: 0,
      warning: messageFrom(error)
    };
  }
}
