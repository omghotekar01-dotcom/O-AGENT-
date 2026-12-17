import {randomBytes,randomUUID} from "node:crypto";
import {audit} from "./store.mjs";
import {hexSha256,sha256,parseEd25519PublicKey} from "./device-crypto.mjs";

export const httpError=(status,message)=>Object.assign(Error(message),{status});
const ID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RUN_KINDS=new Set(["workspace_inventory","claude_agent_turn",
  "copilot_sdk_turn","codex_cli_turn","local_ai_turn"]);
const MODES=new Set(["read_only","workspace_write"]);
export const isUUID=s=>typeof s==="string"&&ID.test(s);
export function actionDigest({deviceId,kind,mode,prompt,cwd,sessionId=null}) {
  return hexSha256(JSON.stringify({deviceId,kind,mode,prompt,cwd,sessionId}));
}
function text(value,max,name) {
  if(typeof value!=="string"||!value.trim()||value.length>max||
     /[\x00-\x1f\x7f]/.test(value.replace(/\n/g,"")))
    throw httpError(400,"Invalid "+name);
  return value.trim();
}
export async function startEnrollment(pool,body,sourceHash) {
  const name=text(body?.name,80,"device name");
  const key=parseEd25519PublicKey(body?.publicKeyPem);
  const client=await pool.connect();
  try{
    await client.query("BEGIN");
    await client.query("DELETE FROM pending_devices WHERE expires_at<now()");
    const requests=await client.query(
      "SELECT count(*)::int AS count FROM pending_devices WHERE source_hash=$1 AND created_at>now()-interval '1 hour'",[sourceHash]);
    if(requests.rows[0].count>=8)
      throw httpError(429,"Too many pairing attempts. Try again later.");
    const token="oen_"+randomBytes(32).toString("base64url");
    const id=randomUUID();
    await client.query(
      "INSERT INTO pending_devices(id,name,public_key,token_hash,source_hash,expires_at) VALUES($1,$2,$3,$4,$5,now()+interval '10 minutes')",
      [id,name,key,sha256(token),sourceHash]);
    await client.query("COMMIT");
    return {pairingToken:token,expiresInSeconds:600};
  }catch(err){await client.query("ROLLBACK");throw err;}
  finally{client.release();}
}
const pairingTokenValid=token=>typeof token==="string"&&
  /^oen_[A-Za-z0-9_-]{43}$/.test(token);
