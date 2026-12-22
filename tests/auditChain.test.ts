import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  appendSignOff,
  sha256,
  verifyAuditChain,
  type SignOffPayload
} from "../src/domain/index.js";

const issueKey = "ECO-1";
const bomSnapshotHash = sha256({ bom: "snapshot-1" });
const payload: SignOffPayload = {
  issueKey,
  role: "QUALITY_REGULATORY",
  actorAccountId: "account-1",
  actorDisplayName: "Ada User",
  decision: "APPROVED",
  rationale: "Reviewed",
  timestamp: "2026-12-15T12:00:00.000Z",
  bomSnapshotHash
};

describe("sign-off audit chain", () => {
  it("appends linked entries without mutating the prior ledger", () => {
    const first = appendSignOff([], payload);
    const second = appendSignOff(first, {
      ...payload,
      role: "DESIGN_AUTHORITY",
      actorAccountId: "account-2",
      actorDisplayName: "Grace User"
    });

    expect(first).toHaveLength(1);
    expect(second).toHaveLength(2);
    expect(first[0]?.sequence).toBe(1);
    expect(first[0]?.prevEntryHash).toBe("GENESIS_THREADLOCK_QMSR_V1");
    expect(first[0]?.entryHash).toBe(
      createHash("sha256")
        .update(
          [
            "GENESIS_THREADLOCK_QMSR_V1",
            issueKey,
            "1",
            payload.role,
            payload.actorAccountId,
            payload.decision,
            payload.bomSnapshotHash,
            payload.timestamp,
            payload.rationale
          ].join("|")
        )
        .digest("hex")
    );
    expect(second[1]?.prevEntryHash).toBe(second[0]?.entryHash);
    expect(verifyAuditChain(issueKey, second, bomSnapshotHash)).toMatchObject({
      chainIntact: true,
      isCurrentSnapshot: true,
      staleEntries: []
    });
  });

  it("detects altered entries and identifies approvals for a stale snapshot", () => {
    const ledger = appendSignOff([], payload);
    const tampered = [{ ...ledger[0]!, actorAccountId: "account-tampered" }];

    expect(verifyAuditChain(issueKey, tampered, bomSnapshotHash).chainIntact).toBe(false);
    const stale = verifyAuditChain(
      issueKey,
      ledger,
      sha256({ bom: "snapshot-2" })
    );
    expect(stale).toMatchObject({
      chainIntact: true,
      isCurrentSnapshot: false
    });
    expect(stale.staleEntries).toEqual([
      {
        sequence: 1,
        entryHash: ledger[0]?.entryHash,
        bomSnapshotHash,
        status: "STALE_SNAPSHOT"
      }
    ]);
  });
});
