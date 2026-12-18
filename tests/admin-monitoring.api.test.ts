import assert from "node:assert/strict";
import test from "node:test";
import { AdminMonitoringApi } from "../src/admin/admin-monitoring.api.js";
import type { AppId } from "../src/identity/identity.types.js";

const request=(path:string)=>({method:"GET",path,query:{},correlationId:"test-correlation",hostRequest:{}});
const principal=async()=>({id:"operator-1",appIds:["app-1" as AppId]});

test("admin users endpoint forwards validated pagination to the service", async () => {
  let received: Record<string, unknown> | undefined;
  const monitoring={async listUsers(input:Record<string,unknown>){received=input;return{items:[],limit:input.limit,offset:input.offset}}};
  const api=new AdminMonitoringApi(monitoring as never,{async record(){}} as never,principal);
  const response=await api.handle({...request("/admin/apps/app-1/users"),query:{limit:"25",offset:"50"}});
  assert.equal(response.status,200);assert.equal(received?.limit,25);assert.equal(received?.offset,50);
});

test("admin users endpoint rejects invalid pagination before auditing or querying", async () => {
  let queried=false,audited=false;
  const monitoring={async listUsers(){queried=true;return{items:[],limit:50,offset:0}}};
  const api=new AdminMonitoringApi(monitoring as never,{async record(){audited=true}} as never,principal);
  const response=await api.handle({...request("/admin/apps/app-1/users"),query:{limit:"1000",offset:"0"}});
  assert.equal(response.status,400);assert.equal(queried,false);assert.equal(audited,false);
});

test("admin users endpoint enforces authenticated app scope", async () => {
  let queried=false;
  const monitoring={async listUsers(){queried=true;return{items:[],limit:50,offset:0}}};
  const api=new AdminMonitoringApi(monitoring as never,{async record(){}} as never,async()=>({id:"operator-1",appIds:["another-app" as AppId]}));
  const response=await api.handle(request("/admin/apps/app-1/users"));
  assert.equal(response.status,403);assert.equal(queried,false);
});

test("private admin reads are audited before message, conversation, and user-history queries",async()=>{
  for(const [path,method] of [
    ["/admin/apps/app-1/messages","listMessages"],
    ["/admin/apps/app-1/conversations","listConversations"],
    ["/admin/apps/app-1/users/user-1","getUserDetails"],
  ] as const){
    const order:string[]=[];
    const monitoring={
      async listMessages(){order.push("query");return{items:[]}},
      async listConversations(){order.push("query");return{items:[]}},
      async getUserDetails(){order.push("query");return{messages:[]}},
    };
    const audit={async record(){order.push("audit")}};
    const api=new AdminMonitoringApi(monitoring as never,audit as never,principal);
    const response=await api.handle(request(path));
    assert.equal(response.status,200,path);
    assert.deepEqual(order,["audit","query"],path);
    assert.equal(audit!==undefined,true);
    assert.equal(method==="listMessages"||method==="listConversations"||method==="getUserDetails",true);
  }
});

test("admin private read fails closed when audit persistence is unavailable",async()=>{
  let queried=false;
  const monitoring={async listMessages(){queried=true;return{items:[]}}};
  const api=new AdminMonitoringApi(monitoring as never,{async record(){throw new Error("audit unavailable")}} as never,principal);
  const response=await api.handle(request("/admin/apps/app-1/messages"));
  assert.equal(response.status,503);assert.equal(queried,false);
});