const keyFingerprint=key=>hexSha256(key).slice(0,24);
export async function inspectEnrollment(client,token) {
  if(!pairingTokenValid(token))
    throw httpError(400,"Invalid enrollment link");
  const {rows}=await client.query(
    "SELECT name,public_key,approved_device_id,expires_at FROM pending_devices WHERE token_hash=$1 AND expires_at>now()",
    [sha256(token)]);
  if(!rows[0])throw httpError(404,"Enrollment request expired");
  return {name:rows[0].name,
    fingerprint:keyFingerprint(rows[0].public_key),
    approved:!!rows[0].approved_device_id,
    expiresAt:rows[0].expires_at};
}
export async function enrollmentStatus(pool,token) {
  if(!pairingTokenValid(token))throw httpError(400,"Invalid enrollment request");
  const {rows}=await pool.query(
    "SELECT approved_device_id FROM pending_devices WHERE token_hash=$1 AND expires_at>now()",
    [sha256(token)]);
  if(!rows[0])throw httpError(404,"Enrollment request expired or unavailable");
  return {approved:!!rows[0].approved_device_id,
    deviceId:rows[0].approved_device_id??null};
}
export async function approveEnrollment(client,tenantId,subject,token,expectedFingerprint) {
  if(!pairingTokenValid(token))
    throw httpError(400,"Invalid or expired enrollment request");
  const pending=await client.query(
    "SELECT id,name,public_key FROM pending_devices WHERE token_hash=$1 AND approved_device_id IS NULL AND expires_at>now() FOR UPDATE",
    [sha256(token)]);
  if(!pending.rows[0])throw httpError(404,"Pairing request expired or already used");
  const deviceId=randomUUID(), p=pending.rows[0];
  if(typeof expectedFingerprint!=="string"||
      expectedFingerprint!==keyFingerprint(p.public_key))
    throw httpError(409,"Device identity changed. Scan the QR again.");
  await client.query(
    "INSERT INTO devices(id,tenant_id,name) VALUES($1,$2,$3)",[deviceId,tenantId,p.name]);
  await client.query(
    "INSERT INTO device_auth_keys(device_id,tenant_id,public_key) VALUES($1,$2,$3)",
    [deviceId,tenantId,p.public_key]);
  // Keep the short-lived pairing record until expiry so the original
  // private-key-holding worker can learn its assigned device ID automatically.
  await client.query("UPDATE pending_devices SET approved_device_id=$1 WHERE id=$2",
    [deviceId,p.id]);
  await audit(client,tenantId,subject,"device.enrolled",deviceId);
  return {deviceId,name:p.name,fingerprint:expectedFingerprint};
}
export async function listDevices(client) {
  const result=await client.query(
    "SELECT id,name,capabilities,workspace_root,last_seen_at,created_at,revoked_at,codex_session_health,codex_last_checked_at FROM devices ORDER BY created_at DESC LIMIT 100");
  return result.rows;
}
export async function revokeDevice(client,tenantId,subject,id) {
  if(!isUUID(id))throw httpError(400,"Invalid device");
  const deleted=await client.query(
    "UPDATE devices SET revoked_at=now(),capabilities='[]'::jsonb WHERE id=$1 AND revoked_at IS NULL RETURNING id",[id]);
  if(!deleted.rowCount)throw httpError(404,"Device not found");
  await client.query("UPDATE device_auth_keys SET revoked_at=now() WHERE device_id=$1 AND tenant_id=$2",
    [id,tenantId]);
  // Revoke queued jobs and outstanding permissions. Never replay an in-flight
  // provider turn automatically after its signing key has been revoked.
  await client.query(
    "UPDATE runs SET status=CASE WHEN status IN ('waiting_for_approval','queued') THEN 'cancelled' ELSE 'needs_recovery' END,lease_token=NULL,lease_expires_at=NULL,updated_at=now(),error='Worker revoked by owner' WHERE device_id=$1 AND status IN ('waiting_for_approval','queued','running','waiting_for_tool')",
    [id]);
  await client.query(
    "UPDATE approvals SET status='denied',decided_at=now(),decided_by=$1 WHERE device_id=$2 AND status='pending'",
    [subject,id]);
  await client.query("DELETE FROM sdk_session_snapshots WHERE device_id=$1",[id]);
  await audit(client,tenantId,subject,"device.revoked",id);
  return {revoked:true};
}
export async function updateCapabilities(client,tenantId,deviceId,requested,workspaceRoot=null,resetHistory=false) {
  if(!Array.isArray(requested)||requested.length>8||
      requested.some(x=>!RUN_KINDS.has(x)))
    throw httpError(400,"Invalid supported capabilities");
  const capabilities=[...new Set(requested)];
  if(workspaceRoot!=null && (typeof workspaceRoot!=="string"||
      workspaceRoot.length<3||workspaceRoot.length>600||
      !/^(?:[A-Za-z]:[\\/]|\/)/.test(workspaceRoot)||
      /[\x00-\x1f\x7f]/.test(workspaceRoot)))
    throw httpError(400,"Invalid enrolled workspace root");
  const result=await client.query(
    "UPDATE devices SET capabilities=$1::jsonb,workspace_root=$2,last_seen_at=now() WHERE id=$3 AND revoked_at IS NULL RETURNING id",
    [JSON.stringify(capabilities),workspaceRoot,deviceId]);
  if(!result.rowCount)throw httpError(403,"Device revoked");
  if(resetHistory===true)await client.query("DELETE FROM sdk_session_snapshots WHERE device_id=$1",[deviceId]);
  await audit(client,tenantId,deviceId,"device.capabilities",deviceId,{capabilities});
  return {capabilities};
}
export async function updateCodexHealth(client,tenantId,deviceId,status) {
  if(!["available","no_saved_threads","missing_cli","rpc_unavailable",
    "scan_timeout","unavailable","disabled"].includes(status))
    throw httpError(400,"Invalid Codex health report");
  const changed=await client.query(
    "UPDATE devices SET codex_session_health=$1,codex_last_checked_at=now() "+
    "WHERE id=$2 AND revoked_at IS NULL RETURNING id",
    [status,deviceId]);
  if(!changed.rowCount)throw httpError(403,"Device revoked");
  return {status};
}
export async function heartbeat(client,deviceId) {
  const result=await client.query(
    "UPDATE devices SET last_seen_at=now() WHERE id=$1 AND revoked_at IS NULL RETURNING id",[deviceId]);
  if(!result.rowCount)throw httpError(403,"Device revoked");
  return {ok:true};
}
export async function createRun(client,tenantId,subject,body,requestKey,
    {ownerInitiated=false}={}) {
  if(!isUUID(body?.deviceId)||!RUN_KINDS.has(body?.kind)||
      !MODES.has(body?.mode)||typeof requestKey!=="string"||
      !/^[A-Za-z0-9_-]{16,128}$/.test(requestKey))
    throw httpError(400,"Invalid run request");
  const kind=body.kind, mode=body.mode;
  const prompt=kind==="workspace_inventory"?"Inspect enrolled workspace files":
    text(body.prompt,4000,"prompt");
  const cwd=kind==="workspace_inventory"?"":text(body.cwd,600,"workspace path");
  if(cwd && !/^(?:[A-Za-z]:[\\/]|\/)/.test(cwd))
    throw httpError(400,"Workspace must be an absolute enrolled directory");
  const sessionId=body.sessionId??null;
  if(kind==="local_ai_turn"&&(mode!=="read_only"||sessionId!=null))
    throw httpError(400,"Local AI only accepts fresh read-only text tasks");
  if(sessionId!=null && (typeof sessionId!=="string" ||
      !/^[A-Za-z0-9_-]{8,120}$/.test(sessionId)))
    throw httpError(400,"Invalid native provider session ID");
  if(kind==="codex_cli_turn" && sessionId===null)
    throw httpError(400,"Codex CLI requires a verified saved session ID");
  const device=await client.query(
    "SELECT capabilities,workspace_root FROM devices WHERE id=$1 AND revoked_at IS NULL AND last_seen_at>now()-interval '2 minutes'",
    [body.deviceId]);
  const caps=device.rows[0]?.capabilities;
  if(!Array.isArray(caps)||!caps.includes(kind))
    throw httpError(409,"The enrolled device is offline or does not support this provider");
  // Filter obviously external paths before the worker resolves symlinks and
  // checks the actual canonical directory. This prevents normal users from
  // accidentally targeting an unrelated folder from the mobile UI.
  if(kind!=="workspace_inventory"){
    const root=device.rows[0]?.workspace_root;
    if(typeof root!=="string")
      throw httpError(409,"Worker has not verified its enrolled workspace root");
    const normalized=value=>value.replace(/\\/g,"/").replace(/\/+$/,"");
    let safeRoot=normalized(root),safeCwd=normalized(cwd);
    if(/^[A-Za-z]:/.test(safeRoot)){
      safeRoot=safeRoot.toLowerCase();safeCwd=safeCwd.toLowerCase();
    }
    if(safeCwd!==safeRoot&&!safeCwd.startsWith(safeRoot+"/"))
      throw httpError(403,"Requested project lies outside the enrolled workspace");
  }
  // The server, not the phone, binds a resumed Codex turn to a recent
  // Ed25519-signed worker snapshot for this EXACT device and project path.
  // A forged API request must never resume a guessed/foreign thread ID.
  if(kind==="codex_cli_turn"){
    const discovered=await client.query(
      "SELECT 1 FROM codex_sessions WHERE device_id=$1 AND session_id=$2 "+
      "AND cwd=$3 AND synced_at>now()-interval '5 minutes' LIMIT 1",
      [body.deviceId,sessionId,cwd]);
    if(!discovered.rowCount)
      throw httpError(409,"Codex conversation is missing, stale or belongs to a different worker. Refresh its saved session list.");
  }
  // Resume only genuine SDK sessions previously completed by this worker
  // in this exact project. IDs provided by phone clients are not authority.
  if(sessionId!=null &&
     (kind==="claude_agent_turn"||kind==="copilot_sdk_turn")){
    const priorSdk=await client.query(
      "SELECT 1 FROM runs WHERE device_id=$1 AND kind=$2 AND cwd=$3 "+
      "AND status='completed' AND result->>'sessionId'=$4 LIMIT 1",
      [body.deviceId,kind,cwd,sessionId]);
    if(!priorSdk.rowCount){
      const snapshot=await client.query(
        "SELECT 1 FROM sdk_session_snapshots WHERE device_id=$1 AND kind=$2 AND cwd=$3 AND session_id=$4 AND synced_at>now()-interval '5 minutes' LIMIT 1",
        [body.deviceId,kind,cwd,sessionId]);
      if(!snapshot.rowCount)throw httpError(409,"Saved SDK session does not belong to this worker, provider and project. Refresh the signed session snapshot or start a new approved session.");
    }
  }
  const digest=actionDigest({deviceId:body.deviceId,kind,mode,prompt,cwd,sessionId});
  // Expired owner approvals must not permanently exhaust a tenant's quota.
  await client.query(
    "UPDATE runs r SET status='cancelled',error='Approval expired',updated_at=now() WHERE r.status='waiting_for_approval' AND EXISTS (SELECT 1 FROM approvals a WHERE a.run_id=r.id AND a.kind='run' AND a.status='pending' AND a.expires_at<=now())");
  const blocked=await client.query(
    "SELECT id FROM runs WHERE device_id=$1 AND status='needs_recovery' LIMIT 1",
    [body.deviceId]);
  if(blocked.rowCount)
    throw httpError(409,"An interrupted run requires owner review before new work");
  const prior=await client.query("SELECT id,action_hash,status FROM runs WHERE request_key=$1",
    [requestKey]);
  if(prior.rows[0]) {
    if(prior.rows[0].action_hash!==digest)throw httpError(409,"Idempotency key reused for another run");
    return {runId:prior.rows[0].id,status:prior.rows[0].status,reused:true};
  }
  // All team members share this tenant's quota. Serialize quota checks
  // across their distinct OIDC identities to prevent concurrent overspend.
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
    ["oagent.tenant.runquota:"+tenantId]);
  const quota=await client.query(
    "SELECT count(*) FILTER (WHERE status='waiting_for_approval')::int AS pending, count(*) FILTER (WHERE created_at>now()-interval '24 hours')::int AS daily FROM runs");
  if(quota.rows[0].pending>=30)
    throw httpError(429,"Too many pending runs. Review or deny existing requests first.");
  if(quota.rows[0].daily>=200)
    throw httpError(429,"Daily supervised run limit reached.");

  // The owner already explicitly authorized a *read-only* prompt by
  // pressing Send. Do not echo the same text back as a second approval.
  // Team members, workspace writes, inventory and ANY provider tool
  // permission continue to require independent owner review.
  // Provider and Codex read-only sandboxes still block writes and
  // request explicit tool approvals where supported.
  const directlyQueued=ownerInitiated===true &&
    mode==="read_only" && new Set([
      "codex_cli_turn","claude_agent_turn","copilot_sdk_turn"
    ]).has(kind);
  const runId=randomUUID(),approvalId=randomUUID();
  const created=await client.query(
    directlyQueued
      ? "INSERT INTO runs(id,tenant_id,device_id,kind,mode,prompt,cwd,session_id,action_hash,request_key,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'queued') ON CONFLICT (tenant_id,request_key) DO NOTHING RETURNING id"
      : "INSERT INTO runs(id,tenant_id,device_id,kind,mode,prompt,cwd,session_id,action_hash,request_key,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'waiting_for_approval') ON CONFLICT (tenant_id,request_key) DO NOTHING RETURNING id",
    [runId,tenantId,body.deviceId,kind,mode,prompt,cwd,sessionId,digest,requestKey]);
  if(!created.rowCount){
    const retry=await client.query("SELECT id,action_hash,status FROM runs WHERE request_key=$1",[requestKey]);
    if(retry.rows[0]?.action_hash===digest)
      return {runId:retry.rows[0].id,status:retry.rows[0].status,reused:true};
    throw httpError(409,"Request collision; please retry");
  }
  if(!directlyQueued) {
    await client.query(
      "INSERT INTO approvals(id,tenant_id,run_id,device_id,kind,description,action_hash,status,expires_at) VALUES($1,$2,$3,$4,'run',$5,$6,'pending',now()+interval '15 minutes')",
      [approvalId,tenantId,runId,body.deviceId,prompt,digest]);
  }
  await audit(client,tenantId,subject,
    directlyQueued?"run.owner_readonly_queued":"run.requested",
    runId,{kind,mode});
  return directlyQueued
    ? {runId,status:"queued",ownerAuthorized:true}
    : {runId,approvalId,actionHash:digest,status:"waiting_for_approval"};
}
export async function listRuns(client) {
  const {rows}=await client.query(
    "SELECT id,device_id,kind,mode,status,created_at,updated_at,error FROM runs ORDER BY created_at DESC LIMIT 100");
  return rows;
}
export async function runDetail(client,id) {
  if(!isUUID(id))throw httpError(400,"Invalid run ID");
  const {rows}=await client.query(
    "SELECT id,device_id,kind,mode,prompt,cwd,session_id,status,result,error,created_at,updated_at FROM runs WHERE id=$1",[id]);
  if(!rows[0])throw httpError(404,"Run not found");
  return rows[0];
}
export async function listApprovals(client) {
  const {rows}=await client.query(
    "SELECT a.id,a.run_id,a.device_id,a.kind,a.description,a.action_hash,a.requested_at,a.expires_at,d.last_seen_at,d.revoked_at,r.status AS run_status,r.lease_expires_at FROM approvals a JOIN runs r ON r.id=a.run_id JOIN devices d ON d.id=a.device_id WHERE a.status='pending' AND a.expires_at>now() ORDER BY a.requested_at DESC LIMIT 100");
  return rows.map(row=>{
    const online=!row.revoked_at&&row.last_seen_at&&
      new Date(row.last_seen_at).getTime()>Date.now()-120000;
    const runReady=row.kind==="run"
      ? row.run_status==="waiting_for_approval"
      : row.run_status==="waiting_for_tool"&&row.lease_expires_at&&
        new Date(row.lease_expires_at).getTime()>Date.now();
    const {last_seen_at,revoked_at,run_status,lease_expires_at,...safe}=row;
    return {...safe,actionable:!!(online&&runReady),
      unavailableReason:!online?"Worker offline or revoked":
        !runReady?"Agent state changed":null};
  });
}
/** Read the exact originating approval receipt, within the authenticated tenant.
 * A receipt is not evidence that the downstream provider executed the action. */
