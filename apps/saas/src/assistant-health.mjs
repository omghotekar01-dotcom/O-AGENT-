import {createHash} from "node:crypto";
import {withTenant,audit} from "./store.mjs";
import {notifyTenant} from "./push.mjs";

/**
 * Server-owned periodic read/check, not an agent task. The caller supplies a
 * tenant from the server's own registry, never from a user-supplied header.
 * Each check runs in a separate FORCE-RLS tenant transaction. No replay.
 */
export async function checkWorkspaceHealth(client,tenantId){
  const settings=await client.query("SELECT health_alerts,health_digest FROM assistant_monitor WHERE tenant_id=$1 FOR UPDATE",[tenantId]);
  if(settings.rows[0]?.health_alerts!==true)return {enabled:false,notify:false};
  const expired=await client.query(
    "UPDATE runs SET status='needs_recovery',lease_token=NULL,lease_expires_at=NULL,updated_at=now(),error='Execution lease expired; owner review required' WHERE status IN ('running','waiting_for_tool') AND lease_expires_at<=now() RETURNING id");
  const offline=await client.query(
    "SELECT id,count(*) OVER()::int AS total FROM devices WHERE revoked_at IS NULL AND last_seen_at IS NOT NULL AND last_seen_at<now()-interval '2 minutes' ORDER BY id LIMIT 200");
  const recovery=await client.query(
    "SELECT id,count(*) OVER()::int AS total FROM runs WHERE status='needs_recovery' ORDER BY id LIMIT 200");
  const offlineWorkers=offline.rows[0]?.total??0,interruptedRuns=recovery.rows[0]?.total??0;
  const digest=offlineWorkers||interruptedRuns?createHash("sha256").update(JSON.stringify([
    offlineWorkers,offline.rows.map(r=>r.id),interruptedRuns,recovery.rows.map(r=>r.id),
  ])).digest("hex"):null;
  const notify=digest!==null&&settings.rows[0].health_digest!==digest;
  await client.query("UPDATE assistant_monitor SET health_digest=$2,health_checked_at=now(),offline_workers=$3,interrupted_runs=$4 WHERE tenant_id=$1",
    [tenantId,digest,offlineWorkers,interruptedRuns]);
  if(notify||expired.rowCount){
    await audit(client,tenantId,"system:assistant-health","assistant_monitor.attention",tenantId,
      {offlineWorkers,interruptedRuns,newlyInterrupted:expired.rowCount});
  }
  return {enabled:true,notify,offlineWorkers,interruptedRuns};
}

/** Bounded, nonoverlapping batches. No cross-tenant data in notifications.
 * Claim a durable state change before best-effort delivery, avoiding alert
 * storms across replicas. Failure to send does not erase the recorded status.
 */
export function startAssistantHealthMonitor(pool,config,{intervalMs=60000,notify=notifyTenant}={}){
  let cursor=null,active=null,stopped=false;
  async function scan(){
    const {rows}=await pool.query(
      "SELECT id FROM tenants WHERE ($1::uuid IS NULL OR id>$1::uuid) ORDER BY id LIMIT 20",[cursor]);
    if(!rows.length){cursor=null;return;}
    for(const row of rows){
      if(stopped)break;
      try{
        const health=await withTenant(pool,row.id,(c,t)=>checkWorkspaceHealth(c,t));
        if(health.notify)await notify(pool,row.id,config,{kind:"workspace_attention"});
      }catch{console.error("Assistant workspace health check unavailable");}
      cursor=row.id;
    }
    if(rows.length<20)cursor=null;
  }
  function tick(){
    if(stopped||active)return;
    active=scan().catch(()=>console.error("Assistant health scan unavailable"))
      .finally(()=>{active=null;});
  }
  const timer=setInterval(tick,intervalMs);
  timer.unref?.();
  tick();
  return {stop:async()=>{stopped=true;clearInterval(timer);await active;}};
}
