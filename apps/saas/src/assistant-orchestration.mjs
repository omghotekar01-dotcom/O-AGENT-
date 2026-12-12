import {createHash,randomUUID} from "node:crypto";
import {createRun,httpError,isUUID,runDetail} from "./operations.mjs";
import {audit} from "./store.mjs";

const KINDS=new Set(["codex_cli_turn","claude_agent_turn","copilot_sdk_turn","local_ai_turn"]);
export function validateAssistantPlan(body){
  if(!body||typeof body.requestId!=="string"||!/^[A-Za-z0-9_-]{16,128}$/.test(body.requestId)||
     !Array.isArray(body.steps)||body.steps.length<2||body.steps.length>3)
    throw httpError(400,"A reviewed plan must contain two or three steps and a request ID");
  if(body.execution!==undefined && !["parallel","sequential"].includes(body.execution))
    throw httpError(400,"Choose parallel or sequential execution");
  const seen=new Set();
  const steps=body.steps.map(step=>{
    if(!step||!isUUID(step.deviceId)||!KINDS.has(step.kind)||
        typeof step.cwd!=="string"||!step.cwd.trim()||step.cwd.length>600||
        typeof step.prompt!=="string"||!step.prompt.trim()||step.prompt.length>4000||
        step.mode!=="read_only"||
        (step.sessionId!=null&&(typeof step.sessionId!=="string"||!/^[A-Za-z0-9_-]{8,120}$/.test(step.sessionId)))||
        (step.kind==="local_ai_turn"&&step.sessionId!=null)||
        (step.kind==="codex_cli_turn"&&step.sessionId==null))
      throw httpError(400,"Each plan step must identify a supported read-only agent and project");
    const key=JSON.stringify([step.deviceId,step.kind,step.sessionId??null,step.cwd]);
    if(seen.has(key))throw httpError(400,"Select distinct agent destinations");
    seen.add(key);
    return {deviceId:step.deviceId,kind:step.kind,cwd:step.cwd,
      prompt:step.prompt.trim(),mode:"read_only",sessionId:step.sessionId??null};
  });
  return {requestId:body.requestId,steps,execution:body.execution??"parallel"};
}
// Called only inside withIdentity's single transaction. Any invalid or stale
// step rolls back the whole plan. Independent human approvals remain mandatory.
export async function createAssistantPlan(client,tenantId,identity,body,{create=createRun}={}){
  const {requestId,steps,execution}=validateAssistantPlan(body);
  const key=createHash("sha256").update(JSON.stringify([identity.issuer,identity.subject,requestId])).digest("hex");
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["oagent.tenant.runquota:"+tenantId]);
  const hash=createHash("sha256").update(JSON.stringify(execution==="parallel"?steps:{steps,execution})).digest("hex");
  const prior=await client.query("SELECT id,plan_hash,run_ids FROM assistant_plans WHERE request_key=$1",[key]);
  if(prior.rows[0]){
    const row=prior.rows[0];
    if(row.plan_hash!==hash)throw httpError(409,"Plan request ID reused with changed steps");
    const runs=[];
    for(const id of row.run_ids){
      const run=await runDetail(client,id);
      runs.push({runId:id,status:run.status,reused:true});
    }
    return {planId:row.id,runs,execution,requiresIndependentApprovals:true,reused:true};
  }
  const runs=[];
  for(let index=0;index<steps.length;index++){
    const result=await create(client,tenantId,identity.subject,steps[index],"plan_"+key+"_"+index,{ownerInitiated:false});
    if(execution==="sequential" && index>0){
      const linked=await client.query(
        "UPDATE runs SET predecessor_id=$1 WHERE id=$2 AND tenant_id=$3 AND status='waiting_for_approval' AND predecessor_id IS NULL",
        [runs[index-1].runId,result.runId,tenantId]);
      if(linked.rowCount!==1)throw httpError(409,"Unable to link plan steps safely");
    }
    runs.push(result);
  }
  const id=randomUUID();
  await client.query("INSERT INTO assistant_plans(id,tenant_id,issuer,subject,request_key,plan_hash,run_ids) VALUES($1,$2,$3,$4,$5,$6,$7)",
    [id,tenantId,identity.issuer,identity.subject,key,hash,runs.map(r=>r.runId)]);
  await audit(client,tenantId,identity.subject,"assistant_plan.created",id,{count:runs.length});
  return {planId:id,runs,execution,requiresIndependentApprovals:true,reused:false};
}
export function assistantPlanState(runs){
  if(!runs.length)return "unknown";
  if(runs.every(r=>r.status==="completed"))return "completed";
  if(runs.some(r=>r.status==="needs_recovery"))return "needs_recovery";
  if(runs.some(r=>r.status==="waiting_for_approval"||r.status==="waiting_for_tool"))return "approval_required";
  if(runs.some(r=>r.status==="running"||r.status==="queued"))return "active";
  if(runs.every(r=>["completed","failed","cancelled","denied"].includes(r.status)))
    return runs.some(r=>r.status==="failed")?"failed":runs.some(r=>r.status==="denied")?"denied":runs.some(r=>r.status==="cancelled")?"cancelled":"completed";
  return "unknown";
}
export async function listAssistantPlans(client){
  const {rows}=await client.query("SELECT id,run_ids,created_at FROM assistant_plans ORDER BY created_at DESC,id LIMIT 30");
  if(!rows.length)return [];
  const ids=[...new Set(rows.flatMap(r=>r.run_ids))];
  const data=await client.query("SELECT id,kind,status,cwd,device_id,updated_at,predecessor_id FROM runs WHERE id=ANY($1::uuid[])",[ids]);
  const map=new Map(data.rows.map(r=>[r.id,r]));
  return rows.map(p=>{
    const runs=p.run_ids.map(id=>map.get(id)??{id,status:"unavailable"});
    return {id:p.id,created_at:p.created_at,runs,execution:runs.some(r=>r.predecessor_id)?"sequential":"parallel",status:assistantPlanState(runs)};
  });
}
export async function assistantMonitor(client){
  const {rows}=await client.query("SELECT failure_alerts,health_alerts,health_checked_at,offline_workers,interrupted_runs,updated_at FROM assistant_monitor LIMIT 1");
  const row=rows[0];
  return {failureAlerts:row?.failure_alerts===true,healthAlerts:row?.health_alerts===true,
    healthCheckedAt:row?.health_checked_at??null,offlineWorkers:row?.offline_workers??0,
    interruptedRuns:row?.interrupted_runs??0,updatedAt:row?.updated_at??null};
}
export async function setAssistantMonitor(client,tenantId,identity,body){
  if(typeof body?.failureAlerts!=="boolean"||(body.healthAlerts!==undefined&&typeof body.healthAlerts!=="boolean"))
    throw httpError(400,"Choose valid assistant monitoring preferences");
  await client.query("INSERT INTO assistant_monitor(tenant_id,failure_alerts,health_alerts) VALUES($1,$2,COALESCE($3::boolean,false)) ON CONFLICT(tenant_id) DO UPDATE SET failure_alerts=EXCLUDED.failure_alerts,health_alerts=COALESCE($3::boolean,assistant_monitor.health_alerts),health_digest=CASE WHEN $3::boolean IS NOT NULL AND $3::boolean IS DISTINCT FROM assistant_monitor.health_alerts THEN NULL ELSE assistant_monitor.health_digest END,updated_at=now()",[tenantId,body.failureAlerts,body.healthAlerts??null]);
  await audit(client,tenantId,identity.subject,"assistant_monitor.changed",tenantId,{failureAlerts:body.failureAlerts,...(body.healthAlerts!==undefined?{healthAlerts:body.healthAlerts}:{})});
  return assistantMonitor(client);
}