export async function approvalReceipt(client,runId,approvalId) {
  if(!isUUID(runId)||!isUUID(approvalId))
    throw httpError(400,"Invalid run or approval ID");
  const {rows}=await client.query(
    "SELECT a.id AS \"approvalId\",a.run_id AS \"runId\",a.kind,a.action_hash AS \"actionHash\", "+
    "CASE WHEN a.status='pending' AND a.expires_at<=now() THEN 'expired' ELSE a.status END AS decision, "+
    "a.expires_at AS \"expiresAt\",a.decided_at AS \"decidedAt\",r.status AS \"runStatus\" "+
    "FROM approvals a JOIN runs r ON r.id=a.run_id WHERE a.id=$1 AND a.run_id=$2",
    [approvalId,runId]);
  if(!rows[0])throw httpError(404,"Approval not found for this run");
  return rows[0];
}
export async function decideApproval(client,tenantId,subject,id,body) {
  if(!isUUID(id)||typeof body?.approve!=="boolean"||
      typeof body?.expectedActionHash!=="string"||
      !/^[0-9a-f]{64}$/.test(body.expectedActionHash))
    throw httpError(400,"Invalid approval decision");
  if(body.approve){
    // Do not approve an action on a revoked/offline worker. Tool approvals
    // also require a live lease for the exact original run.
    const {rows:active}=await client.query(
      "SELECT d.last_seen_at,d.revoked_at,a.kind,r.status,r.lease_expires_at FROM approvals a JOIN devices d ON d.id=a.device_id JOIN runs r ON r.id=a.run_id WHERE a.id=$1 AND a.status='pending' FOR UPDATE OF a",
      [id]);
    const state=active[0];
    if(!state)throw httpError(409,"Approval expired, changed, or already decided");
    if(state.revoked_at||
        !state.last_seen_at||
        new Date(state.last_seen_at).getTime()<Date.now()-120000)
      throw httpError(409,"Original agent worker is offline or revoked");
    if(state.kind==="tool"&&(state.status!=="waiting_for_tool"||
        !state.lease_expires_at||
        new Date(state.lease_expires_at).getTime()<=Date.now()))
      throw httpError(409,"Tool approval requires a current worker lease");
  }
  const desired=body.approve?"approved":"denied";
  const {rows}=await client.query(
    "UPDATE approvals SET status=$1,decided_at=now(),decided_by=$2 WHERE id=$3 AND status='pending' AND action_hash=$4 AND expires_at>now() RETURNING run_id,kind,action_hash",
    [desired,subject,id,body.expectedActionHash]);
  if(!rows[0])throw httpError(409,"Approval expired, changed, or already decided");
  const item=rows[0], status=item.kind==="run"?
    (body.approve?"queued":"denied"):(body.approve?"running":"failed");
  const updated=await client.query(
    "UPDATE runs SET status=$1,updated_at=now() WHERE id=$2 AND status=$3 RETURNING id",
    [status,item.run_id,item.kind==="run"?"waiting_for_approval":"waiting_for_tool"]);
  if(!updated.rowCount)throw httpError(409,"The original agent state changed");
  await audit(client,tenantId,subject,
    body.approve?"approval.approved":"approval.denied",item.run_id,
    {approvalId:id,kind:item.kind,actionHash:item.action_hash});
  return {runId:item.run_id,decision:desired};
}
export async function claimRun(client,tenantId,deviceId) {
  // Serialize claims by one device across replicas, including overlapping POSTs.
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[deviceId]);
  await client.query(
    "UPDATE runs SET status='needs_recovery',updated_at=now() WHERE device_id=$1 AND status IN ('running','waiting_for_tool') AND lease_expires_at<now()",
    [deviceId]);
  const recovery=await client.query(
    "SELECT id FROM runs WHERE device_id=$1 AND status='needs_recovery' LIMIT 1",[deviceId]);
  if(recovery.rowCount)return {run:null,reason:"needs_recovery"};
  const active=await client.query(
    "SELECT id FROM runs WHERE device_id=$1 AND status IN ('running','waiting_for_tool') LIMIT 1",[deviceId]);
  if(active.rowCount)return {run:null,reason:"active_run"};
  const {rows}=await client.query(
    "SELECT id,kind,mode,prompt,cwd,session_id FROM runs candidate WHERE device_id=$1 AND status='queued' AND (predecessor_id IS NULL OR EXISTS (SELECT 1 FROM runs prior WHERE prior.id=candidate.predecessor_id AND prior.tenant_id=candidate.tenant_id AND prior.status='completed')) ORDER BY created_at,id FOR UPDATE SKIP LOCKED LIMIT 1",
    [deviceId]);
  if(!rows[0])return {run:null};
  const leaseToken=randomUUID();
  await client.query(
    "UPDATE runs SET status='running',lease_token=$1,lease_version=lease_version+1,lease_expires_at=now()+interval '2 minutes',updated_at=now() WHERE id=$2",
    [leaseToken,rows[0].id]);
  await audit(client,tenantId,deviceId,"run.claimed",rows[0].id);
  return {run:{...rows[0],leaseToken,leaseSeconds:120}};
}
export async function leaseRun(client,tenantId,deviceId,runId,leaseToken,operation) {
  if(!isUUID(runId)||!isUUID(leaseToken))
    throw httpError(400,"Invalid run lease");
  const {rows}=await client.query(
    "SELECT id,status FROM runs WHERE id=$1 AND device_id=$2 AND lease_token=$3 AND lease_expires_at>now() AND status IN ('running','waiting_for_tool') FOR UPDATE",
    [runId,deviceId,leaseToken]);
  if(!rows[0])throw httpError(409,"Run lease expired or superseded");
  return operation(rows[0]);
}
export async function renewLease(client,deviceId,runId,leaseToken) {
  return leaseRun(client,null,deviceId,runId,leaseToken,async()=>{
    await client.query(
      "UPDATE runs SET lease_expires_at=now()+interval '2 minutes' WHERE id=$1",[runId]);
    await client.query(
      "UPDATE devices SET last_seen_at=now() WHERE id=$1 AND revoked_at IS NULL",
      [deviceId]);
    return {leaseSeconds:120};
  });
}
export async function finishRun(client,tenantId,deviceId,runId,body) {
  if(typeof body?.ok!=="boolean")throw httpError(400,"Result status required");
  return leaseRun(client,tenantId,deviceId,runId,body.leaseToken,async row=>{
    if(row.status==="waiting_for_tool"&&body.ok)
      throw httpError(409,"Cannot report success while a tool permission is unresolved");
    if(body.result!=null&&JSON.stringify(body.result).length>16000)
      throw httpError(413,"Run result too large");
    const result=body.ok?body.result??{}:null;
    const error=body.ok?null:String(body.error||"Provider execution failed").slice(0,500);
    await client.query(
      "UPDATE runs SET status=$1,result=$2::jsonb,error=$3,lease_expires_at=NULL,updated_at=now() WHERE id=$4",
      [body.ok?"completed":"failed",JSON.stringify(result),error,runId]);
    await audit(client,tenantId,deviceId,body.ok?"run.completed":"run.failed",runId);
    return {status:body.ok?"completed":"failed"};
  });
}
export async function requestToolApproval(client,tenantId,deviceId,runId,body) {
  const description=text(body?.description,1200,"tool permission");
  const requestId=text(body?.requestId,100,"provider permission ID");
  const hash=hexSha256(JSON.stringify({runId,requestId,description}));
  return leaseRun(client,tenantId,deviceId,runId,body.leaseToken,async row=>{
    if(row.status!=="running")throw httpError(409,"Agent is already awaiting permission");
    const pending=await client.query(
      "SELECT count(*)::int AS count FROM approvals WHERE run_id=$1 AND kind='tool'",[runId]);
    if(pending.rows[0].count>=40)throw httpError(429,"Too many tool permission requests");
    const approvalId=randomUUID();
    await client.query(
      "INSERT INTO approvals(id,tenant_id,run_id,device_id,kind,description,action_hash,status,expires_at) VALUES($1,$2,$3,$4,'tool',$5,$6,'pending',now()+interval '3 minutes')",
      [approvalId,tenantId,runId,deviceId,description,hash]);
    await client.query(
      "UPDATE runs SET status='waiting_for_tool',updated_at=now() WHERE id=$1",[runId]);
    await audit(client,tenantId,deviceId,"tool.permission.requested",runId,
      {approvalId,actionHash:hash});
    return {approvalId,actionHash:hash,expiresInSeconds:180};
  });
}
export async function toolApprovalStatus(client,deviceId,approvalId) {
  if(!isUUID(approvalId))throw httpError(400,"Invalid tool permission");
  const {rows}=await client.query(
    "SELECT a.status,a.expires_at FROM approvals a JOIN runs r ON r.id=a.run_id WHERE a.id=$1 AND a.kind='tool' AND a.device_id=$2",
    [approvalId,deviceId]);
  if(!rows[0])throw httpError(404,"Permission not found");
  return {state:rows[0].status==="pending"&&new Date(rows[0].expires_at).getTime()<=Date.now()?
    "expired":rows[0].status};
}

