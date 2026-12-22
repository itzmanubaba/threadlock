import {
  analyzeEcoBlastRadius as analyzeAction,
  generateDHFCompliancePacket as generatePacketAction,
  recordEcoSignoff as recordSignoffAction,
  updateEcoParameters as updateParametersAction,
  verifyEcoReleaseGate as verifyGateAction
} from "./actions/ecoActions";
import {
  deleteGraphConnectionId
} from "./storage/canonicalStore";
import {
  registerGraphConnection
} from "./graph/twgService";
import { handler } from "./resolvers/uiResolver";
import { releaseWorkflowValidator } from "./validators/releaseWorkflowValidator";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Logs the action name and field names only, never the values. */
function payloadFromEvent(action: string, event: unknown): unknown {
  console.log(`ThreadLock action ${action}`, isRecord(event) ? Object.keys(event).sort() : typeof event);
  return isRecord(event) && "payload" in event ? event.payload : event;
}

export { handler };

export const releaseValidator = releaseWorkflowValidator;

export async function analyzeEcoBlastRadius(event: unknown) {
  return analyzeAction(payloadFromEvent("analyzeEcoBlastRadius", event));
}

export async function updateEcoParameters(event: unknown) {
  return updateParametersAction(payloadFromEvent("updateEcoParameters", event));
}

export async function recordEcoSignoff(event: unknown) {
  return recordSignoffAction(payloadFromEvent("recordEcoSignoff", event));
}

export async function verifyEcoReleaseGate(event: unknown) {
  return verifyGateAction(payloadFromEvent("verifyEcoReleaseGate", event));
}

export async function generateDhfCompliancePacket(event: unknown) {
  return generatePacketAction(payloadFromEvent("generateDhfCompliancePacket", event));
}

/** Forge documents `{ action, name, connectionId, configProperties }`, shown inside `body`. */
function connectionDetails(event: unknown): {
  connectionId: string;
  action: "CREATED" | "UPDATED" | "DELETED";
} {
  const request =
    isRecord(event) && isRecord(event.body)
      ? event.body
      : isRecord(event) && isRecord(event.payload)
        ? event.payload
        : event;
  if (!isRecord(request)) {
    throw new TypeError("Teamwork Graph connection event must be an object.");
  }
  const { action, connectionId } = request;
  if (action !== "CREATED" && action !== "UPDATED" && action !== "DELETED") {
    throw new TypeError("Teamwork Graph connection event has an unsupported action.");
  }
  if (typeof connectionId !== "string" || !connectionId.trim()) {
    throw new TypeError("Teamwork Graph connection event has no connectionId.");
  }
  return { connectionId, action };
}

export async function graphConnector(event: unknown) {
  const { connectionId, action } = connectionDetails(event);
  if (action === "DELETED") {
    await deleteGraphConnectionId();
    return { success: true, status: "disconnected" };
  }
  const ingestion = await registerGraphConnection(connectionId);
  return { success: true, status: "connected", ingestion };
}
