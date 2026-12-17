import {httpError,isUUID} from "./operations.mjs";
import {visibleMessages} from "./original-chats.mjs";
import {withinRoot} from "./codex-sessions.mjs";
const kinds=new Set(["claude_agent_turn","copilot_sdk_turn"]);
const id=/^[A-Za-z0-9_-]{8,120}$/;
export function validateSdkSnapshot(body,root,caps){
  if(!body||!Array.isArray(body.kinds)||!body.kinds.length||body.kinds.length>2||
    new Set(body.kinds).size!==body.kinds.length||
    body.kinds.some(k=>!kinds.has(k)||!caps.includes(k))||
    !Array.isArray(body.sessions)||body.sessions.length>40)
    throw httpError(400,"Invalid SDK snapshot");
  const seen=new Set();
  const sessions=body.sessions.map(s=>{
    if(!s||!body.kinds.includes(s.kind)||typeof s.sessionId!=="string"||
      !id.test(s.sessionId)||!withinRoot(root,s.cwd)||
      typeof s.title!=="string"||!s.title.trim()||s.title.length>160||
      /[\x00-\x1f\x7f]/.test(s.title))
      throw httpError(400,"Invalid SDK session metadata");
    const key=s.kind+"|"+s.sessionId;
    if(seen.has(key))throw httpError(400,"Duplicate SDK session");
    seen.add(key);
    const modified=s.modifiedAt==null?null:new Date(s.modifiedAt);
    if(modified&&(!Number.isFinite(modified.getTime())||modified.getTime()>Date.now()+86400000))
      throw httpError(400,"Invalid SDK session time");
    // Keep only explicitly selected visible text fields.
    return {messages:visibleMessages(s.messages??[],80,8000),kind:s.kind,sessionId:s.sessionId,cwd:s.cwd,title:s.title,modifiedAt:modified?.toISOString()??null};
  });
  return {kinds:body.kinds,sessions};
}
export async function storeSdkSnapshot(client,tenantId,deviceId,body){
  if(!isUUID(deviceId))throw httpError(400,"Invalid device ID");
  const {rows}=await client.query("SELECT workspace_root,capabilities,revoked_at FROM devices WHERE id=$1 FOR UPDATE",[deviceId]);
  const d=rows[0];
  if(!d||d.revoked_at||!d.workspace_root||!Array.isArray(d.capabilities))throw httpError(403,"Worker unavailable");
  const {kinds,sessions}=validateSdkSnapshot(body,d.workspace_root,d.capabilities);
  for(const kind of kinds){
    await client.query("DELETE FROM sdk_session_snapshots WHERE device_id=$1 AND kind=$2",[deviceId,kind]);
  }
  for(const s of sessions){
    await client.query("INSERT INTO sdk_session_snapshots(tenant_id,device_id,kind,session_id,cwd,title,modified_at,visible_messages) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)",
      [tenantId,deviceId,s.kind,s.sessionId,s.cwd,s.title,s.modifiedAt,JSON.stringify(s.messages)]);
  }
  return {synced:sessions.length};
}
export async function listSdkSnapshots(client){
  const {rows}=await client.query(
    "SELECT s.device_id AS \"deviceId\",d.name AS \"deviceName\",s.kind,s.session_id AS \"sessionId\",s.cwd,s.title,COALESCE(s.modified_at,s.synced_at) AS \"updatedAt\",s.synced_at AS \"syncedAt\" FROM sdk_session_snapshots s JOIN devices d ON d.id=s.device_id WHERE d.revoked_at IS NULL AND s.synced_at>now()-interval '5 minutes' ORDER BY s.synced_at DESC LIMIT 80");
  return rows;
}
