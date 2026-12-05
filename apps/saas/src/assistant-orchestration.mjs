import {createHash} from "node:crypto";
import {createRun,httpError,isUUID} from "./operations.mjs";
import {audit} from "./store.mjs";

const KINDS=new Set(["codex_cli_turn","claude_agent_turn","copilot_sdk_turn","local_ai_turn"]);
export function validateAssistantPlan(body){
  if(!body||typeof body.requestId!=="string"||!/^[A-Za-z0-9_-]{16,128}$/.test(body.requestId)||
     !Array.isArray(body.steps)||body.steps.length<2||body.steps.length>3)
    throw httpError(400,"A reviewed plan must contain two or three steps and a request ID");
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
  return {requestId:body.requestId,steps};
}
// Called only inside withIdentity's single transaction. Any invalid or stale
// step rolls back the whole plan. Independent human approvals remain mandatory.
export async function createAssistantPlan(client,tenantId,identity,body,{create=createRun}={}){
  const {requestId,steps}=validateAssistantPlan(body);
  const key=createHash("sha256").update(JSON.stringify([identity.issuer,identity.subject,requestId])).digest("hex");
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["oagent.tenant.runquota:"+tenantId]);
  const runs=[];
  for(let index=0;index<steps.length;index++){
    const result=await create(client,tenantId,identity.subject,steps[index],"plan_"+key+"_"+index,{ownerInitiated:false});
    runs.push(result);
  }
  return {runs,requiresIndependentApprovals:true};
}
export async function assistantMonitor(client){
  const {rows}=await client.query("SELECT failure_alerts,updated_at FROM assistant_monitor LIMIT 1");
  return {failureAlerts:rows[0]?.failure_alerts===true,updatedAt:rows[0]?.updated_at??null};
}
export async function setAssistantMonitor(client,tenantId,identity,body){
  if(typeof body?.failureAlerts!=="boolean")throw httpError(400,"Choose whether failed-run alerts are enabled");
  await client.query("INSERT INTO assistant_monitor(tenant_id,failure_alerts) VALUES($1,$2) ON CONFLICT(tenant_id) DO UPDATE SET failure_alerts=EXCLUDED.failure_alerts,updated_at=now()",[tenantId,body.failureAlerts]);
  await audit(client,tenantId,identity.subject,"assistant_monitor.changed",tenantId,{failureAlerts:body.failureAlerts});
  return assistantMonitor(client);
}
