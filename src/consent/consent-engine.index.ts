export {
  ConsentNotFoundError,
  InvalidConsentRequestError,
} from "./consent-engine.types.js";

export type {
  ConsentAuditEvent,
  ConsentEnginePort,
  ConsentIdGenerator,
  GrantConsentInput,
  RevokeConsentInput,
} from "./consent-engine.types.js";

export { ConsentEngineService } from "./consent-engine.service.js";
