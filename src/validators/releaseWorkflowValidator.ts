import api, { route } from "@forge/api";
import { getReleaseGateForWorkflow, hasEcoStateForWorkflow } from "../actions/ecoActions";

type GateVerdict = Awaited<ReturnType<typeof getReleaseGateForWorkflow>>;

interface ValidatorRequest {
  issue: { key: string };
  transition: { to: { id: string } };
}

interface TransitionTarget {
  name: string;
  statusCategory?: { key?: string };
}

interface ValidatorDependencies {
  getTargetStatus(statusId: string, issueKey: string): Promise<TransitionTarget>;
  hasEcoData(issueKey: string): Promise<boolean>;
  verifyGate(issueKey: string): Promise<GateVerdict>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRequest(input: unknown): ValidatorRequest | null {
  if (!isRecord(input) || !isRecord(input.issue) || !isRecord(input.transition)) {
    return null;
  }
  const to = input.transition.to;
  if (
    typeof input.issue.key !== "string" ||
    !input.issue.key.trim() ||
    !isRecord(to) ||
    typeof to.id !== "string" ||
    !to.id.trim()
  ) {
    return null;
  }
  return {
    issue: { key: input.issue.key },
    transition: { to: { id: to.id } }
  };
}

function isProductionReleaseTarget(status: TransitionTarget): boolean {
  return (
    status.statusCategory?.key?.toLowerCase() === "done" ||
    /done|release|production/i.test(status.name)
  );
}

function formatBlockingMessage(blockers: readonly string[]): string {
  return [
    "ThreadLock blocked this production release:",
    ...blockers.map((blocker) => `- ${blocker}`)
  ].join("\n");
}

export function createReleaseWorkflowValidator(
  dependencies: ValidatorDependencies
): (input: unknown) => Promise<{ result: boolean; errorMessage?: string }> {
  return async (input) => {
    const request = parseRequest(input);
    if (!request) {
      return {
        result: false,
        errorMessage: "ThreadLock could not verify this transition because Jira supplied incomplete validator context."
      };
    }
    try {
      const target = await dependencies.getTargetStatus(
        request.transition.to.id,
        request.issue.key
      );
      if (!isProductionReleaseTarget(target)) return { result: true };
      if (!(await dependencies.hasEcoData(request.issue.key))) {
        return { result: true };
      }
      const verdict = await dependencies.verifyGate(request.issue.key);
      return verdict.ready
        ? { result: true }
        : {
            result: false,
            errorMessage: formatBlockingMessage(verdict.blockingReasons)
          };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        result: false,
        errorMessage: `ThreadLock could not verify release controls: ${message}`
      };
    }
  };
}

export const releaseWorkflowValidator = createReleaseWorkflowValidator({
  // GET /status/{id} returns 404 for some live statuses, so read the project's list.
  async getTargetStatus(statusId, issueKey) {
    const projectKey = issueKey.slice(0, issueKey.lastIndexOf("-"));
    const response = await api.asApp().requestJira(
      route`/rest/api/3/project/${projectKey}/statuses`
    );
    if (!response.ok) {
      throw new Error(`Jira status lookup failed (HTTP ${response.status}).`);
    }
    const issueTypes: unknown = await response.json();
    const status = (Array.isArray(issueTypes) ? issueTypes : [])
      .filter(isRecord)
      .flatMap((type) => (Array.isArray(type.statuses) ? type.statuses : []))
      .filter(isRecord)
      .find((candidate) => candidate.id === statusId);
    if (!status || typeof status.name !== "string") {
      throw new Error(`Status ${statusId} is not part of project ${projectKey}.`);
    }
    const category = isRecord(status.statusCategory)
      ? status.statusCategory
      : undefined;
    return {
      name: status.name,
      ...(category && typeof category.key === "string"
        ? { statusCategory: { key: category.key } }
        : {})
    };
  },
  hasEcoData: hasEcoStateForWorkflow,
  verifyGate: getReleaseGateForWorkflow
});

