import { createHash, randomUUID } from "node:crypto";
import type { ActorContext, DatabaseAdapter, SocialModule } from "@social-core/core-foundation";

export type AuditOutcome = "success" | "denied" | "failure";
export interface AuditInput {
  readonly action: string;
  readonly resourceType: string;
  readonly resourceId?: string | null;
  readonly outcome: AuditOutcome;
  readonly reasonCode?: string | null;
  readonly correlationId: string;
  readonly metadata?: Readonly<Record<string, string | number | boolean | null>>;
}
export interface AuditEvent extends AuditInput {
  readonly appId: string; readonly sequence: string; readonly eventId: string;
  readonly actorId: string; readonly occurredAt: Date;
  readonly previousHash: string; readonly eventHash: string;
}
export interface AuditVerification {
  readonly valid: boolean; readonly checkedEvents: number;
  readonly firstInvalidSequence: string | null;
  readonly expectedHeadSequence: string; readonly actualHeadSequence: string;
}
export interface AuditServices {
  record(actor: ActorContext, input: AuditInput): Promise<AuditEvent>;
  verify(actor: ActorContext): Promise<AuditVerification>;
  list(actor: ActorContext, options?: { readonly afterSequence?: string; readonly limit?: number }): Promise<readonly AuditEvent[]>;
}
export class AuditError extends Error {
  constructor(readonly code: "INVALID_INPUT" | "FORBIDDEN", message: string) { super(message); this.name="AuditError"; }
}
type Row = Record<string, unknown>;
const ZERO = "0".repeat(64);
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const canonical = (event: { readonly appId: string; readonly eventId: string; readonly actorId: string; readonly action: string; readonly resourceType: string; readonly resourceId?: string | null | undefined; readonly outcome: AuditOutcome; readonly reasonCode?: string | null | undefined; readonly correlationId: string; readonly metadata?: Readonly<Record<string, string | number | boolean | null>> | undefined; readonly occurredAt: Date }) => JSON.stringify({
  appId:event.appId,eventId:event.eventId,actorId:event.actorId,action:event.action,
  resourceType:event.resourceType,resourceId:event.resourceId ?? null,outcome:event.outcome,
  reasonCode:event.reasonCode ?? null,correlationId:event.correlationId,
  metadata:Object.fromEntries(Object.entries(event.metadata ?? {}).sort(([a],[b])=>a.localeCompare(b))),occurredAt:event.occurredAt.toISOString()
});
const map = (r: Row): AuditEvent => Object.freeze({
  appId:String(r.app_id),sequence:String(r.sequence),eventId:String(r.event_id),
  actorId:String(r.actor_id),action:String(r.action),resourceType:String(r.resource_type),
  resourceId:r.resource_id == null ? null : String(r.resource_id),
  outcome:r.outcome as AuditOutcome,reasonCode:r.reason_code == null ? null : String(r.reason_code),
  correlationId:String(r.correlation_id),metadata:Object.freeze((r.metadata ?? {}) as Record<string,string|number|boolean|null>),
  occurredAt:r.occurred_at instanceof Date ? new Date(r.occurred_at) : new Date(String(r.occurred_at)),previousHash:String(r.previous_hash).trim(),eventHash:String(r.event_hash).trim()
});
function validate(input: AuditInput) {
  if (!input || !/^[a-z][a-z0-9_.-]{1,127}$/.test(input.action) ||
    !/^[a-z][a-z0-9_.-]{1,127}$/.test(input.resourceType) ||
    !["success","denied","failure"].includes(input.outcome) ||
    typeof input.correlationId!=="string" || !input.correlationId.trim() || input.correlationId.length>128 ||
    (input.resourceId != null && (typeof input.resourceId!=="string" || input.resourceId.length>256)) ||
    (input.reasonCode != null && (typeof input.reasonCode!=="string" || !/^[a-z][a-z0-9_.-]{1,127}$/.test(input.reasonCode)))) {
    throw new AuditError("INVALID_INPUT","Invalid audit event fields.");
  }
  const metadata=input.metadata ?? {};
  if (!metadata || typeof metadata!=="object" || Array.isArray(metadata) || Object.keys(metadata).length>32) throw new AuditError("INVALID_INPUT","Invalid audit metadata.");
  for(const [key,value] of Object.entries(metadata)) {
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(key) || /(token|secret|password|cookie|authorization|credential|body|content)/i.test(key) ||
      !(value===null || typeof value==="string" && value.length<=256 || typeof value==="boolean" || typeof value==="number" && Number.isFinite(value))) {
      throw new AuditError("INVALID_INPUT","Audit metadata contains an unsafe key or value.");
    }
  }
  return Object.freeze({...input,metadata:Object.freeze(Object.fromEntries(Object.entries(metadata).sort(([a],[b])=>a.localeCompare(b))))});
}
export function createAuditModule(options:{readonly database:DatabaseAdapter;readonly authorize:(actor:ActorContext)=>Promise<boolean>}):SocialModule<AuditServices>{
  if(typeof options.authorize!=="function") throw new TypeError("Audit requires explicit authorization.");
  return {
    name:"audit",dependencies:[],
    register(context){
      const appId=context.app.id;
      const assert=async(actor:ActorContext)=>{context.assertActor(actor);if(actor.appId!==appId)throw new AuditError("INVALID_INPUT","Cross-app actor.");if(!await options.authorize(actor))throw new AuditError("FORBIDDEN","Audit permission required.");};
      return {
        async record(actor,input){
          await assert(actor); const clean=validate(input);
          return options.database.transaction(appId,async tx=>{
            await tx.query({text:"INSERT INTO public.social_audit_chain_heads(app_id,sequence,last_hash) VALUES($1,0,$2) ON CONFLICT(app_id) DO NOTHING",values:[tx.appId,ZERO]});
            const head=(await tx.query<Row>({text:"SELECT sequence,last_hash FROM public.social_audit_chain_heads WHERE app_id=$1 FOR UPDATE",values:[tx.appId]})).rows[0]!;
            const sequence=BigInt(String(head.sequence))+1n, previousHash=String(head.last_hash).trim();
            const base={...clean,appId:tx.appId,eventId:randomUUID(),actorId:actor.userId,occurredAt:new Date()};
            const eventHash=sha(previousHash+"\n"+canonical(base));
            const event={...base,sequence:sequence.toString(),previousHash,eventHash};
            await tx.query({text:"INSERT INTO public.social_audit_events(app_id,sequence,event_id,actor_type,actor_id,action,resource_type,resource_id,outcome,reason_code,correlation_id,metadata,occurred_at,previous_hash,event_hash) VALUES($1,$2,$3,'user',$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14)",values:[tx.appId,event.sequence,event.eventId,event.actorId,event.action,event.resourceType,event.resourceId ?? null,event.outcome,event.reasonCode ?? null,event.correlationId,JSON.stringify(event.metadata ?? {}),event.occurredAt,previousHash,eventHash]});
            await tx.query({text:"UPDATE public.social_audit_chain_heads SET sequence=$2,last_hash=$3,updated_at=now() WHERE app_id=$1",values:[tx.appId,event.sequence,eventHash]});
            return Object.freeze(event);
          });
        },
        async verify(actor){
          await assert(actor);
          return options.database.transaction(appId,async tx=>{
            const rows=(await tx.query<Row>({text:"SELECT * FROM public.social_audit_events WHERE app_id=$1 ORDER BY sequence",values:[tx.appId]})).rows;
            let previous=ZERO,expected=1n,first:string|null=null;
            for(const row of rows){
              const e=map(row); const base={appId:e.appId,eventId:e.eventId,actorId:e.actorId,action:e.action,resourceType:e.resourceType,resourceId:e.resourceId,outcome:e.outcome,reasonCode:e.reasonCode,correlationId:e.correlationId,metadata:e.metadata,occurredAt:e.occurredAt};
              const hash=sha(previous+"\n"+canonical(base));
              if(BigInt(e.sequence)!==expected || e.previousHash!==previous || e.eventHash!==hash){first=e.sequence;break;}
              previous=e.eventHash;expected++;
            }
            const head=(await tx.query<Row>({text:"SELECT sequence,last_hash FROM public.social_audit_chain_heads WHERE app_id=$1",values:[tx.appId]})).rows[0];
            const actual=String(head?.sequence ?? 0), expectedHead=(expected-1n).toString();
            const valid=first===null && actual===expectedHead && (head ? String(head.last_hash).trim()===previous : rows.length===0);
            return Object.freeze({valid,checkedEvents:first===null?rows.length:Number(BigInt(first)-1n),firstInvalidSequence:first,expectedHeadSequence:expectedHead,actualHeadSequence:actual});
          },{readOnly:true});
        },
        async list(actor,input={}){
          await assert(actor);const limit=input.limit??50;
          if(!Number.isInteger(limit)||limit<1||limit>100||input.afterSequence!==undefined&&!/^[0-9]+$/.test(input.afterSequence))throw new AuditError("INVALID_INPUT","Invalid audit pagination.");
          return options.database.transaction(appId,async tx=>{
            const r=await tx.query<Row>({text:"SELECT * FROM public.social_audit_events WHERE app_id=$1 AND sequence>$2 ORDER BY sequence LIMIT $3",values:[tx.appId,input.afterSequence??"0",limit]});
            return Object.freeze(r.rows.map(map));
          },{readOnly:true});
        }
      };
    }
  };
}