const EVENT_KINDS=new Set(["agent_delta","status","turn_completed","warning"]);
export async function appendRunEvent(client,tenantId,deviceId,runId,body) {
  if(!EVENT_KINDS.has(body?.kind)||typeof body.text!=="string"||
      body.text.length>1800||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(body.text))
    throw httpError(400,"Invalid provider event");
  return leaseRun(client,tenantId,deviceId,runId,body.leaseToken,async()=>{
    const count=await client.query(
      "SELECT count(*)::int AS count FROM run_events WHERE run_id=$1",[runId]);
    if(count.rows[0].count>=500)throw httpError(429,"Provider event quota exceeded");
    const {rows}=await client.query(
      "INSERT INTO run_events(tenant_id,run_id,kind,text) VALUES($1,$2,$3,$4) RETURNING id",
      [tenantId,runId,body.kind,body.text]);
    return {recorded:true,eventId:rows[0].id};
  });
}
export async function listRunEvents(client,runId,after=0) {
  if(!isUUID(runId)||!Number.isSafeInteger(after)||after<0)
    throw httpError(400,"Invalid event cursor or run ID");
  const run=await client.query("SELECT id FROM runs WHERE id=$1",[runId]);
  if(!run.rowCount)throw httpError(404,"Run not found");
  const {rows}=await client.query(
    "SELECT id,kind,text,created_at FROM run_events WHERE run_id=$1 AND id>$2 ORDER BY id LIMIT 100",
    [runId,after]);
  return {events:rows,nextCursor:rows.length?rows.at(-1).id:after};
}

