import type {
  AppId,
  AppUserId,
} from "../src/index.js";

type Assert<T extends true> = T;
type IsAssignable<From, To> = [From] extends [To] ? true : false;

type PlainStringIsNotAppId = Assert<IsAssignable<string, AppId> extends false ? true : false>;
type AppUserIdIsNotAppId = Assert<IsAssignable<AppUserId, AppId> extends false ? true : false>;

declare const appId: AppId;
declare const appUserId: AppUserId;
void [appId, appUserId];
