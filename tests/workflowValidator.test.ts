import { describe, expect, it } from "vitest";
import {
  createReleaseWorkflowValidator
} from "../src/validators/releaseWorkflowValidator.js";
import type { getReleaseGateForWorkflow } from "../src/actions/ecoActions.js";

type Gate = Awaited<ReturnType<typeof getReleaseGateForWorkflow>>;

function request(statusId = "done"): unknown {
  return {
    issue: { key: "ECO-7" },
    transition: { to: { id: statusId } }
  };
}

function validator(options: {
  statusName?: string;
  statusCategory?: string;
  hasEcoData?: boolean;
  verdict?: Partial<Gate>;
}) {
  const gate: Gate = {
    ready: options.verdict?.ready ?? false,
    bomSnapshotHash: options.verdict?.bomSnapshotHash ?? "a".repeat(64),
    chainIntact: options.verdict?.chainIntact ?? true,
    blockingReasons: options.verdict?.blockingReasons ?? ["Missing DESIGN_AUTHORITY approval."],
    summary: options.verdict?.summary ?? "Release blocked."
  };
  return createReleaseWorkflowValidator({
    async getTargetStatus() {
      return {
        name: options.statusName ?? "Done",
        ...(options.statusCategory
          ? { statusCategory: { key: options.statusCategory } }
          : {})
      };
    },
    async hasEcoData() {
      return options.hasEcoData ?? true;
    },
    async verifyGate() {
      return gate;
    }
  });
}

describe("release workflow validator", () => {
  it("allows non-release transitions and ordinary non-ECO tickets", async () => {
    const validatorForIssue = validator({ statusName: "In Progress" });
    await expect(validatorForIssue(request())).resolves.toEqual({ result: true });

    const nonEco = validator({ hasEcoData: false });
    await expect(nonEco(request())).resolves.toEqual({ result: true });
  });

  it("blocks Done transitions with exact missing approvals, dispositions, and SOP blockers", async () => {
    const validate = validator({
      verdict: {
        blockingReasons: [
          "Missing DESIGN_AUTHORITY approval.",
          "Disposition is undecided for PRT-1.",
          "SOP page 22 for PRT-1 is stale (not-acknowledged)."
        ]
      }
    });
    const result = await validate(request());
    expect(result.result).toBe(false);
    expect(result.errorMessage).toContain("Missing DESIGN_AUTHORITY approval.");
    expect(result.errorMessage).toContain("Disposition is undecided for PRT-1.");
    expect(result.errorMessage).toContain("SOP page 22 for PRT-1 is stale");
  });

  it("allows fully verified ECOs and blocks failures to verify", async () => {
    const ready = validator({
      verdict: {
        ready: true,
        blockingReasons: [],
        chainIntact: true
      }
    });
    await expect(ready(request())).resolves.toEqual({ result: true });

    const unavailable = createReleaseWorkflowValidator({
      async getTargetStatus() {
        throw new Error("status service unavailable");
      },
      async hasEcoData() {
        return true;
      },
      async verifyGate() {
        return {
          ready: true,
          bomSnapshotHash: "a".repeat(64),
          chainIntact: true,
          blockingReasons: [],
          summary: "Ready."
        };
      }
    });
    const failure = await unavailable(request());
    expect(failure.result).toBe(false);
    expect(failure.errorMessage).toContain("status service unavailable");
  });
});
