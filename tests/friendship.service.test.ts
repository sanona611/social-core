import test from "node:test";
import assert from "node:assert/strict";
import { FriendshipService, InvalidFriendshipInputError } from "../src/friendship/index.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";
import type { FriendshipPort, FriendshipRecord } from "../src/friendship/index.js";
import { allowAllCapabilities } from "./helpers/app-capabilities.js";

const appId="app-a" as AppId, alice="alice" as AppUserId, bob="bob" as AppUserId;
function fixture() {
  const rows=new Map<string,FriendshipRecord>();
  const blocks=new Set<string>();
  const key=(a:AppId,x:AppUserId,y:AppUserId)=>[a,x,y].sort().join(":");
  const port:FriendshipPort={
    async sendFriendRequest(i) {
      const k=key(i.appId,i.requesterId,i.addresseeId), old=rows.get(k);
      if(blocks.has(i.appId+":"+i.requesterId+":"+i.addresseeId)||blocks.has(i.appId+":"+i.addresseeId+":"+i.requesterId)) throw Error("blocked");
      if(old?.status==="pending"||old?.status==="accepted") throw Error("conflict");
      const r={requestId:"req-1",appId:i.appId,requesterId:i.requesterId,addresseeId:i.addresseeId,status:"pending" as const,createdAt:i.now,updatedAt:i.now}; rows.set(k,r); return r;
    },
    async respondToFriendRequest(i) { const r=[...rows.values()].find(x=>x.requestId===i.requestId)!; const n={...r,status:i.accept?"accepted" as const:"rejected" as const,updatedAt:i.now}; rows.set(key(r.appId,r.requesterId,r.addresseeId),n); return n; },
    async cancelFriendRequest(){return true;}, async removeFriendship(){return true;},
    async blockUser(i){blocks.add(i.appId+":"+i.blockerId+":"+i.blockedId);},
    async unblockUser(i){return blocks.delete(i.appId+":"+i.blockerId+":"+i.blockedId);},
    async listFriends(){return [bob];}, async listFriendRequests(){return [...rows.values()];},
    async isBlocked(i){return blocks.has(i.appId+":"+i.blockerId+":"+i.blockedId);}
  };
  return new FriendshipService(port,{now:()=>new Date("2026-01-01T00:00:00Z"),capabilities:allowAllCapabilities});
}
test("friend request lifecycle can be accepted",async()=>{
 const s=fixture(); const request=await s.sendRequest({appId,requesterId:alice,addresseeId:bob});
 assert.equal(request.status,"pending");
 assert.equal((await s.acceptRequest({appId,requestId:request.requestId,actorId:bob})).status,"accepted");
});
test("blocking and unblocking are directional",async()=>{
 const s=fixture(); await s.block({appId,blockerId:alice,blockedId:bob});
 assert.equal(await s.isBlocked({appId,blockerId:alice,blockedId:bob}),true);
 assert.equal(await s.isBlocked({appId,blockerId:bob,blockedId:alice}),false);
 assert.equal(await s.unblock({appId,blockerId:alice,blockedId:bob}),true);
});
test("self requests and invalid pagination are rejected",async()=>{
 const s=fixture();
 await assert.rejects(s.sendRequest({appId,requesterId:alice,addresseeId:alice}),InvalidFriendshipInputError);
 await assert.rejects(s.listFriends({appId,userId:alice,limit:101}),InvalidFriendshipInputError);
 await assert.rejects(s.listFriends({appId,userId:alice,offset:Number.MAX_SAFE_INTEGER+1}),InvalidFriendshipInputError);
 await assert.rejects(s.listFriends({appId,userId:alice,offset:1e30}),InvalidFriendshipInputError);
});


test("friendship service rejects invalid maximum page sizes", async () => {
  for (const maxPageSize of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => new FriendshipService({} as FriendshipPort, { capabilities: allowAllCapabilities, maxPageSize }), TypeError);
  }
});


test("friendship writes reject invalid injected clock values", async () => {
  const invalidClocks = [
    () => null as unknown as Date,
    () => "2026-01-01" as unknown as Date,
    () => new Date(Number.NaN),
  ];
  for (const now of invalidClocks) {
    const service = new FriendshipService({} as FriendshipPort, { now, capabilities: allowAllCapabilities });
    await assert.rejects(service.sendRequest({ appId, requesterId: alice, addresseeId: bob }), InvalidFriendshipInputError);
    await assert.rejects(service.acceptRequest({ appId, requestId: "request-1", actorId: bob }), InvalidFriendshipInputError);
    await assert.rejects(service.rejectRequest({ appId, requestId: "request-1", actorId: bob }), InvalidFriendshipInputError);
    await assert.rejects(service.cancelRequest({ appId, requestId: "request-1", actorId: alice }), InvalidFriendshipInputError);
    await assert.rejects(service.removeFriend({ appId, userId: alice, friendId: bob }), InvalidFriendshipInputError);
    await assert.rejects(service.block({ appId, blockerId: alice, blockedId: bob }), InvalidFriendshipInputError);
  }
});

test("friendship persistence receives an independent clock snapshot", async () => {
  const source = new Date("2026-01-01T00:00:00.000Z");
  let observed: Date | undefined;
  const port = {
    async sendFriendRequest(input: { now: Date }) {
      observed = input.now;
      return {
        requestId: "request-1", appId, requesterId: alice, addresseeId: bob,
        status: "pending" as const, createdAt: input.now, updatedAt: input.now,
      };
    },
  } as unknown as FriendshipPort;
  const service = new FriendshipService(port, { now: () => source, capabilities: allowAllCapabilities });
  await service.sendRequest({ appId, requesterId: alice, addresseeId: bob });
  assert.ok(observed);
  assert.notStrictEqual(observed, source);
  assert.equal(observed.getTime(), source.getTime());
});
