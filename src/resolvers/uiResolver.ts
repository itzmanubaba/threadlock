import { makeResolver } from "@forge/resolver";
import {
  acknowledgeSop,
  analyzeEcoBlastRadius,
  generateDHFCompliancePacket,
  getControlTower,
  getSopGovernance,
  registerBomNode,
  registerEco,
  recordEcoSignoff,
  removeBomNode,
  updateEcoParameters,
  verifyEcoReleaseGate
} from "../actions/ecoActions";

interface ResolverRequest {
  payload: unknown;
  context?: unknown;
}

const handlers = {
  "get-control-tower": ({ payload, context }: ResolverRequest) =>
    getControlTower({
      ...(typeof payload === "object" && payload !== null && !Array.isArray(payload)
        ? payload
        : {}),
      context
    }),
  "register-bom-node": ({ payload }: ResolverRequest) =>
    registerBomNode(payload),
  "remove-bom-node": ({ payload }: ResolverRequest) => removeBomNode(payload),
  "get-sop-governance": ({ payload }: ResolverRequest) =>
    getSopGovernance(payload),
  "register-eco": ({ payload }: ResolverRequest) =>
    registerEco(payload),
  "analyze-eco-blast-radius": ({ payload }: ResolverRequest) =>
    analyzeEcoBlastRadius(payload),
  "update-eco-parameters": ({ payload }: ResolverRequest) =>
    updateEcoParameters(payload),
  "record-eco-signoff": ({ payload }: ResolverRequest) =>
    recordEcoSignoff(payload),
  "verify-eco-release-gate": ({ payload }: ResolverRequest) =>
    verifyEcoReleaseGate(payload),
  "generate-dhf-compliance-packet": ({ payload }: ResolverRequest) =>
    generateDHFCompliancePacket(payload),
  "acknowledge-sop": ({ payload }: ResolverRequest) => acknowledgeSop(payload)
};

type Handler = (request: ResolverRequest) => Promise<object>;

/** Forge shortens thrown messages, so failures are returned for the UI to raise. */
function reportErrors(handle: Handler): Handler {
  return async (request) => {
    try {
      return await handle(request);
    } catch (error) {
      console.error(error);
      return { errorMessage: error instanceof Error ? error.message : String(error) };
    }
  };
}

export const handler = makeResolver(
  Object.fromEntries(
    Object.entries(handlers).map(([key, handle]) => [key, reportErrors(handle)])
  )
);
