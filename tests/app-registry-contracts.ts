import type { AppId } from "../src/identity/identity.types.js";
import type {
  AppRegistration,
  AppRegistryPort,
  AppStatus,
  RegisterAppInput,
} from "../src/app-registry/index.js";

type Assert<T extends true> = T;
type IsAssignable<From, To> = [From] extends [To] ? true : false;

type StatusCannotBeUnknown = Assert<
  IsAssignable<"deleted", AppStatus> extends false ? true : false
>;
type RegistrationRequiresBrandedId = Assert<
  IsAssignable<string, RegisterAppInput["appId"]> extends false ? true : false
>;
type AppIdRemainsBranded = Assert<IsAssignable<AppId, AppRegistration["appId"]>>;

declare const registry: AppRegistryPort;
void registry;