/** A queued/waiting run can be cancelled without asking a worker to execute. */
export async function cancelRun(client,tenantId,subject,id){
  if(!isUUID(id))throw httpError(400,"Invalid run ID");
  const {rows}=await client.query(
    "UPDATE runs SET status='cancelled',updated_at=now(),error='Cancelled by owner' WHERE id=$1 AND status IN ('waiting_for_approval','queued') RETURNING id",
    [id]);
  if(!rows[0])throw httpError(409,"Run cannot be cancelled in its current state");
  await client.query(
    "UPDATE approvals SET status='denied',decided_at=now(),decided_by=$1 WHERE run_id=$2 AND status='pending'",
    [subject,id]);
  await audit(client,tenantId,subject,"run.cancelled",id);
  return {runId:id,status:"cancelled"};
}
/** Recover without replay: manually acknowledge an expired potentially
 * side-effecting turn, mark it failed, and only then unblock future work.
 */
export async function resolveInterruptedRun(client,tenantId,subject,id,body){
  if(!isUUID(id)||body?.confirm!=="MARK_INTERRUPTED_RUN_FAILED")
    throw httpError(400,"Explicit interrupted-run confirmation required");
  const {rows}=await client.query(
    "UPDATE runs SET status='failed',lease_token=NULL,lease_expires_at=NULL,updated_at=now(),error='Interrupted execution acknowledged by owner; no automatic replay' WHERE id=$1 AND status='needs_recovery' RETURNING id",
    [id]);
  if(!rows[0])throw httpError(409,"Run is not awaiting manual recovery");
  await client.query(
    "UPDATE approvals SET status='denied',decided_at=now(),decided_by=$1 WHERE run_id=$2 AND status='pending'",
    [subject,id]);
  await audit(client,tenantId,subject,"run.recovery.acknowledged",id,
    {replayed:false});
  return {runId:id,status:"failed",replayed:false};
}


