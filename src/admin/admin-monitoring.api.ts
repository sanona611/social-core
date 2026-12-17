import type { AppId } from "../identity/identity.types.js";
import type { AuditService } from "../audit/audit.service.js";
import type { SocialCoreAdminMonitoring } from "./admin-monitoring.service.js";
export interface AdminMonitoringPrincipal { readonly id:string; readonly appIds:readonly AppId[] }
export interface AdminMonitoringRequest { readonly method:string; readonly path:string; readonly query?:Readonly<Record<string,string|undefined>>; readonly correlationId:string; readonly hostRequest:unknown }
export interface AdminMonitoringResponse { readonly status:number; readonly body:Readonly<Record<string,unknown>> }
export type AdminMonitoringAuthenticator=(r:AdminMonitoringRequest)=>Promise<AdminMonitoringPrincipal|null>;
export class AdminMonitoringApi {
  constructor(private readonly monitoring:SocialCoreAdminMonitoring,private readonly audit:AuditService,private readonly authenticate:AdminMonitoringAuthenticator){}
  async handle(r:AdminMonitoringRequest):Promise<AdminMonitoringResponse>{
    if(r.method.toUpperCase()!=="GET")return{status:405,body:{error:"METHOD_NOT_ALLOWED"}};
    if(!r.correlationId?.trim()||r.correlationId.length>128)return{status:400,body:{error:"INVALID_CORRELATION_ID"}};
    const m=/^\/admin\/apps\/([A-Za-z0-9_-]{1,128})\/(messages|conversations|users)(?:\/([A-Za-z0-9_-]{1,128}))?$/.exec(r.path);
    if(!m)return{status:404,body:{error:"NOT_FOUND"}};
    const ep=m[2]!,userId=m[3];if(userId&&ep!=="users")return{status:404,body:{error:"NOT_FOUND"}};
    let p:AdminMonitoringPrincipal|null;try{p=await this.authenticate(r)}catch{return{status:503,body:{error:"ADMIN_AUTH_UNAVAILABLE"}}}
    if(!p||!p.id?.trim()||!Array.isArray(p.appIds))return{status:401,body:{error:"UNAUTHENTICATED"}};
    const appId=m[1] as AppId;
    if(!p.appIds.includes(appId)){await this.audit.record({appId,actor:{type:"admin",id:p.id},action:"admin.monitoring.read",resourceType:ep,outcome:"denied",reasonCode:"APP_SCOPE_DENIED",correlationId:r.correlationId,metadata:{endpoint:ep}});return{status:403,body:{error:"FORBIDDEN"}}}
    const q=r.query??{},limit=q.limit===undefined?50:Number(q.limit),offset=q.offset===undefined?0:Number(q.offset),searchFields=["name","telegramId","telegramUsername","messageText"];
    if(!Number.isInteger(limit)||limit<1||limit>100||!Number.isInteger(offset)||offset<0||(q.search?.length??0)>200||(q.searchField!==undefined&&!searchFields.includes(q.searchField))||(q.userId!==undefined&&(!q.userId.trim()||q.userId.length>128)))return{status:400,body:{error:"INVALID_QUERY"}};
    try{
      let data:unknown;
      if(userId){data=await this.monitoring.getUserDetails({appId,userId});if(!data)return{status:404,body:{error:"USER_NOT_FOUND"}}}
      else if(ep==="users"){if(q.searchField==="messageText")return{status:400,body:{error:"INVALID_SEARCH_FIELD"}};data=await this.monitoring.listUsers({appId,limit,offset,...(q.search?{search:q.search}:{}),...(q.searchField?{searchField:q.searchField}:{})});}
      else if(ep==="messages"){
        const from=q.from?new Date(q.from):undefined,to=q.to?new Date(q.to):undefined;
        if((from&&!Number.isFinite(from.getTime()))||(to&&!Number.isFinite(to.getTime()))||(from&&to&&from>to))return{status:400,body:{error:"INVALID_DATE_RANGE"}};
        data=await this.monitoring.listMessages({appId,limit,offset,...(q.search?{search:q.search}:{}),...(q.searchField?{searchField:q.searchField}:{}),...(q.userId?{userId:q.userId}:{}),...(from?{from}:{}),...(to?{to}:{})});
      }else data=await this.monitoring.listConversations({appId,limit,offset,...(q.search?{search:q.search}:{}),...(q.searchField?{searchField:q.searchField}:{}),...(q.userId?{userId:q.userId}:{})});
      await this.audit.record({appId,actor:{type:"admin",id:p.id},action:"admin.monitoring.read",resourceType:userId?"user-details":ep,...(userId?{resourceId:userId}:{}),outcome:"success",correlationId:r.correlationId,metadata:{endpoint:ep,limit,offset,searched:Boolean(q.search),filteredByUser:Boolean(q.userId)}});
      return{status:200,body:{data}};
    }catch{
      try{await this.audit.record({appId,actor:{type:"admin",id:p.id},action:"admin.monitoring.read",resourceType:userId?"user-details":ep,...(userId?{resourceId:userId}:{}),outcome:"failure",reasonCode:"MONITORING_READ_FAILED",correlationId:r.correlationId,metadata:{endpoint:ep}})}catch{}
      return{status:500,body:{error:"ADMIN_MONITORING_FAILED"}};
    }
  }
}
