import { createHash } from "node:crypto";
import { isSignOffPayload } from "./guards";
import type {
  AuditChainVerification,
  SignOffEntry,
  SignOffPayload,
  StaleSignOffEntry
} from "./types";

export const GENESIS_HASH = "GENESIS_THREADLOCK_QMSR_V1";

function entryDigest(entry: Omit<SignOffEntry, "entryHash">): string {
  const digestInput = [
    entry.prevEntryHash,
    entry.issueKey,
    String(entry.sequence),
    entry.role,
    entry.actorAccountId,
    entry.decision,
    entry.bomSnapshotHash,
    entry.timestamp,
    entry.rationale
  ].join("|");
  return createHash("sha256").update(digestInput, "utf8").digest("hex");
}

export function appendSignOff(
  ledger: Readonly<SignOffEntry[]>,
  payload: SignOffPayload
): SignOffEntry[] {
  if (!isSignOffPayload(payload)) {
    throw new TypeError("Invalid sign-off payload.");
  }
  if (ledger.some((entry) => entry.issueKey !== payload.issueKey)) {
    throw new Error("A sign-off ledger cannot contain entries for another issue.");
  }
  const verification = verifyAuditChain(
    payload.issueKey,
    ledger,
    payload.bomSnapshotHash
  );
  if (!verification.chainIntact) {
    throw new Error("Cannot append to an invalid sign-off chain.");
  }
  const previous = ledger.at(-1);
  const unsignedEntry: Omit<SignOffEntry, "entryHash"> = {
    ...payload,
    sequence: (previous?.sequence ?? 0) + 1,
    prevEntryHash: previous?.entryHash ?? GENESIS_HASH
  };
  return [
    ...ledger,
    { ...unsignedEntry, entryHash: entryDigest(unsignedEntry) }
  ];
}

export function verifyAuditChain(
  issueKey: string,
  ledger: Readonly<SignOffEntry[]>,
  currentBomSnapshotHash: string
): AuditChainVerification {
  const errors: string[] = [];
  let chainIntact = true;
  const validSnapshotHash = /^[a-f0-9]{64}$/i.test(currentBomSnapshotHash);
  if (!validSnapshotHash) {
    chainIntact = false;
    errors.push("Current BOM snapshot hash is not a SHA-256 digest.");
  }
  if (!Array.isArray(ledger)) {
    return {
      chainIntact: false,
      isCurrentSnapshot: false,
      staleEntries: [],
      errors: [...errors, "Sign-off ledger is not an array."]
    };
  }
  if (typeof issueKey !== "string" || issueKey.trim().length === 0) {
    return {
      chainIntact: false,
      isCurrentSnapshot: false,
      staleEntries: [],
      errors: [...errors, "Issue key is required."]
    };
  }

  const staleEntries: StaleSignOffEntry[] = [];
  let expectedPreviousHash = GENESIS_HASH;
  for (let index = 0; index < ledger.length; index += 1) {
    const entry = ledger[index];
    if (!entry || entry.issueKey !== issueKey) {
      chainIntact = false;
      errors.push(`Unexpected issue key at sign-off sequence ${index + 1}.`);
      continue;
    }
    const { entryHash, ...unsignedEntry } = entry;
    if (entry.sequence !== index + 1) {
      chainIntact = false;
      errors.push(`Invalid sign-off sequence at ${index + 1}.`);
    }
    if (entry.prevEntryHash !== expectedPreviousHash) {
      chainIntact = false;
      errors.push(`Invalid previous hash at sign-off sequence ${index + 1}.`);
    }
    if (entryHash !== entryDigest(unsignedEntry)) {
      chainIntact = false;
      errors.push(`Invalid entry hash at sign-off sequence ${index + 1}.`);
    }
    if (entry.bomSnapshotHash !== currentBomSnapshotHash) {
      staleEntries.push({
        sequence: entry.sequence,
        entryHash,
        bomSnapshotHash: entry.bomSnapshotHash,
        status: "STALE_SNAPSHOT"
      });
    }
    expectedPreviousHash = entryHash;
  }

  return {
    chainIntact,
    isCurrentSnapshot: validSnapshotHash && staleEntries.length === 0,
    staleEntries,
    errors
  };
}