/** Privacy-safe owner audit view (not the raw provider prompt). */
export async function listAuditEvents(client){
  const {rows}=await client.query(
    "SELECT id,actor,action,target_id,created_at FROM audit_events ORDER BY id DESC LIMIT 75");
  return rows;
}

/** Erase all server-side records for the verified owner's personal tenant.
 * Does NOT erase provider accounts, local machine files or external backups.
 * The signed worker sees missing device authorization at its next operation.
 */
export async function deleteOwnAccount(client,tenantId,subject,body){
  if(body?.confirmation!=="DELETE_MY_OAGENT_WORKSPACE" ||
     body?.acknowledgeLocalData!==true)
    throw httpError(400,"Account deletion requires typed confirmation and local-data acknowledgement");
  const members=await client.query(
    "SELECT count(*)::int AS n FROM tenant_members WHERE tenant_id=$1",[tenantId]);
  if(members.rows[0].n!==1)
    throw httpError(409,"Remove all other team members before deleting this workspace");
  const joined=await client.query(
    "SELECT count(*)::int AS n FROM tenant_members WHERE issuer=current_setting('oagent.identity_issuer',true) AND subject=current_setting('oagent.identity_subject',true)");
  if(joined.rows[0].n>1)
    throw httpError(409,"Leave other team workspaces before deleting your account");
  await client.query("DELETE FROM pending_team_invites WHERE tenant_id=$1",[tenantId]);
  await client.query("DELETE FROM tenant_members WHERE tenant_id=$1",[tenantId]);
  await client.query("SELECT id FROM devices WHERE tenant_id=$1 FOR UPDATE",[tenantId]);
  await client.query(
    "DELETE FROM pending_devices WHERE approved_device_id IN (SELECT id FROM devices WHERE tenant_id=$1)",
    [tenantId]);
  for(const name of ["run_events","approvals","audit_events",
       "codex_sessions","conversation_links","assistant_memory","assistant_monitor","assistant_plans","sdk_session_snapshots",
      "push_subscriptions","runs","device_auth_keys","devices"]){
    await client.query("DELETE FROM "+name+" WHERE tenant_id=$1",[tenantId]);
  }
  await client.query("DELETE FROM identities WHERE tenant_id=$1",[tenantId]);
  const result=await client.query("DELETE FROM tenants WHERE id=$1 RETURNING id",[tenantId]);
  if(result.rowCount!==1)throw httpError(409,"Account has already been deleted");
  return {deleted:true,providerAccountsDeleted:false,localFilesDeleted:false,
    encryptedBackupsDeleted:false};
}
