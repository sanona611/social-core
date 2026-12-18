import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { PostgresPersistence } from "../src/postgres/postgres.persistence.js";
import { PostgresAppRegistryPersistence } from "../src/postgres/app-registry.persistence.js";
import { PostgresPresencePersistence } from "../src/postgres/presence.persistence.js";
import type { AppId, AppUserId, GlobalUserId, IdentityId } from "../src/identity/identity.types.js";
import type { AppRegistration } from "../src/app-registry/app-registry.types.js";
import type { AuditEvent } from "../src/audit/audit.types.js";

const databaseUrl = process.env.DATABASE_URL;
test("PostgreSQL persistence integration", { skip: !databaseUrl }, async (t) => {
  const pool = new Pool({ connectionString: databaseUrl, max: 12 });
  const persistence = new PostgresPersistence(pool);
  const appRegistry = new PostgresAppRegistryPersistence(pool);
  const suffix = randomUUID().replaceAll("-", "");
  const appA = `it-a-${suffix}` as AppId;
  const appB = `it-b-${suffix}` as AppId;
  const now = new Date();
  const uniqueHash = (label: string): string =>
    createHash("sha256").update(`${suffix}:${label}`).digest("hex");

  const register = async (appId: AppId, slug: string): Promise<void> => {
    const app: AppRegistration = {
      appId, slug, displayName: slug, status: "active", createdAt: now, updatedAt: now,
    };
    await appRegistry.create(app);
    assert.equal((await appRegistry.findById(appId))?.slug, slug);
  };

  try {
    await t.test("app registry enforces uniqueness", async () => {
      await register(appA, `it-a-${suffix}`);
      await register(appB, `it-b-${suffix}`);
      await assert.rejects(
        persistence.create({
          appId: `it-c-${suffix}` as AppId, slug: `it-a-${suffix}`,
          displayName: "duplicate", status: "active", createdAt: now, updatedAt: now,
        }),
      );
      assert.equal((await appRegistry.list()).some((app) => app.appId === appA), true);
    });


    await t.test("session and friendship security mutations write audit events atomically", async () => {
      const first = `audit-user-a-${suffix}` as AppUserId;
      const second = `audit-user-b-${suffix}` as AppUserId;
      await pool.query(
        "INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$2),($1,$3)",
        [appA,first,second],
      );

      const sessionId = randomUUID();
      await persistence.createSessionAtomically({
        session: {
          id: sessionId, appId: appA, appUserId: first,
          accessTokenHash: uniqueHash("audit-session-access"), createdAt: now,
          accessExpiresAt: new Date(now.getTime() + 60_000), revokedAt: null,
        },
        refreshToken: {
          id: randomUUID(), sessionId, familyId: randomUUID(),
          tokenHash: uniqueHash("audit-session-refresh"), issuedAt: now,
          expiresAt: new Date(now.getTime() + 86_400_000), consumedAt: null,
          replacedByTokenId: null, revokedAt: null,
        },
      });
      await persistence.revokeSessionAtomically({
        appId: appA, appUserId: first, sessionId, revokedAt: now,
      });
      const sessionAudit = await pool.query(
        "SELECT actor_id FROM social_audit_events WHERE app_id=$1 AND action='authentication.session_revoked' AND resource_id=$2",
        [appA,sessionId],
      );
      assert.equal(sessionAudit.rowCount,1);
      assert.equal(sessionAudit.rows[0].actor_id,first);

      const request = await persistence.sendFriendRequest({
        appId: appA, requesterId: first, addresseeId: second, now,
      });
      await persistence.respondToFriendRequest({
        appId: appA, requestId: request.requestId, actorId: second, accept: true, now,
      });
      assert.equal(await persistence.removeFriendship({
        appId: appA, userId: first, friendId: second, now,
      }),true);
      await persistence.blockUser({appId:appA,blockerId:first,blockedId:second,now});
      assert.equal(await persistence.unblockUser({
        appId:appA,blockerId:first,blockedId:second,
      }),true);

      const friendshipAudit = await pool.query(
        `SELECT action FROM social_audit_events
         WHERE app_id=$1 AND resource_type IN ('friendship','user_block')
           AND action IN ('friendship.request_sent','friendship.request_accepted',
             'friendship.removed','friendship.user_blocked','friendship.user_unblocked')
         ORDER BY sequence`,
        [appA],
      );
      assert.deepEqual(friendshipAudit.rows.map((row) => row.action), [
        "friendship.request_sent","friendship.request_accepted","friendship.removed",
        "friendship.user_blocked","friendship.user_unblocked",
      ]);
    });

    await t.test("OIDC credential nonces are app-scoped and consumed exactly once", async () => {
      const nonce = `oidc-nonce-${suffix}-${randomUUID()}`;
      const expiresAt = new Date(now.getTime() + 5 * 60_000);
      await persistence.issue(appA, nonce, expiresAt, now);
      assert.equal(await persistence.consume(appA, nonce), true);
      assert.equal(await persistence.consume(appA, nonce), false);

      const appScopedNonce = `oidc-app-scope-${suffix}-${randomUUID()}`;
      await persistence.issue(appA, appScopedNonce, expiresAt, now);
      assert.equal(await persistence.consume(appB, appScopedNonce), false);
      assert.equal(await persistence.consume(appA, appScopedNonce), true);

      const concurrentNonce = `oidc-concurrent-${suffix}-${randomUUID()}`;
      await persistence.issue(appA, concurrentNonce, expiresAt, now);
      const concurrentResults = await Promise.all(
        Array.from({ length: 8 }, () => persistence.consume(appA, concurrentNonce)),
      );
      assert.equal(concurrentResults.filter(Boolean).length, 1);
      assert.equal(concurrentResults.filter((result) => !result).length, 7);
    });

    await t.test("external identity is unique per app and provider identity", async () => {
      const u1=`ext-1-${suffix}` as AppUserId, u2=`ext-2-${suffix}` as AppUserId, ub=`ext-b-${suffix}` as AppUserId;
      await pool.query("INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$2),($1,$3),($4,$5)",[appA,u1,u2,appB,ub]);
      const make=(id:string,user:AppUserId,app:AppId=appA)=>({id:id as IdentityId,appId:app,appUserId:user,provider:"google",issuer:"https://accounts.google.com",subject:`subject-${suffix}`,verifiedAt:now});
      const outcomes=await Promise.allSettled([persistence.attachAtomically(make(`ext-a-${suffix}`,u1)),persistence.attachAtomically(make(`ext-b-${suffix}`,u2))]);
      assert.equal(outcomes.filter(x=>x.status==="fulfilled").length,1); assert.equal(outcomes.filter(x=>x.status==="rejected").length,1);
      assert.ok(await persistence.findByProviderIdentity({appId:appA,provider:"google",issuer:"https://accounts.google.com",subject:`subject-${suffix}`}));
      await persistence.attachAtomically(make(`ext-c-${suffix}`,ub,appB));
      assert.ok(await persistence.findByProviderIdentity({appId:appB,provider:"google",issuer:"https://accounts.google.com",subject:`subject-${suffix}`}));
    });

    await t.test("concurrent first logins resolve to one account and one external identity", async () => {
      const identity={provider:"google" as const,issuer:"https://accounts.google.com",subject:`first-login-${suffix}`,verifiedAt:now};
      const make=(user:string,id:string)=>persistence.resolveOrCreateAccountAtomically({
        appId:appA,appUserId:user as AppUserId,identityId:id as IdentityId,identity,
      });
      const outcomes=await Promise.all([
        make(`first-user-a-${suffix}`,`first-identity-a-${suffix}`),
        make(`first-user-b-${suffix}`,`first-identity-b-${suffix}`),
      ]);
      assert.equal(outcomes[0].appUserId,outcomes[1].appUserId);
      assert.equal(outcomes.filter(x=>x.created).length,1);
      const accounts=await pool.query(
        "SELECT count(*)::int AS count FROM social_app_accounts WHERE app_id=$1 AND app_user_id IN ($2,$3)",
        [appA,`first-user-a-${suffix}`,`first-user-b-${suffix}`],
      );
      assert.equal(accounts.rows[0].count,1);
      const linked=await persistence.findByProviderIdentity({appId:appA,provider:"google",issuer:identity.issuer,subject:identity.subject});
      assert.equal(linked?.appUserId,outcomes[0].appUserId);
    });

    await t.test("account, external identity, and initial session are provisioned atomically", async () => {
      const subject = `atomic-provision-${suffix}`, appUserId = `atomic-user-${suffix}` as AppUserId;
      const sessionId = randomUUID(), familyId = randomUUID(), tokenId = randomUUID();
      const identity = { provider: "google" as const, issuer: "https://accounts.google.com", subject, verifiedAt: now };
      await persistence.defineRoleAtomically({
        appId: appA, roleId: "default.user", name: `Default User ${suffix}`,
        permissions: ["profiles.read"], createdAt: now,
      });
      const session = { id: sessionId, appId: appA, appUserId, accessTokenHash: uniqueHash("atomic-access"), createdAt: now, accessExpiresAt: new Date(now.getTime()+900_000), revokedAt: null };
      const refreshToken = { id: tokenId, sessionId, familyId, tokenHash: uniqueHash("atomic-refresh"), issuedAt: now, expiresAt: new Date(now.getTime()+30*86_400_000), consumedAt: null, replacedByTokenId: null, revokedAt: null };
      const result = await persistence.provisionAccountAndSessionAtomically({ appId: appA, proposedAppUserId: appUserId, identityId: `atomic-identity-${suffix}` as IdentityId, identity, session: { session, refreshToken }, defaultUserRoleId: "default.user" });
      assert.deepEqual(result, { appUserId, created: true });
      const stored = await pool.query("SELECT a.app_user_id,i.subject,s.session_id,r.token_id FROM social_app_accounts a JOIN social_external_identities i ON i.app_id=a.app_id AND i.app_user_id=a.app_user_id JOIN social_sessions s ON s.app_id=a.app_id AND s.app_user_id=a.app_user_id JOIN social_refresh_tokens r ON r.session_id=s.session_id WHERE a.app_id=$1 AND a.app_user_id=$2", [appA,appUserId]);
      assert.equal(stored.rowCount,1); assert.equal(stored.rows[0].subject,subject); assert.equal(stored.rows[0].session_id,sessionId); assert.equal(stored.rows[0].token_id,tokenId);
      const roleAssignment = await pool.query(
        "SELECT assigned_by FROM social_user_roles WHERE app_id=$1 AND app_user_id=$2 AND role_id='default.user'",
        [appA,appUserId],
      );
      assert.equal(roleAssignment.rowCount,1);
      assert.equal(roleAssignment.rows[0].assigned_by,"system:account-provisioning");
      const roleAudit = await pool.query(
        "SELECT action,actor_id FROM social_audit_events WHERE app_id=$1 AND action='authorization.role_assigned' AND resource_id=$2",
        [appA,appUserId],
      );
      assert.equal(roleAudit.rowCount,1);
      assert.equal(roleAudit.rows[0].actor_id,"system:account-provisioning");
      const provisionAudit = await pool.query(
        "SELECT actor_type,actor_id,metadata FROM social_audit_events WHERE app_id=$1 AND action='authentication.session_created' AND resource_id=$2",
        [appA,sessionId],
      );
      assert.equal(provisionAudit.rowCount,1);
      assert.equal(provisionAudit.rows[0].actor_type,"user");
      assert.equal(provisionAudit.rows[0].actor_id,appUserId);
      assert.equal(provisionAudit.rows[0].metadata.authenticationMethod,"google");
      const nextSessionId = randomUUID(), nextUser = `unused-account-${suffix}` as AppUserId;
      const existingResult = await persistence.provisionAccountAndSessionAtomically({ appId: appA, proposedAppUserId: nextUser, identityId: `unused-identity-${suffix}` as IdentityId, identity, session: { session: { ...session, id: nextSessionId, appUserId: nextUser }, refreshToken: { ...refreshToken, id: randomUUID(), sessionId: nextSessionId, familyId: randomUUID(), tokenHash: uniqueHash("atomic-refresh-second") } } });
      assert.deepEqual(existingResult,{appUserId,created:false});
      const rollbackSubject = `atomic-rollback-${suffix}`;
      await assert.rejects(() => persistence.provisionAccountAndSessionAtomically({ appId: appA, proposedAppUserId: `rollback-user-${suffix}` as AppUserId, identityId: `rollback-identity-${suffix}` as IdentityId, identity: { ...identity, subject: rollbackSubject }, session: { session, refreshToken: { ...refreshToken, id: randomUUID(), tokenHash: uniqueHash("atomic-rollback-refresh") } } }));
      const rolledBack = await pool.query("SELECT 1 FROM social_external_identities WHERE app_id=$1 AND provider='google' AND issuer=$2 AND subject=$3", [appA,identity.issuer,rollbackSubject]);
      assert.equal(rolledBack.rowCount,0);
    });

    await t.test("session refresh rotation is atomic and reuse revokes the family", async () => {
      const appUserId = `it-session-user-${suffix}` as AppUserId;
      await pool.query(
        "INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$2)",
        [appA,appUserId],
      );
      const sessionId = randomUUID();
      const familyId = randomUUID();
      const refreshId = randomUUID();
      const refreshHash = uniqueHash("refresh-initial");
      await persistence.createSessionAtomically({
        session: {
          id: sessionId, appId: appA, appUserId,
          accessTokenHash: uniqueHash("access-initial"), createdAt: now,
          accessExpiresAt: new Date(now.getTime() + 15 * 60_000), revokedAt: null,
        },
        refreshToken: {
          id: refreshId, sessionId, familyId, tokenHash: refreshHash,
          issuedAt: now, expiresAt: new Date(now.getTime() + 30 * 86_400_000),
          consumedAt: null, replacedByTokenId: null, revokedAt: null,
        },
      });
      const rotated = await persistence.rotateRefreshTokenAtomically({
        presentedTokenHash: refreshHash, now: new Date(now.getTime() + 1000),
        nextAccessTokenHash: uniqueHash("access-rotated"),
        nextAccessExpiresAt: new Date(now.getTime() + 16 * 60_000),
        nextRefreshToken: {
          id: randomUUID(), tokenHash: uniqueHash("refresh-rotated"),
          issuedAt: new Date(now.getTime() + 1000),
          expiresAt: new Date(now.getTime() + 31 * 86_400_000),
          consumedAt: null, replacedByTokenId: null, revokedAt: null,
        },
      });
      assert.deepEqual(rotated, { status: "rotated", sessionId });
      const reused = await persistence.rotateRefreshTokenAtomically({
        presentedTokenHash: refreshHash, now: new Date(now.getTime() + 2000),
        nextAccessTokenHash: uniqueHash("access-reuse-attempt"),
        nextAccessExpiresAt: new Date(now.getTime() + 17 * 60_000),
        nextRefreshToken: {
          id: randomUUID(), tokenHash: uniqueHash("refresh-reuse-attempt"),
          issuedAt: new Date(now.getTime() + 2000),
          expiresAt: new Date(now.getTime() + 32 * 86_400_000),
          consumedAt: null, replacedByTokenId: null, revokedAt: null,
        },
      });
      assert.deepEqual(reused, { status: "reuse_detected" });
      const createdAudit = await pool.query(
        "SELECT actor_id FROM social_audit_events WHERE app_id=$1 AND action='authentication.session_created' AND resource_id=$2",
        [appA,sessionId],
      );
      assert.equal(createdAudit.rowCount,1);
      assert.equal(createdAudit.rows[0].actor_id,appUserId);
      const session = await pool.query(
        "SELECT revoked_at FROM social_sessions WHERE session_id=$1", [sessionId],
      );
      assert.ok(session.rows[0].revoked_at);
      const tokens = await pool.query(
        "SELECT count(*)::int AS count FROM social_refresh_tokens WHERE family_id=$1 AND revoked_at IS NOT NULL",
        [familyId],
      );
      assert.equal(tokens.rows[0].count, 2);
      const reuseAudit = await pool.query(
        "SELECT actor_type,actor_id,outcome,reason_code FROM social_audit_events WHERE app_id=$1 AND action='authentication.refresh_token_reuse_detected' AND resource_id=$2",
        [appA,sessionId],
      );
      assert.equal(reuseAudit.rowCount,1);
      assert.equal(reuseAudit.rows[0].actor_type,"user");
      assert.equal(reuseAudit.rows[0].actor_id,appUserId);
      assert.equal(reuseAudit.rows[0].outcome,"denied");
      assert.equal(reuseAudit.rows[0].reason_code,"refresh_token_reuse");
    });

    await t.test("concurrent refresh reuse revokes the rotated token family", async () => {
      const user = `concurrent-refresh-user-${suffix}` as AppUserId;
      await pool.query("INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$2)", [appA,user]);
      const sessionId = randomUUID();
      const familyId = randomUUID();
      const refreshId = randomUUID();
      const refreshHash = uniqueHash("concurrent-refresh-presented");
      await persistence.createSessionAtomically({
        session: {
          id: sessionId, appId: appA, appUserId: user,
          accessTokenHash: uniqueHash("concurrent-refresh-access"),
          createdAt: now, accessExpiresAt: new Date(now.getTime() + 15 * 60_000), revokedAt: null,
        },
        refreshToken: {
          id: refreshId, sessionId, familyId, tokenHash: refreshHash,
          issuedAt: now, expiresAt: new Date(now.getTime() + 30 * 86_400_000),
          consumedAt: null, replacedByTokenId: null, revokedAt: null,
        },
      });
      const rotate = (label: string, offset: number) => persistence.rotateRefreshTokenAtomically({
        presentedTokenHash: refreshHash,
        now: new Date(now.getTime() + offset),
        nextAccessTokenHash: uniqueHash(`concurrent-access-${label}`),
        nextAccessExpiresAt: new Date(now.getTime() + 15 * 60_000 + offset),
        nextRefreshToken: {
          id: randomUUID(), tokenHash: uniqueHash(`concurrent-refresh-${label}`),
          issuedAt: new Date(now.getTime() + offset),
          expiresAt: new Date(now.getTime() + 30 * 86_400_000 + offset),
          consumedAt: null, replacedByTokenId: null, revokedAt: null,
        },
      });
      const outcomes = await Promise.all([rotate("a", 1000), rotate("b", 1001)]);
      assert.equal(outcomes.filter(item => item.status === "rotated").length, 1);
      assert.equal(outcomes.filter(item => item.status === "reuse_detected").length, 1);
      const state = await pool.query(
        `SELECT s.revoked_at, count(r.token_id)::int AS token_count,
                count(r.token_id) FILTER (WHERE r.revoked_at IS NOT NULL)::int AS revoked_count
         FROM social_sessions s JOIN social_refresh_tokens r ON r.session_id=s.session_id
         WHERE s.session_id=$1 GROUP BY s.session_id`,
        [sessionId],
      );
      assert.equal(state.rows[0].token_count, 2);
      assert.equal(state.rows[0].revoked_count, 2);
      assert.ok(state.rows[0].revoked_at);
    });

    await t.test("concurrent revoke-other operations use deterministic session locking", async () => {
      const user = `concurrent-revoke-user-${suffix}` as AppUserId;
      await pool.query("INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$2)", [appA,user]);
      const create = async (label: string) => {
        const sessionId = randomUUID();
        await persistence.createSessionAtomically({
          session: {
            id: sessionId, appId: appA, appUserId: user,
            accessTokenHash: uniqueHash(`concurrent-revoke-access-${label}`),
            createdAt: now, accessExpiresAt: new Date(now.getTime()+60_000), revokedAt: null,
          },
          refreshToken: {
            id: randomUUID(), sessionId, familyId: randomUUID(),
            tokenHash: uniqueHash(`concurrent-revoke-refresh-${label}`),
            issuedAt: now, expiresAt: new Date(now.getTime()+30*86_400_000),
            consumedAt: null, replacedByTokenId: null, revokedAt: null,
          },
        });
        return sessionId;
      };
      const [first, second] = await Promise.all([create("first"),create("second")]);
      const outcomes = await Promise.allSettled([
        persistence.revokeOtherSessionsAtomically({
          appId:appA,appUserId:user,exceptSessionId:first,revokedAt:new Date(now.getTime()+1000),
        }),
        persistence.revokeOtherSessionsAtomically({
          appId:appA,appUserId:user,exceptSessionId:second,revokedAt:new Date(now.getTime()+1001),
        }),
      ]);
      assert.equal(outcomes.filter(item=>item.status==="fulfilled").length,1);
      const rejected = outcomes.find(item=>item.status==="rejected");
      assert.ok(rejected && rejected.status==="rejected");
      assert.match(String(rejected.reason),/CURRENT_SESSION_NOT_OWNED_OR_REVOKED/);
      const active = await persistence.listActiveSessions({appId:appA,appUserId:user,now:new Date(now.getTime()+2000)});
      assert.equal(active.length,1);
    });

    await t.test("concurrent refresh rotation and session revocation use session-first locking", async () => {
      const user = `concurrent-rotate-revoke-user-${suffix}` as AppUserId;
      await pool.query("INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$2)", [appA,user]);
      const sessionId = randomUUID();
      const familyId = randomUUID();
      const refreshHash = uniqueHash("concurrent-rotate-revoke-refresh");
      await persistence.createSessionAtomically({
        session: {
          id: sessionId, appId: appA, appUserId: user,
          accessTokenHash: uniqueHash("concurrent-rotate-revoke-access"),
          createdAt: now, accessExpiresAt: new Date(now.getTime()+60_000), revokedAt: null,
        },
        refreshToken: {
          id: randomUUID(), sessionId, familyId, tokenHash: refreshHash,
          issuedAt: now, expiresAt: new Date(now.getTime()+30*86_400_000),
          consumedAt: null, replacedByTokenId: null, revokedAt: null,
        },
      });
      const rotation = persistence.rotateRefreshTokenAtomically({
        presentedTokenHash: refreshHash,
        now: new Date(now.getTime()+1000),
        nextAccessTokenHash: uniqueHash("concurrent-rotate-revoke-next-access"),
        nextAccessExpiresAt: new Date(now.getTime()+61_000),
        nextRefreshToken: {
          id: randomUUID(), tokenHash: uniqueHash("concurrent-rotate-revoke-next-refresh"),
          issuedAt: new Date(now.getTime()+1000), expiresAt: new Date(now.getTime()+31*86_400_000),
          consumedAt: null, replacedByTokenId: null, revokedAt: null,
        },
      });
      const revocation = persistence.revokeSessionAtomically({
        appId: appA, appUserId: user, sessionId, revokedAt: new Date(now.getTime()+1001),
      });
      const [rotated] = await Promise.all([rotation,revocation]);
      assert.ok(rotated.status==="rotated" || rotated.status==="revoked");
      const state = await pool.query(
        `SELECT s.revoked_at, count(r.token_id)::int AS token_count,
                count(r.token_id) FILTER (WHERE r.revoked_at IS NOT NULL)::int AS revoked_count
         FROM social_sessions s LEFT JOIN social_refresh_tokens r ON r.session_id=s.session_id
         WHERE s.session_id=$1 GROUP BY s.session_id`,
        [sessionId],
      );
      assert.ok(state.rows[0].revoked_at);
      assert.ok(state.rows[0].token_count>=1);
      assert.equal(state.rows[0].revoked_count,state.rows[0].token_count);
    });

    await t.test("session listing and revoke-other are account-scoped and revoke refresh credentials atomically", async () => {
      const user = `session-management-user-${suffix}` as AppUserId;
      const otherUser = `session-management-other-${suffix}` as AppUserId;
      await pool.query(
        "INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$2),($1,$3),($4,$2)",
        [appA,user,otherUser,appB],
      );
      const create = async (appId: AppId, appUserId: AppUserId, label: string, accessExpiresInMs = 60_000, refreshExpiresInMs = 60_000) => {
        const sessionId = randomUUID();
        const familyId = randomUUID();
        const tokenId = randomUUID();
        const accessExpiresAt = new Date(now.getTime() + accessExpiresInMs);
        const createdAt = accessExpiresAt < now ? new Date(accessExpiresAt.getTime() - 1) : now;
        await persistence.createSessionAtomically({
          session: {
            id: sessionId, appId, appUserId, accessTokenHash: uniqueHash(`session-access-${label}`),
            createdAt, accessExpiresAt, revokedAt: null,
          },
          refreshToken: {
            id: tokenId, sessionId, familyId, tokenHash: uniqueHash(`session-refresh-${label}`),
            issuedAt: now, expiresAt: new Date(now.getTime() + refreshExpiresInMs),
            consumedAt: null, replacedByTokenId: null, revokedAt: null,
          },
        });
        return { sessionId, tokenId };
      };
      const current = await create(appA,user,"current");
      const oldOne = await create(appA,user,"old-one");
      const oldTwo = await create(appA,user,"old-two");
      const consumedOnly = await create(appA,user,"consumed-only");
      const accessExpired = await create(appA,user,"access-expired",-1,60_000);
      await pool.query(
        "UPDATE social_refresh_tokens SET consumed_at=$2 WHERE token_id=$1",
        [consumedOnly.tokenId,now],
      );
      await create(appA,otherUser,"other-user");
      await create(appB,user,"other-app");

      const listed = await persistence.listActiveSessions({appId:appA,appUserId:user,now});
      assert.deepEqual(new Set(listed.map(item=>item.sessionId)),new Set([current.sessionId,oldOne.sessionId,oldTwo.sessionId,accessExpired.sessionId]));
      assert.equal(listed.length,4);
      assert.ok(!listed.some(item=>item.sessionId===consumedOnly.sessionId));

      assert.equal(await persistence.revokeOtherSessionsAtomically({
        appId:appA,appUserId:user,exceptSessionId:current.sessionId,revokedAt:new Date(now.getTime()+1000),
      }),3);
      const remaining = await persistence.listActiveSessions({appId:appA,appUserId:user,now:new Date(now.getTime()+2000)});
      assert.deepEqual(remaining.map(item=>item.sessionId),[current.sessionId]);

      // A caller cannot revoke another account's session, even within the same app.
      await persistence.revokeSessionAtomically({
        appId:appA,appUserId:otherUser,sessionId:current.sessionId,revokedAt:new Date(now.getTime()+2500),
      });
      const protectedSession = await pool.query(
        "SELECT revoked_at FROM social_sessions WHERE session_id=$1", [current.sessionId],
      );
      assert.equal(protectedSession.rows[0].revoked_at,null);

      const tokenRows = await pool.query(
        "SELECT token_id,revoked_at FROM social_refresh_tokens WHERE token_id = ANY($1::uuid[])",
        [[current.tokenId,oldOne.tokenId,oldTwo.tokenId,accessExpired.tokenId]],
      );
      const tokenById = new Map(tokenRows.rows.map(row=>[row.token_id,row.revoked_at]));
      assert.equal(tokenById.get(current.tokenId),null);
      assert.ok(tokenById.get(oldOne.tokenId));
      assert.ok(tokenById.get(oldTwo.tokenId));
      assert.ok(tokenById.get(accessExpired.tokenId));

      await persistence.revokeSessionAtomically({
        appId:appA,appUserId:user,sessionId:current.sessionId,revokedAt:new Date(now.getTime()+2600),
      });
      const revokedCurrent = await pool.query(
        "SELECT revoked_at FROM social_sessions WHERE session_id=$1", [current.sessionId],
      );
      assert.ok(revokedCurrent.rows[0].revoked_at);
      const revokedCurrentToken = await pool.query(
        "SELECT revoked_at FROM social_refresh_tokens WHERE token_id=$1", [current.tokenId],
      );
      assert.ok(revokedCurrentToken.rows[0].revoked_at);

      await assert.rejects(
        persistence.revokeOtherSessionsAtomically({
          appId:appA,appUserId:otherUser,exceptSessionId:current.sessionId,revokedAt:new Date(now.getTime()+3000),
        }),
        /CURRENT_SESSION_NOT_OWNED_OR_REVOKED/,
      );
      await assert.rejects(
        persistence.revokeOtherSessionsAtomically({
          appId:appB,appUserId:user,exceptSessionId:current.sessionId,revokedAt:new Date(now.getTime()+3000),
        }),
        /CURRENT_SESSION_NOT_OWNED_OR_REVOKED/,
      );
    });

    await t.test("concurrent consent grants create one active consent and one audit event", async () => {
      const globalUserId = `it-user-${suffix}` as GlobalUserId;
      await pool.query(
        "INSERT INTO social_global_identities(global_user_id,created_at) VALUES($1,$2)",
        [globalUserId, now],
      );
      const createGrant = (id: string) => {
        const consent = {
          id, globalUserId, sourceAppId: appA, targetAppId: appB,
          permission: "profile.display_name" as const, grantedAt: now,
          revokedAt: null, policyVersion: "integration-v1",
        };
        return persistence.grantAtomically({
          consent,
          auditEvent: {
            type: "consent.granted", consentId: id, globalUserId, sourceAppId: appA,
            targetAppId: appB, permission: consent.permission,
            policyVersion: consent.policyVersion, occurredAt: now,
          },
        });
      };
      const [first, second] = await Promise.all([
        createGrant(`consent-1-${suffix}`), createGrant(`consent-2-${suffix}`),
      ]);
      assert.equal(first.id, second.id);
      const rows = await pool.query(
        "SELECT count(*)::int AS count FROM social_consents WHERE global_user_id=$1 AND source_app_id=$2 AND target_app_id=$3 AND permission=$4 AND revoked_at IS NULL",
        [globalUserId, appA, appB, "profile.display_name"],
      );
      assert.equal(rows.rows[0].count, 1);
      const audit = await pool.query(
        "SELECT count(*)::int AS count FROM social_consent_audit WHERE global_user_id=$1",
        [globalUserId],
      );
      assert.equal(audit.rows[0].count, 1);
      const revoked = await persistence.revokeAtomically({
        consentId: first.id, globalUserId, sourceAppId: appA, targetAppId: appB,
        permission: "profile.display_name", revokedAt: new Date(now.getTime() + 1000),
        auditEvent: {
          type: "consent.revoked", consentId: first.id, globalUserId, sourceAppId: appA,
          targetAppId: appB, permission: "profile.display_name",
          policyVersion: "integration-v1", occurredAt: new Date(now.getTime() + 1000),
        },
      });
      assert.ok(revoked?.revokedAt);
      assert.equal(await persistence.findActive({
        globalUserId, sourceAppId: appA, targetAppId: appB, permission: "profile.display_name",
      }), null);
    });


    await t.test("app profiles persist atomically with app-scoped usernames", async () => {
      const userA = `profile-a-${suffix}` as AppUserId;
      const userB = `profile-b-${suffix}` as AppUserId;
      await pool.query(
        "INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$2),($1,$3),($4,$3)",
        [appA,userA,userB,appB],
      );
      const profile = (appId: AppId, appUserId: AppUserId, displayName: string) => ({
        appId, appUserId, username: "same_profile_name", displayName, bio: null, avatarUrl: null,
        createdAt: now, updatedAt: now,
      });
      const first = await persistence.saveAtomically(profile(appA,userA,"Profile A"));
      assert.equal(first.username,"same_profile_name");
      assert.equal((await persistence.findByAccount({appId:appA,appUserId:userA}))?.displayName,"Profile A");
      assert.equal((await persistence.findByUsername({appId:appA,username:"same_profile_name"}))?.appUserId,userA);
      await assert.rejects(persistence.saveAtomically(profile(appA,userB,"Duplicate")));
      const otherTenant = await persistence.saveAtomically(profile(appB,userB,"Profile B"));
      assert.equal(otherTenant.username,"same_profile_name");
      const updated = await persistence.saveAtomically({...first,displayName:"Updated",updatedAt:new Date(now.getTime()+1000)});
      assert.equal(updated.displayName,"Updated");
      assert.equal(updated.createdAt.getTime(),first.createdAt.getTime());
    });


    await t.test("friend requests, blocking, and app isolation are enforced", async () => {
      const alice = `friend-a-${suffix}` as AppUserId;
      const bob = `friend-b-${suffix}` as AppUserId;
      const carol = `friend-c-${suffix}` as AppUserId;
      const dave = `friend-d-${suffix}` as AppUserId;
      await pool.query("INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$2),($1,$3),($4,$5),($4,$6)",[appA,alice,bob,appB,carol,dave]);
      const pairA = `message-pair-a-${suffix}` as AppUserId;
      const pairB = `message-pair-b-${suffix}` as AppUserId;
      await pool.query("INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$2),($1,$3)", [appA,pairA,pairB]);
      const requestRace = await Promise.allSettled([
        persistence.sendFriendRequest({appId:appA,requesterId:pairA,addresseeId:pairB,now}),
        persistence.sendFriendRequest({appId:appA,requesterId:pairB,addresseeId:pairA,now}),
      ]);
      assert.equal(requestRace.filter(x => x.status === "fulfilled").length, 1);
      assert.equal(requestRace.filter(x => x.status === "rejected").length, 1);
      const requestCount = await pool.query(
        "SELECT count(*)::int AS count FROM social_friendships WHERE app_id=$1 AND ((requester_id=$2 AND addressee_id=$3) OR (requester_id=$3 AND addressee_id=$2)) AND status='pending'",
        [appA,pairA,pairB],
      );
      assert.equal(requestCount.rows[0].count, 1);
      const request = await persistence.sendFriendRequest({appId:appA,requesterId:alice,addresseeId:bob,now});
      assert.equal(request.status,"pending");
      await assert.rejects(persistence.respondToFriendRequest({appId:appA,requestId:request.requestId,actorId:alice,accept:true,now}));
      const accepted = await persistence.respondToFriendRequest({appId:appA,requestId:request.requestId,actorId:bob,accept:true,now});
      assert.equal(accepted.status,"accepted");
      assert.deepEqual(await persistence.listFriends({appId:appA,userId:alice,limit:10,offset:0}),[bob]);
      assert.equal(await persistence.removeFriendship({appId:appA,userId:alice,friendId:bob,now}),true);
      await persistence.blockUser({appId:appA,blockerId:alice,blockedId:bob,now});
      await assert.rejects(persistence.sendFriendRequest({appId:appA,requesterId:bob,addresseeId:alice,now}));
      assert.equal(await persistence.isBlocked({appId:appA,blockerId:alice,blockedId:bob}),true);
      assert.equal(await persistence.unblockUser({appId:appA,blockerId:alice,blockedId:bob}),true);
      const blockedRequester = `blocked-requester-${suffix}` as AppUserId;
      const blockedRecipient = `blocked-recipient-${suffix}` as AppUserId;
      await pool.query("INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$2),($1,$3)",[appA,blockedRequester,blockedRecipient]);
      const pendingBeforeBlock = await persistence.sendFriendRequest({appId:appA,requesterId:blockedRequester,addresseeId:blockedRecipient,now});
      await persistence.blockUser({appId:appA,blockerId:blockedRequester,blockedId:blockedRecipient,now});
      await assert.rejects(persistence.respondToFriendRequest({appId:appA,requestId:pendingBeforeBlock.requestId,actorId:blockedRecipient,accept:true,now}));
      assert.deepEqual(await persistence.listFriends({appId:appA,userId:blockedRequester,limit:10,offset:0}),[]);
      const appBRequest = await persistence.sendFriendRequest({appId:appB,requesterId:carol,addresseeId:dave,now});
      assert.equal(appBRequest.appId,appB);
      assert.deepEqual(await persistence.listFriends({appId:appB,userId:carol,limit:10,offset:0}),[]);
    });

    await t.test("presence privacy enforces friend visibility, blocks, and app isolation", async () => {
      const viewer = `presence-viewer-${suffix}` as AppUserId;
      const friend = `presence-friend-${suffix}` as AppUserId;
      const outsider = `presence-outsider-${suffix}` as AppUserId;
      await pool.query(
        "INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$2),($1,$3),($1,$4)",
        [appA,viewer,friend,outsider],
      );
      const request = await persistence.sendFriendRequest({appId:appA,requesterId:viewer,addresseeId:friend,now});
      await persistence.respondToFriendRequest({appId:appA,requestId:request.requestId,actorId:friend,accept:true,now});

      const presence = new PostgresPresencePersistence(pool);
      await presence.heartbeat({
        appId:appA,userId:friend,sessionId:`presence-session-${suffix}`,
        now,expiresAt:new Date(now.getTime()+60_000),
      });
      await presence.setPrivacy({
        appId:appA,userId:friend,privacy:{visibility:"friends",showLastSeen:true},now,
      });

      assert.equal((await presence.getPresence({appId:appA,viewerId:viewer,targetId:friend,now}))?.status,"online");
      assert.equal(await presence.getPresence({appId:appA,viewerId:outsider,targetId:friend,now}),null);
      assert.equal((await presence.getPresence({appId:appA,viewerId:friend,targetId:friend,now}))?.userId,friend);

      await persistence.blockUser({appId:appA,blockerId:friend,blockedId:viewer,now});
      assert.equal(await presence.getPresence({appId:appA,viewerId:viewer,targetId:friend,now}),null);

      await presence.setPrivacy({
        appId:appA,userId:friend,privacy:{visibility:"nobody",showLastSeen:true},now,
      });
      assert.equal(await presence.getPresence({appId:appA,viewerId:friend,targetId:friend,now})?.then(value=>value?.userId),friend);
      assert.equal(await presence.getPresence({appId:appA,viewerId:outsider,targetId:friend,now}),null);
    });

    await t.test("out-of-order presence heartbeats cannot shorten leases or regress last-seen", async () => {
      const user = `presence-monotonic-${suffix}` as AppUserId;
      await pool.query("INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$2)", [appA, user]);
      const presence = new PostgresPresencePersistence(pool);
      const sessionId = `presence-monotonic-session-${suffix}`;
      const older = new Date(now.getTime() + 10_000);
      const newer = new Date(now.getTime() + 20_000);
      const olderExpiry = new Date(now.getTime() + 70_000);
      const newerExpiry = new Date(now.getTime() + 80_000);

      await presence.heartbeat({ appId: appA, userId: user, sessionId, now: newer, expiresAt: newerExpiry });
      await presence.heartbeat({ appId: appA, userId: user, sessionId, now: older, expiresAt: olderExpiry });

      const result = await pool.query(
        `SELECT p.last_seen_at, l.expires_at, l.updated_at
         FROM social_user_presence p
         JOIN social_presence_leases l ON l.app_id=p.app_id AND l.user_id=p.user_id
         WHERE p.app_id=$1 AND p.user_id=$2 AND l.session_id=$3`,
        [appA, user, sessionId],
      );
      assert.equal(new Date(result.rows[0].last_seen_at).getTime(), newer.getTime());
      assert.equal(new Date(result.rows[0].expires_at).getTime(), newerExpiry.getTime());
      assert.equal(new Date(result.rows[0].updated_at).getTime(), newer.getTime());
    });

    await t.test("private messaging enforces friendship, idempotency, pagination, and per-user history clearing", async () => {
      const alice = `message-a-${suffix}` as AppUserId;
      const bob = `message-b-${suffix}` as AppUserId;
      const outsider = `message-outsider-${suffix}` as AppUserId;
      await pool.query(
        "INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$2),($1,$3),($1,$4)",
        [appA,alice,bob,outsider],
      );
      await assert.rejects(persistence.openConversation({
        appId:appA,participantOneId:alice,participantTwoId:outsider,
        conversationId:`conversation-denied-${suffix}`,now,
      }));
      const request = await persistence.sendFriendRequest({appId:appA,requesterId:alice,addresseeId:bob,now});
      await persistence.respondToFriendRequest({appId:appA,requestId:request.requestId,actorId:bob,accept:true,now});
      const conversation = await persistence.openConversation({
        appId:appA,participantOneId:alice,participantTwoId:bob,
        conversationId:`conversation-${suffix}`,now,
      });
      const first = await persistence.sendMessage({
        appId:appA,senderId:alice,recipientId:bob,messageId:`message-1-${suffix}`,
        clientMessageId:`client-1-${suffix}`,body:"hello",now,
      });
      const replay = await persistence.sendMessage({
        appId:appA,senderId:alice,recipientId:bob,messageId:`message-retry-${suffix}`,
        clientMessageId:`client-1-${suffix}`,body:"hello",now,
      });
      assert.equal(replay.messageId,first.messageId);
      const raceSender = `message-race-sender-${suffix}` as AppUserId;
      const raceRecipient = `message-race-recipient-${suffix}` as AppUserId;
      await pool.query("INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$2),($1,$3)", [appA,raceSender,raceRecipient]);
      const raceFriendship = await persistence.sendFriendRequest({appId:appA,requesterId:raceSender,addresseeId:raceRecipient,now});
      await persistence.respondToFriendRequest({appId:appA,requestId:raceFriendship.requestId,actorId:raceRecipient,accept:true,now});
      const concurrentKey = `client-concurrent-${suffix}`;
      const concurrent = await Promise.all([
        persistence.sendMessage({appId:appA,senderId:raceSender,recipientId:raceRecipient,messageId:`concurrent-a-${suffix}`,clientMessageId:concurrentKey,body:"same body",now}),
        persistence.sendMessage({appId:appA,senderId:raceSender,recipientId:raceRecipient,messageId:`concurrent-b-${suffix}`,clientMessageId:concurrentKey,body:"same body",now}),
      ]);
      assert.equal(concurrent[0].messageId, concurrent[1].messageId);
      const concurrentCount = await pool.query(
        "SELECT count(*)::int AS count FROM social_messages WHERE app_id=$1 AND sender_id=$2 AND client_message_id=$3",
        [appA,raceSender,concurrentKey],
      );
      assert.equal(concurrentCount.rows[0].count, 1);
      await assert.rejects(persistence.sendMessage({
        appId:appA,senderId:alice,recipientId:bob,messageId:`message-conflict-${suffix}`,
        clientMessageId:`client-1-${suffix}`,body:"different body",now,
      }));
      const inbox = await persistence.listConversations({appId:appA,userId:alice,limit:10,offset:0});
      assert.equal(inbox.length,1);
      assert.equal(inbox[0]?.lastMessage?.messageId,first.messageId);
      const second = await persistence.sendMessage({
        appId:appA,senderId:bob,recipientId:alice,messageId:`message-2-${suffix}`,
        clientMessageId:`client-2-${suffix}`,body:"reply",now:new Date(now.getTime()+1),
      });
      const page = await persistence.listMessages({
        appId:appA,conversationId:conversation.conversationId,actorId:alice,beforeSequence:null,limit:1,
      });
      assert.equal(page.messages.length,1);
      assert.ok(page.nextCursor);
      const older = await persistence.listMessages({
        appId:appA,conversationId:conversation.conversationId,actorId:alice,
        beforeSequence:page.nextCursor,limit:10,
      });
      assert.equal(older.messages.length,1);
      await persistence.clearHistory({appId:appA,conversationId:conversation.conversationId,actorId:alice});
      assert.deepEqual((await persistence.listMessages({
        appId:appA,conversationId:conversation.conversationId,actorId:alice,beforeSequence:null,limit:10,
      })).messages,[]);
      assert.equal((await persistence.listMessages({
        appId:appA,conversationId:conversation.conversationId,actorId:bob,beforeSequence:null,limit:10,
      })).messages.length,2);
      const afterClear = await persistence.sendMessage({
        appId:appA,senderId:bob,recipientId:alice,messageId:`message-3-${suffix}`,
        clientMessageId:`client-3-${suffix}`,body:"new message",now:new Date(now.getTime()+2),
      });
      assert.equal((await persistence.listMessages({
        appId:appA,conversationId:conversation.conversationId,actorId:alice,beforeSequence:null,limit:10,
      })).messages[0]?.messageId,afterClear.messageId);
      await persistence.removeFriendship({appId:appA,userId:alice,friendId:bob,now});
      await assert.rejects(persistence.sendMessage({
        appId:appA,senderId:alice,recipientId:bob,messageId:`message-replay-after-unfriend-${suffix}`,
        clientMessageId:`client-1-${suffix}`,body:"hello",now,
      }), /not permitted|friends|permission/i);
      await assert.rejects(persistence.sendMessage({
        appId:appA,senderId:alice,recipientId:bob,messageId:`message-after-unfriend-${suffix}`,
        clientMessageId:`client-after-unfriend-${suffix}`,body:"blocked by friendship state",now,
      }));
      await assert.rejects(persistence.listMessages({
        appId:appB,conversationId:conversation.conversationId,actorId:alice,beforeSequence:null,limit:10,
      }));
    });

    await t.test("notifications, outbox idempotency, preferences, and read receipts are app-scoped", async () => {
      const alice = `notify-a-${suffix}` as AppUserId;
      const bob = `notify-b-${suffix}` as AppUserId;
      const admin = `notify-admin-${suffix}` as AppUserId;
      await pool.query("INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$2),($1,$3),($1,$4)", [appA,alice,bob,admin]);
      // Two independent persistence instances must never claim the same row concurrently.
      const concurrentEventId = `concurrent-outbox-${suffix}`;
      await pool.query(
        `INSERT INTO social_notification_outbox
         (event_id,app_id,event_key,recipient_id,event_type,payload,created_at,available_at)
         VALUES($1,$2,$3,$4,'test.concurrent','{}'::jsonb,'0001-01-01T00:00:00.000Z','0001-01-01T00:00:00.000Z')`,
        [concurrentEventId,appA,concurrentEventId,bob],
      );
      const secondPersistence = new PostgresPersistence(pool);
      const concurrentClaimNow = new Date(now.getTime()+500);
      const concurrentClaims = await Promise.all([
        persistence.claimNotificationOutbox({now:concurrentClaimNow,lockUntil:new Date(concurrentClaimNow.getTime()+60000),limit:1000}),
        secondPersistence.claimNotificationOutbox({now:concurrentClaimNow,lockUntil:new Date(concurrentClaimNow.getTime()+60000),limit:1000}),
      ]);
      const matchingClaims = concurrentClaims.flat().filter(item=>item.eventId===concurrentEventId);
      assert.equal(matchingClaims.length,1);
      assert.ok(matchingClaims[0]?.leaseToken);
      assert.equal(await persistence.completeNotificationOutbox({
        eventId:concurrentEventId,leaseToken:matchingClaims[0]!.leaseToken,now:concurrentClaimNow,
      }),true);
      const request = await persistence.sendFriendRequest({appId:appA,requesterId:alice,addresseeId:bob,now});
      await persistence.respondToFriendRequest({appId:appA,requestId:request.requestId,actorId:bob,accept:true,now});
      const first = await persistence.sendMessage({
        appId:appA,senderId:alice,recipientId:bob,messageId:`notify-message-1-${suffix}`,
        clientMessageId:`notify-client-1-${suffix}`,body:"notification test",now,
      });
      const inbox = await persistence.listNotifications({appId:appA,userId:bob,before:null,limit:10});
      assert.equal(inbox.notifications.length,1);
      assert.equal(inbox.notifications[0]?.payload.messageId,first.messageId);
      assert.equal(await persistence.unreadNotificationCount({appId:appA,userId:bob}),1);

      // Admin inspection must not mutate the recipient's notification or read receipt.
      assert.equal(await persistence.markNotificationRead({
        appId:appA,userId:admin,notificationId:inbox.notifications[0]!.notificationId,now,
      }),false);
      assert.equal(await persistence.unreadNotificationCount({appId:appA,userId:bob}),1);
      const conversationId = first.conversationId;
      await assert.rejects(persistence.listMessages({
        appId:appA,conversationId,actorId:admin,beforeSequence:null,limit:10,
      }));
      await assert.rejects(persistence.markConversationRead({appId:appA,conversationId,userId:admin}));
      const untouchedReadState = await persistence.getConversationReadState({appId:appA,conversationId,userId:alice});
      assert.equal(untouchedReadState.find(item => item.appUserId===bob)?.lastReadSequence,"0");

      // Only the actual recipient may mark their notification and conversation as read.
      assert.equal(await persistence.markNotificationRead({
        appId:appA,userId:bob,notificationId:inbox.notifications[0]!.notificationId,now,
      }),true);
      assert.equal(await persistence.unreadNotificationCount({appId:appA,userId:bob}),0);
      const readSequence = await persistence.markConversationRead({appId:appA,conversationId,userId:bob});
      assert.equal(readSequence,first.messageSequence);
      const readState = await persistence.getConversationReadState({appId:appA,conversationId,userId:alice});
      assert.equal(readState.find(item => item.appUserId===bob)?.lastReadSequence,first.messageSequence);

      await persistence.setNotificationPreference({
        appId:appA,userId:bob,notificationType:"message.received",enabled:false,now,
      });
      await persistence.sendMessage({
        appId:appA,senderId:alice,recipientId:bob,messageId:`notify-message-2-${suffix}`,
        clientMessageId:`notify-client-2-${suffix}`,body:"muted notification",now:new Date(now.getTime()+1),
      });
      assert.equal((await persistence.listNotifications({appId:appA,userId:bob,before:null,limit:10})).notifications.length,1);
      const claimNow = new Date(now.getTime()+1000);
      // The queue is global and ordered by created_at. Place this fixture
      // ahead of historical pending rows, while respecting the production
      // claim API's documented 1..1000 batch limit.
      await pool.query(
        "UPDATE social_notification_outbox SET created_at='0001-01-01T00:00:00.000Z', available_at='0001-01-01T00:00:00.000Z' WHERE app_id=$1 AND event_key=$2",
        [appA, `message:${first.messageId}:recipient:${bob}`],
      );
      const claimed = await persistence.claimNotificationOutbox({
        now:claimNow,lockUntil:new Date(now.getTime()+60000),
        limit:1000,
      });
      assert.equal(claimed.filter(event => event.eventKey.includes(first.messageId)).length,1);
      const ownEvent = claimed.find(event => event.eventKey.includes(first.messageId));
      assert.ok(ownEvent);
      assert.ok(ownEvent.leaseToken);
      const firstLeaseExpiry = new Date(claimNow.getTime()+60000);
      const reclaimedAt = new Date(firstLeaseExpiry.getTime()+1);
      const reclaimed = await persistence.claimNotificationOutbox({
        now:reclaimedAt,lockUntil:new Date(reclaimedAt.getTime()+60000),limit:1000,
      });
      const reclaimedEvent = reclaimed.find(event => event.eventId===ownEvent.eventId);
      assert.ok(reclaimedEvent);
      assert.notEqual(reclaimedEvent.leaseToken,ownEvent.leaseToken);
      // An expired worker cannot acknowledge or reschedule an event reclaimed by another worker.
      assert.equal(await persistence.completeNotificationOutbox({
        eventId:ownEvent.eventId,leaseToken:ownEvent.leaseToken,now:reclaimedAt,
      }),false);
      assert.equal(await persistence.failNotificationOutbox({
        eventId:ownEvent.eventId,leaseToken:ownEvent.leaseToken,now:reclaimedAt,
        availableAt:new Date(reclaimedAt.getTime()+1000),error:"stale worker",
        deadLetter:false,
      }),false);
      assert.equal(await persistence.completeNotificationOutbox({
        eventId:reclaimedEvent.eventId,leaseToken:reclaimedEvent.leaseToken,now:reclaimedAt,
      }),true);

      const deadEventId = `dead-letter-${suffix}`;
      await pool.query(
        `INSERT INTO social_notification_outbox
         (event_id,app_id,event_key,recipient_id,event_type,payload,created_at,available_at)
         VALUES($1,$2,$3,$4,'test.dead-letter','{}'::jsonb,$5,$5)`,
        [deadEventId,appA,deadEventId,bob,reclaimedAt],
      );
      const eligibleDeadClaimRows = await pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM social_notification_outbox
         WHERE dispatched_at IS NULL AND dead_lettered_at IS NULL AND available_at <= $1
           AND (locked_until IS NULL OR locked_until <= $1)`,
        [reclaimedAt],
      );
      const deadClaim = await persistence.claimNotificationOutbox({
        now:reclaimedAt,lockUntil:new Date(reclaimedAt.getTime()+60000),
        limit:Math.max(1,Number(eligibleDeadClaimRows.rows[0]?.count ?? 0)),
      });
      const deadEvent = deadClaim.find(event => event.eventId===deadEventId);
      assert.ok(deadEvent);
      assert.equal(await persistence.failNotificationOutbox({
        eventId:deadEventId,leaseToken:deadEvent.leaseToken,now:reclaimedAt,
        availableAt:new Date(reclaimedAt.getTime()+1000),error:"TEST_FAILURE",deadLetter:true,
      }),true);
      const deadRow = await pool.query<{ dead_lettered_at: Date | null }>(
        "SELECT dead_lettered_at FROM social_notification_outbox WHERE event_id=$1",[deadEventId],
      );
      assert.ok(deadRow.rows[0]?.dead_lettered_at);
      const afterDeadLetter = await persistence.claimNotificationOutbox({
        now:new Date(reclaimedAt.getTime()+120000),lockUntil:new Date(reclaimedAt.getTime()+180000),limit:100,
      });
      assert.equal(afterDeadLetter.some(event => event.eventId===deadEventId),false);

      const deadPage = await persistence.listNotificationDeadLetters({appId:appA,before:null,limit:10});
      assert.equal(deadPage.events.some(event => event.eventId===deadEventId),true);
      assert.equal((await persistence.listNotificationDeadLetters({appId:appB,before:null,limit:10})).events.some(event => event.eventId===deadEventId),false);
      assert.equal(await persistence.requeueNotificationDeadLetter({appId:appB,eventId:deadEventId,now:reclaimedAt}),false);
      assert.equal(await persistence.requeueNotificationDeadLetter({appId:appA,eventId:deadEventId,now:reclaimedAt}),true);
      assert.equal(await persistence.requeueNotificationDeadLetter({appId:appA,eventId:deadEventId,now:reclaimedAt}),false);
      const requeued = await persistence.claimNotificationOutbox({
        now:reclaimedAt,lockUntil:new Date(reclaimedAt.getTime()+60000),limit:100,
      });
      assert.equal(requeued.some(event => event.eventId===deadEventId && event.attempts===1),true);
      const requeueAudit = await pool.query<{ action: string }>(
        "SELECT action FROM social_audit_events WHERE app_id=$1 AND resource_id=$2",
        [appA,deadEventId],
      );
      assert.ok(requeueAudit.rows.some(row => row.action==="notification.outbox_dead_letter_requeued"));

      assert.equal(await persistence.unreadNotificationCount({appId:appB,userId:bob}),0);
    });

    await t.test("moderation reports atomically capture evidence and notify authorized reviewers", async () => {
      const reporter = `moderation-reporter-${suffix}` as AppUserId;
      const recipient = `moderation-recipient-${suffix}` as AppUserId;
      const moderator = `moderation-reviewer-${suffix}` as AppUserId;
      const outsider = `moderation-outsider-${suffix}` as AppUserId;
      await pool.query(
        "INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$2),($1,$3),($1,$4),($1,$5)",
        [appA, reporter, recipient, moderator, outsider],
      );
      const roleId = `moderator-${suffix}`;
      await persistence.defineRoleAtomically({
        appId: appA, roleId, name: `Moderation reviewer ${suffix}`,
        permissions: ["reports.review"], createdAt: now,
      });
      await persistence.assignRoleAtomically({
        appId: appA, appUserId: moderator, roleId,
        assignedAt: now, assignedBy: "integration-test",
      });
      const request = await persistence.sendFriendRequest({
        appId: appA, requesterId: reporter, addresseeId: recipient, now,
      });
      await persistence.respondToFriendRequest({
        appId: appA, requestId: request.requestId, actorId: recipient, accept: true, now,
      });
      const message = await persistence.sendMessage({
        appId: appA, senderId: recipient, recipientId: reporter,
        messageId: `moderation-message-${suffix}`,
        clientMessageId: `moderation-client-message-${suffix}`,
        body: "reported message evidence", now,
      });
      await assert.rejects(persistence.createReport({
        appId: appA, reporterId: outsider, targetUserId: null,
        messageId: message.messageId, reason: "harassment",
        description: "Out-of-conversation report must be rejected", now,
      }), /not found or is not accessible/);
      const report = await persistence.createReport({
        appId: appA, reporterId: reporter, targetUserId: null,
        messageId: message.messageId, reason: "harassment",
        description: "Integration test report", now,
      });
      assert.equal(report.status, "open");
      const evidence = await persistence.getEvidence({ appId: appA, reportId: report.reportId });
      assert.ok(evidence);
      assert.equal(evidence.message.messageId, message.messageId);
      assert.equal(evidence.message.body, "reported message evidence");
      assert.ok(Array.isArray(evidence.context));

      const notifications = await persistence.listNotifications({
        appId: appA, userId: moderator, before: null, limit: 10,
      });
      const moderationNotification = notifications.notifications.find(
        item => item.type === "moderation.report.created" && item.payload.reportId === report.reportId,
      );
      assert.ok(moderationNotification);
      assert.equal(moderationNotification.payload.messageId, message.messageId);

      const outbox = await pool.query(
        `SELECT event_type,payload,recipient_id FROM social_notification_outbox
         WHERE app_id=$1 AND event_key=$2`,
        [appA, `moderation.report:${report.reportId}:recipient:${moderator}`],
      );
      assert.equal(outbox.rows.length, 1);
      assert.equal(outbox.rows[0].event_type, "moderation.report.created");
      assert.equal(outbox.rows[0].recipient_id, moderator);
      assert.equal(outbox.rows[0].payload.reportId, report.reportId);

      const audit = await pool.query(
        `SELECT action,resource_id FROM social_audit_events
         WHERE app_id=$1 AND resource_id=$2 AND action='moderation.report_created'`,
        [appA, report.reportId],
      );
      assert.equal(audit.rows.length, 1);
    });


    await t.test("moderation actions are app-scoped, audited, reversible, and enforce messaging restrictions", async () => {
      const target = `moderation-action-target-${suffix}` as AppUserId;
      const friend = `moderation-action-friend-${suffix}` as AppUserId;
      const reviewer = `moderation-action-reviewer-${suffix}` as AppUserId;
      await pool.query("INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$2),($1,$3),($1,$4)",[appA,target,friend,reviewer]);
      const roleId=`moderation-action-role-${suffix}`;
      await persistence.defineRoleAtomically({appId:appA,roleId,name:"Action executor",permissions:["moderation.actions.execute"],createdAt:now});
      await persistence.assignRoleAtomically({appId:appA,appUserId:reviewer,roleId,assignedAt:now,assignedBy:"integration-test"});
      const request=await persistence.sendFriendRequest({appId:appA,requesterId:target,addresseeId:friend,now});
      await persistence.respondToFriendRequest({appId:appA,requestId:request.requestId,actorId:friend,accept:true,now});
      const restriction=await persistence.executeAction({appId:appA,actorId:reviewer,targetUserId:target,messageId:null,
        type:"restrict_messaging",reasonCode:"spam_repeat",note:"temporary restriction",
        expiresAt:new Date(now.getTime()+60_000),now});
      await assert.rejects(persistence.sendMessage({appId:appA,senderId:target,recipientId:friend,messageId:`restricted-msg-${suffix}`,
        clientMessageId:`restricted-client-${suffix}`,body:"blocked",now}));
      assert.equal((await persistence.listActions({appId:appA,targetUserId:target,limit:10,offset:0}))[0]?.actionId,restriction.actionId);
      const actionInbox=await persistence.listNotifications({appId:appA,userId:target,before:null,limit:10});
      assert.ok(actionInbox.notifications.some(item=>item.type==="moderation.action.created" && item.payload.actionId===restriction.actionId));
      assert.equal(await persistence.revokeAction({appId:appA,actorId:reviewer,actionId:restriction.actionId,reasonCode:"appeal_accepted",now}),true);
      assert.equal(await persistence.revokeAction({appId:appA,actorId:reviewer,actionId:restriction.actionId,reasonCode:"appeal_accepted",now}),false);
      const message=await persistence.sendMessage({appId:appA,senderId:target,recipientId:friend,messageId:`after-revoke-${suffix}`,
        clientMessageId:`after-revoke-client-${suffix}`,body:"allowed after reversal",now:new Date(now.getTime()+1)});
      const removal=await persistence.executeAction({appId:appA,actorId:reviewer,targetUserId:null,messageId:message.messageId,
        type:"remove_message",reasonCode:"policy_violation",note:"removed from user view",expiresAt:null,now:new Date(now.getTime()+2)});
      const page=await persistence.listMessages({appId:appA,conversationId:message.conversationId,actorId:target,beforeSequence:null,limit:10});
      assert.equal(page.messages.find(item=>item.messageId===message.messageId)?.body,"[پیام حذف شده]");
      const conversationList=await persistence.listConversations({appId:appA,userId:target,limit:10,offset:0});
      assert.equal(conversationList.find(item=>item.conversationId===message.conversationId)?.lastMessage?.body,"[پیام حذف شده]");
      assert.equal((await pool.query("SELECT moderation_removed_at FROM social_messages WHERE app_id=$1 AND message_id=$2",[appA,message.messageId])).rows[0].moderation_removed_at instanceof Date,true);
      assert.equal((await pool.query("SELECT action FROM social_audit_events WHERE app_id=$1 AND resource_id=$2",[appA,removal.actionId])).rows[0].action,"moderation.action_executed");
      const removedHistory=await persistence.listActions({appId:appA,targetUserId:target,limit:10,offset:0});
      assert.ok(removedHistory.some(item=>item.actionId===removal.actionId));
      assert.deepEqual(await persistence.listActions({appId:appB,targetUserId:target,limit:10,offset:0}),[]);
      const suspension=await persistence.executeAction({appId:appA,actorId:reviewer,targetUserId:target,messageId:null,
        type:"suspend_account",reasonCode:"cooldown",note:"short suspension",expiresAt:new Date(now.getTime()+30_000),now});
      await assert.rejects(persistence.openConversation({appId:appA,participantOneId:target,participantTwoId:friend,
        conversationId:`suspended-conversation-${suffix}`,now}));
      assert.equal(await persistence.expireRestrictions({now:new Date(now.getTime()+30_000),limit:10}),1);
      const afterExpiry=await persistence.openConversation({appId:appA,participantOneId:target,participantTwoId:friend,
        conversationId:`resumed-conversation-${suffix}`,now:new Date(now.getTime()+30_001)});
      assert.ok(afterExpiry.conversationId);
      assert.ok(suspension.actionId);
    });

    await t.test("authorization changes and hash-chain audit records commit atomically", async () => {
      const appUserId = `it-authz-user-${suffix}` as AppUserId;
      await pool.query("INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$2)", [appB, appUserId]);
      const roleId = `moderator-${suffix}`;
      const before = await pool.query("SELECT count(*)::int AS count FROM social_audit_events WHERE app_id=$1", [appB]);
      await persistence.defineRoleAtomically({
        appId: appB, roleId, name: `Moderator ${suffix}`, permissions: ["reports.review"], createdAt: now,
      });
      await persistence.assignRoleAtomically({
        appId: appB, appUserId, roleId, assignedAt: new Date(now.getTime()+1), assignedBy: "integration-admin",
      });
      assert.equal(await persistence.hasPermission({appId:appB,appUserId,permission:"reports.review"}), true);
      assert.equal(await persistence.revokeRoleAtomically({appId:appB,appUserId,roleId}), true);
      assert.equal(await persistence.hasPermission({appId:appB,appUserId,permission:"reports.review"}), false);
      const audit = await pool.query(
        "SELECT sequence,action,previous_hash,event_hash FROM social_audit_events WHERE app_id=$1 AND action LIKE 'authorization.%' ORDER BY sequence",
        [appB],
      );
      assert.deepEqual(audit.rows.map((row) => row.action), [
        "authorization.role_defined", "authorization.role_assigned", "authorization.role_revoked",
      ]);
      for (let i=1;i<audit.rows.length;i++) assert.equal(audit.rows[i].previous_hash,audit.rows[i-1].event_hash);
      assert.equal(audit.rows.length,3);
      assert.ok(Number((await pool.query("SELECT count(*)::int AS count FROM social_audit_events WHERE app_id=$1",[appB])).rows[0].count) > before.rows[0].count);
    });

    await t.test("direct audit persistence validates events before appending", async () => {
      const event: AuditEvent = {
        id:`invalid-direct-audit-${suffix}`, appId:appA,
        actor:{type:"system",id:"direct-persistence-test"}, action:"direct.persistence.test",
        resourceType:"test", outcome:"success", correlationId:`direct-corr-${suffix}`,
        occurredAt:now, metadata:{accessToken:"must-not-be-persisted"},
      };
      await assert.rejects(persistence.appendAtomically(event), /Sensitive metadata key is forbidden/);
      const stored=await pool.query("SELECT id FROM social_audit_events WHERE app_id=$1 AND id=$2",[appA,event.id]);
      assert.equal(stored.rowCount,0);
    });

    await t.test("audit chain verifier validates the full chain and persisted head", async () => {
      const event: AuditEvent = {
        id:`verify-audit-${suffix}`, appId:appA,
        actor:{type:"system",id:"verification-test"}, action:"verification.test",
        resourceType:"test", outcome:"success", correlationId:`verify-corr-${suffix}`,
        occurredAt:now, metadata:{nested:{enabled:true},items:[1,"two"]},
      };
      await persistence.appendAtomically(event);
      const verified=await persistence.verifyChain(appA);
      assert.equal(verified.valid,true);
      assert.equal(verified.failure,null);
      assert.equal(verified.actualHeadSequence,verified.expectedHeadSequence);
      assert.ok(verified.checkedEvents>=1);
      const empty=await persistence.verifyChain(`empty-${suffix}`);
      assert.equal(empty.valid,true);
      assert.equal(empty.checkedEvents,0);
    });

    await t.test("concurrent audit appends produce a contiguous hash chain", async () => {
      const makeEvent = (index: number): AuditEvent => ({
        id: `audit-${suffix}-${index}`, appId: appA,
        actor: { type: "system", id: "integration-test" },
        action: "integration.test", resourceType: "test", outcome: "success",
        correlationId: `corr-${suffix}-${index}`, occurredAt: new Date(now.getTime() + index),
        metadata: { index },
      });
      const before = await pool.query(
        "SELECT sequence,last_hash FROM social_audit_chain_heads WHERE app_id=$1", [appA],
      );
      const previousSequence = Number(before.rows[0]?.sequence ?? 0);
      const previousHash = before.rows[0]?.last_hash ?? "0".repeat(64);
      await Promise.all(Array.from({ length: 12 }, (_, i) => persistence.appendAtomically(makeEvent(i))));
      const result = await pool.query(
        "SELECT sequence,previous_hash,event_hash FROM social_audit_events WHERE app_id=$1 AND sequence > $2 ORDER BY sequence",
        [appA, previousSequence],
      );
      assert.equal(result.rows.length, 12);
      assert.deepEqual(
        result.rows.map((row) => Number(row.sequence)),
        Array.from({length:12},(_,i)=>previousSequence+i+1),
      );
      assert.equal(result.rows[0].previous_hash, previousHash);
      for (let i = 1; i < result.rows.length; i++) {
        assert.equal(result.rows[i].previous_hash, result.rows[i - 1].event_hash);
      }
      await assert.rejects(pool.query(
        "UPDATE social_audit_events SET action='tampered' WHERE app_id=$1", [appA],
      ));
      const chainHead = await pool.query(
        "SELECT sequence,last_hash FROM social_audit_chain_heads WHERE app_id=$1", [appA],
      );
      assert.equal(Number(chainHead.rows[0].sequence), previousSequence + 12);
      assert.equal(chainHead.rows[0].last_hash, result.rows[11].event_hash);
    });

    await t.test("notification outbox operational stats are app-scoped and classify lifecycle states", async () => {
      const statsAppA = `stats-app-a-${suffix}` as AppId;
      const statsAppB = `stats-app-b-${suffix}` as AppId;
      await register(statsAppA, `stats-app-a-${suffix}`);
      await register(statsAppB, `stats-app-b-${suffix}`);
      const statsRecipient = `stats-user-${suffix}` as AppUserId;
      await pool.query(
        "INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$2)",
        [statsAppA, statsRecipient],
      );
      const states = ["ready","scheduled","leased","dispatched","dead"] as const;
      for (const state of states) {
        const availableAt = state === "scheduled" ? new Date(now.getTime()+60_000) : new Date(now.getTime()-1_000);
        const lockedUntil = state === "leased" ? new Date(now.getTime()+60_000) : null;
        const dispatchedAt = state === "dispatched" ? now : null;
        const deadLetteredAt = state === "dead" ? now : null;
        await pool.query(`INSERT INTO social_notification_outbox
          (event_id,app_id,event_key,recipient_id,event_type,payload,created_at,available_at,locked_until,dispatched_at,dead_lettered_at)
          VALUES($1,$2,$3,$4,'stats.test','{}'::jsonb,$5,$6,$7,$8,$9)`,
          [`stats-${state}-${suffix}`,statsAppA,`stats-${state}-${suffix}`,statsRecipient,now,availableAt,lockedUntil,dispatchedAt,deadLetteredAt]);
      }
      assert.deepEqual(await persistence.getNotificationOutboxStats({appId:statsAppA,now}),
        {pending:3,ready:1,scheduled:1,leased:1,dispatched:1,deadLettered:1,oldestPendingAt:now});
      assert.deepEqual(await persistence.getNotificationOutboxStats({appId:statsAppB,now}),
        {pending:0,ready:0,scheduled:0,leased:0,dispatched:0,deadLettered:0,oldestPendingAt:null});
      await assert.rejects(persistence.getNotificationOutboxStats({appId:statsAppA,now:new Date(Number.NaN)}));
    });
    await t.test("security artifact cleanup is bounded and removes only expired rows", async () => {
      const cleanupApp = `cleanup-${suffix}` as AppId;
      await register(cleanupApp, `cleanup-${suffix}`);
      // Replay storage is global (not app-scoped), so make this fixture the oldest
      // expired row to keep the bounded-delete assertion deterministic across suites.
      const createdAt = new Date(0);
      const expired = new Date(1);
      const future = new Date(now.getTime() + 60_000);
      const nonceDigest = (value: string) => createHash("sha256").update(value).digest("hex");
      await pool.query(
        `INSERT INTO social_credential_nonces(app_id,digest,expires_at,created_at)
         VALUES($1,$2,$3,$4),($1,$5,$6,$4)`,
        [cleanupApp,nonceDigest(`expired-${suffix}`),expired,createdAt,nonceDigest(`future-${suffix}`),future],
      );
      await pool.query(
        `INSERT INTO social_telegram_initdata_replays(digest,expires_at,created_at)
         VALUES($1,$2,$3),($4,$5,$3)`,
        [nonceDigest(`replay-expired-${suffix}`),expired,createdAt,nonceDigest(`replay-future-${suffix}`),future],
      );
      assert.deepEqual(await persistence.pruneExpiredSecurityArtifacts({now,limit:1}),
        {credentialNoncesDeleted:1,telegramReplaysDeleted:1});
      const remaining = await pool.query(
        `SELECT (SELECT count(*)::int FROM social_credential_nonces WHERE app_id=$1)::int AS nonces,
                (SELECT count(*)::int FROM social_telegram_initdata_replays WHERE digest IN ($2,$3))::int AS replays`,
        [cleanupApp,nonceDigest(`replay-expired-${suffix}`),nonceDigest(`replay-future-${suffix}`)],
      );
      assert.deepEqual(remaining.rows[0],{nonces:1,replays:1});
      await assert.rejects(persistence.pruneExpiredSecurityArtifacts({now,limit:0}));
    });
    await t.test("identity-link lock ordering is stable for delimiter-colliding account keys", async () => {
      const prefix = `it-lock-${suffix}`;
      const firstApp = `${prefix}:a` as AppId;
      const secondApp = prefix as AppId;
      await register(firstApp, `it-lock-a-${suffix}`);
      await register(secondApp, `it-lock-b-${suffix}`);
      // Distinct tuples previously produced the same concatenated sort key.
      const firstUser = "c" as AppUserId;
      const secondUser = "a:c" as AppUserId;
      await pool.query(
        "INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$2),($3,$4)",
        [firstApp, firstUser, secondApp, secondUser],
      );
      const attempt = (id: string, reverse: boolean) => {
        const globalUserId = id as GlobalUserId;
        const first = { appId: firstApp, appUserId: firstUser };
        const second = { appId: secondApp, appUserId: secondUser };
        const accounts = reverse ? [second, first] as const : [first, second] as const;
        return persistence.linkAccountsAtomically({
          globalIdentity: { id: globalUserId, createdAt: now },
          first: accounts[0],
          second: accounts[1],
          auditEvent: {
            type: "identity.accounts_linked", globalUserId, accounts, occurredAt: now,
          },
        });
      };
      const outcomes = await Promise.allSettled([
        attempt(`it-lock-global-1-${suffix}`, false),
        attempt(`it-lock-global-2-${suffix}`, true),
      ]);
      assert.equal(outcomes.filter((item) => item.status === "fulfilled").length, 1);
      const rejected = outcomes.find((item) => item.status === "rejected");
      assert.ok(rejected && rejected.status === "rejected");
      assert.match(String(rejected.reason), /ACCOUNT_LINK_CONFLICT/);
      const linked = await pool.query(
        "SELECT count(*)::int AS count FROM social_app_accounts WHERE (app_id=$1 AND app_user_id=$2) OR (app_id=$3 AND app_user_id=$4)",
        [firstApp, firstUser, secondApp, secondUser],
      );
      assert.equal(linked.rows[0].count, 2);
    });

    await t.test("identity linking is atomic under concurrent attempts", async () => {
      const user1 = `it-account-1-${suffix}` as AppUserId;
      const user2 = `it-account-2-${suffix}` as AppUserId;
      await pool.query(
        "INSERT INTO social_app_accounts(app_id,app_user_id) VALUES($1,$2),($3,$4)",
        [appA, user1, appB, user2],
      );
      const attempt = (id: string) => {
        const globalUserId = id as GlobalUserId;
        const accounts = [
          { appId: appA, appUserId: user1 }, { appId: appB, appUserId: user2 },
        ] as const;
        return persistence.linkAccountsAtomically({
          globalIdentity: { id: globalUserId, createdAt: now },
          first: accounts[0], second: accounts[1],
          auditEvent: {
            type: "identity.accounts_linked", globalUserId, accounts, occurredAt: now,
          },
        });
      };
      const outcomes = await Promise.allSettled([
        attempt(`it-global-1-${suffix}`), attempt(`it-global-2-${suffix}`),
      ]);
      assert.equal(outcomes.filter((item) => item.status === "fulfilled").length, 1);
      assert.equal(outcomes.filter((item) => item.status === "rejected").length, 1);
      const linked = await pool.query(
        "SELECT count(*)::int AS count FROM social_app_accounts WHERE app_user_id IN ($1,$2) AND global_user_id IS NOT NULL",
        [user1, user2],
      );
      assert.equal(linked.rows[0].count, 2);
      const audit = await pool.query(
        "SELECT count(*)::int AS count FROM social_identity_link_audit WHERE global_user_id LIKE $1",
        [`it-global-%-${suffix}`],
      );
      assert.equal(audit.rows[0].count, 1);
    });
  } finally {
    await pool.end();
  }
});
