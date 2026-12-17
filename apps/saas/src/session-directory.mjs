import {listDevices,listRuns} from "./operations.mjs";
import {listCodexSessions} from "./codex-sessions.mjs";
import {listProviderSessions} from "./provider-sessions.mjs";
const kinds={
  codex_cli_turn:"Codex CLI",claude_agent_turn:"Claude Agent SDK",
  copilot_sdk_turn:"GitHub Copilot SDK",local_ai_turn:"O-AGENT Local AI",
};
// A successful signed execution is historical evidence, not a fresh login probe.
export function providerExecutionEvidence(runs,deviceId,kind){
  const matching=runs.filter(r=>r.device_id===deviceId&&r.kind===kind);
  const success=matching.filter(r=>r.status==="completed"&&Number.isFinite(Date.parse(r.updated_at)))
    .sort((a,b)=>Date.parse(b.updated_at)-Date.parse(a.updated_at))[0];
  return {lastSuccessfulRunAt:success?.updated_at??null,
    lastReportedStatus:matching[0]?.status??null};
}
export async function sessionDirectory(client,{now=Date.now()}={}){
  const devices=(await listDevices(client)).filter(d=>!d.revoked_at);
  const byId=new Map(devices.map(d=>[d.id,d]));
  const recent=(d,kind)=>!!d&&Date.parse(d.last_seen_at)>now-120000&&
    Array.isArray(d.capabilities)&&d.capabilities.includes(kind);
  const codex=await listCodexSessions(client),sdk=await listProviderSessions(client);
  const runs=await listRuns(client);
  const sessions=[
    ...codex.map(s=>({deviceId:s.deviceId,sessionId:s.sessionId,kind:"codex_cli_turn",
      cwd:s.cwd,sourceKind:s.sourceKind,updatedAt:s.updatedAt,
      ready:recent(byId.get(s.deviceId),"codex_cli_turn")&&Date.parse(s.syncedAt)>now-300000})),
    ...sdk.map(s=>({deviceId:s.deviceId,sessionId:s.sessionId,kind:s.kind,cwd:s.cwd,
      updatedAt:s.updatedAt,sourceKind:s.sourceKind,ready:recent(byId.get(s.deviceId),s.kind)&&
        (s.sourceKind!=="sdk_discovered"||Date.parse(s.syncedAt)>now-300000)})),
  ].filter(s=>byId.has(s.deviceId));
  const providers=Object.entries(kinds).map(([kind,label])=>({
    kind,label,devices:devices.filter(d=>Array.isArray(d.capabilities)&&d.capabilities.includes(kind))
      .map(d=>({deviceId:d.id,name:d.name,online:recent(d,kind),
        ...providerExecutionEvidence(runs,d.id,kind)})),
    // A heartbeat plus capability is not proof of a live provider login.
    authenticationVerified:false,
  }));
  return {sessions,providers,externalConsumerChats:"owner_export_import_and_links"};
}
