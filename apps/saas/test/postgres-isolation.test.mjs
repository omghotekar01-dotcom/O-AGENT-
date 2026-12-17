import {saveChats,chatIndex,chatDetail} from "../src/original-chats.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {Pool} from "pg";
import {migrate,withIdentity,withTenant,audit,assertTenantDatabaseSecurity,pruneEphemeralAuthenticationData} from "../src/store.mjs";
import {startEnrollment,inspectEnrollment,enrollmentStatus,approveEnrollment,listDevices,revokeDevice,updateCapabilities,
  heartbeat,createRun,listRuns,runDetail,listApprovals,decideApproval,claimRun,
  finishRun,requestToolApproval,toolApprovalStatus,cancelRun,
  resolveInterruptedRun,listAuditEvents,deleteOwnAccount} from "../src/operations.mjs";
import {generateDeviceKeys,sha256,deviceHeaders,verifyDeviceHeaders} from "../src/device-crypto.mjs";
import {registerPush,unregisterPush,pushStatus,notifyTenant} from "../src/push.mjs";
import {exportOwnerData} from "../src/export.mjs";
import {listProviderSessions,providerSessionHistory} from "../src/provider-sessions.mjs";
import {saveConversationLink,listConversationLinks,removeConversationLink} from "../src/conversation-links.mjs";
import {saveAssistantMemory,listAssistantMemory,removeAssistantMemory} from "../src/assistant-memory.mjs";
import {assistantMonitor,setAssistantMonitor,createAssistantPlan,listAssistantPlans} from "../src/assistant-orchestration.mjs";
import {checkWorkspaceHealth} from "../src/assistant-health.mjs";
import {storeSdkSnapshot} from "../src/sdk-session-snapshots.mjs";

test("PostgreSQL enforces tenant isolation, signed device enrollment and one-time approvals",
  {timeout:45000,skip:!process.env.OAGENT_TEST_DATABASE_URL},async()=>{
    const admin=new Pool({connectionString:process.env.OAGENT_TEST_DATABASE_URL});
    try {
      await migrate(admin);
      await migrate(admin); // Idempotent, immutable migrations are not replayed.
      const versions=await admin.query(
        "SELECT name,length(checksum) AS length FROM schema_migrations ORDER BY name");
      assert.deepEqual(versions.rows.map(x=>x.name),
        ["001_init.sql","002_legacy_upgrade.sql","003_team_workspaces.sql","004_codex_sessions.sql","005_codex_health.sql","006_conversation_links.sql","007_assistant_memory.sql","008_assistant_monitor.sql","009_assistant_plans.sql","010_assistant_health.sql","011_sdk_session_snapshots.sql","012_ordered_runs.sql","013_original_chats.sql","014_cloud_ai.sql"]);
      assert.ok(versions.rows.every(x=>x.length===64));
      await admin.query("DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='oagent_test_runtime') THEN CREATE ROLE oagent_test_runtime LOGIN PASSWORD 'temporary-testing-password' NOSUPERUSER NOBYPASSRLS; END IF; END $$");
      await admin.query("GRANT USAGE ON SCHEMA public TO oagent_test_runtime");
      await admin.query("GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO oagent_test_runtime");
      await admin.query("GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO oagent_test_runtime");
      const url=new URL(process.env.OAGENT_TEST_DATABASE_URL);
      url.username="oagent_test_runtime";url.password="temporary-testing-password";
      const pool=new Pool({connectionString:url.toString()});
      try{
        await assert.rejects(()=>assertTenantDatabaseSecurity(admin),/Unsafe PostgreSQL runtime role/);
        assert.deepEqual(await assertTenantDatabaseSecurity(pool),{ok:true});
        await assert.rejects(()=>assertTenantDatabaseSecurity(
          {query:async sql=>sql.includes("pg_roles")?
            {rows:[{rolsuper:false,rolbypassrls:false}],rowCount:1}:
            {rows:[{relname:"runs"}],rowCount:1}}),
          /owner of tenant tables/);

        const owner={issuer:"https://issuer.test/",subject:"owner-"+randomUUID()};
        const stranger={issuer:owner.issuer,subject:"stranger-"+randomUUID()};
        const tenantA=await withIdentity(pool,owner,async(client,tenant)=>{
          await audit(client,tenant,owner.subject,"test.created",null);
          return tenant;
        });
        const tenantB=await withIdentity(pool,stranger,async(_client,tenant)=>tenant);
        assert.notEqual(tenantA,tenantB);
        const keys=generateDeviceKeys();
        const pairing=await startEnrollment(pool,{
          name:"Test laptop",publicKeyPem:keys.publicKeyPem,
        },sha256("test-ip-"+randomUUID()));
        const review=await withIdentity(pool,owner,c=>
          inspectEnrollment(c,pairing.pairingToken));
        assert.equal(review.name,"Test laptop");
        assert.match(review.fingerprint,/^[0-9a-f]{24}$/);
        await assert.rejects(()=>withIdentity(pool,owner,(c,t)=>
          approveEnrollment(c,t,owner.subject,pairing.pairingToken,
            "incorrect-fingerprint")),/identity changed/);
        const device=await withIdentity(pool,owner,(c,t)=>
          approveEnrollment(c,t,owner.subject,pairing.pairingToken,
            review.fingerprint));
        assert.deepEqual(await enrollmentStatus(pool,pairing.pairingToken),
          {approved:true,deviceId:device.deviceId});
        await assert.rejects(()=>withIdentity(pool,owner,(c,t)=>
          approveEnrollment(c,t,owner.subject,pairing.pairingToken,
            review.fingerprint)),/expired or already used/);
        assert.ok(device.deviceId);
        await assert.rejects(()=>withIdentity(pool,stranger,(c,t)=>
          revokeDevice(c,t,stranger.subject,device.deviceId)),/Device not found/);
        assert.equal((await withIdentity(pool,stranger,listDevices)).length,0);
        const raw=Buffer.from('{"capabilities":["claude_agent_turn"]}');
        const signed=deviceHeaders(keys.privateKeyPem,{
          deviceId:device.deviceId,method:"POST",path:"/v1/device/capabilities",rawBody:raw,
        });
        const auth=await verifyDeviceHeaders(pool,{
          headers:signed,method:"POST",path:"/v1/device/capabilities",rawBody:raw,
        });
        assert.equal(auth.tenantId,tenantA);
        await assert.rejects(()=>verifyDeviceHeaders(pool,{
          headers:signed,method:"POST",path:"/v1/device/capabilities",rawBody:raw,
        }),/Device authentication failed/);
        await withTenant(pool,tenantA,async c=>{
          await updateCapabilities(c,tenantA,device.deviceId,["claude_agent_turn"],"/work");
          await heartbeat(c,device.deviceId);
        });
        await assert.rejects(()=>withIdentity(pool,owner,(c,t)=>createRun(
          c,t,owner.subject,{deviceId:device.deviceId,
            kind:"claude_agent_turn",mode:"read_only",
            prompt:"Should reject external directory",cwd:"/private/other"},
          randomUUID()+"_bad")),/outside the enrolled workspace/);
        const key=randomUUID()+"_user";
        const payload={deviceId:device.deviceId,kind:"claude_agent_turn",
          mode:"read_only",prompt:"Explain this test",cwd:"/work/example"};
        const run=await withIdentity(pool,owner,(c,t)=>
          createRun(c,t,owner.subject,payload,key));
        assert.equal(run.status,"waiting_for_approval");
        assert.equal((await withIdentity(pool,stranger,listRuns)).length,0);
        assert.equal((await withIdentity(pool,stranger,listApprovals)).length,0);
        await assert.rejects(()=>withIdentity(pool,stranger,c=>
          runDetail(c,run.runId)),/Run not found/);
        await assert.rejects(()=>withIdentity(pool,stranger,(c,t)=>
          decideApproval(c,t,stranger.subject,run.approvalId,{
            approve:true,expectedActionHash:run.actionHash,
          })),/Approval expired/);
        await assert.rejects(()=>withIdentity(pool,owner,(c,t)=>
          decideApproval(c,t,owner.subject,run.approvalId,{
            approve:true,expectedActionHash:"f".repeat(64),
          })),/Approval expired/);
        await withIdentity(pool,owner,(c,t)=>decideApproval(c,t,owner.subject,
          run.approvalId,{approve:true,expectedActionHash:run.actionHash}));
        await assert.rejects(()=>withIdentity(pool,owner,(c,t)=>
          decideApproval(c,t,owner.subject,run.approvalId,{
            approve:true,expectedActionHash:run.actionHash,
          })),/Approval expired/);
        const claimed=await withTenant(pool,tenantA,(c,t)=>
          claimRun(c,t,device.deviceId));
        assert.equal(claimed.run.id,run.runId);
        assert.equal((await withTenant(pool,tenantA,(c,t)=>
          claimRun(c,t,device.deviceId))).run,null);
        await assert.rejects(()=>withTenant(pool,tenantA,(c,t)=>
          finishRun(c,t,device.deviceId,run.runId,{
            leaseToken:randomUUID(),ok:true,result:{message:"bad"},
          })),/lease expired/);
        const tool=await withTenant(pool,tenantA,(c,t)=>
          requestToolApproval(c,t,device.deviceId,run.runId,{
            leaseToken:claimed.run.leaseToken,requestId:"native-permission-123",
            description:"Edit test file inside enrolled project",
          }));
        const actionable=await withIdentity(pool,owner,c=>listApprovals(c));
        assert.equal(actionable.length,1);
        assert.equal(actionable[0].actionable,true);
        await assert.rejects(()=>withTenant(pool,tenantA,(c,t)=>
          finishRun(c,t,device.deviceId,run.runId,{
            leaseToken:claimed.run.leaseToken,ok:true,result:{message:"should refuse"},
          })),/tool permission is unresolved/);
        await withIdentity(pool,owner,(c,t)=>decideApproval(c,t,owner.subject,
          tool.approvalId,{approve:true,expectedActionHash:tool.actionHash}));
        assert.equal((await withTenant(pool,tenantA,c=>
          toolApprovalStatus(c,device.deviceId,tool.approvalId))).state,"approved");
        const finished=await withTenant(pool,tenantA,(c,t)=>
          finishRun(c,t,device.deviceId,run.runId,{
            leaseToken:claimed.run.leaseToken,ok:true,result:{
              message:"real",providerStatus:"completed",
              sessionId:"claude-sdk-session-45678",
              response:"Completed the existing workspace task",
            },
          }));
        assert.equal(finished.status,"completed");
        assert.equal((await withIdentity(pool,owner,c=>
          runDetail(c,run.runId))).status,"completed");
        const sdkSessions=await withIdentity(pool,owner,listProviderSessions);
        assert.ok(sdkSessions.some(s=>
          s.sessionId==="claude-sdk-session-45678" &&
          s.deviceId===device.deviceId &&
          s.kind==="claude_agent_turn"));
        const sdkHistory=await withIdentity(pool,owner,c=>
          providerSessionHistory(c,{kind:"claude_agent_turn",
            deviceId:device.deviceId,sessionId:"claude-sdk-session-45678"}));
        assert.equal(sdkHistory.turns.length,1);
        assert.equal(sdkHistory.turns[0].response,
          "Completed the existing workspace task");
        assert.deepEqual(await withIdentity(pool,stranger,listProviderSessions),[]);
        await assert.rejects(()=>withIdentity(pool,stranger,c=>
          providerSessionHistory(c,{kind:"claude_agent_turn",
            deviceId:device.deviceId,sessionId:"claude-sdk-session-45678"})),
          /No verified SDK conversation/);
        await assert.rejects(()=>withIdentity(pool,owner,(c,t)=>createRun(
          c,t,owner.subject,{...payload,
            sessionId:"invented-sdk-session-999999"},
          randomUUID()+"_forged")),/Saved SDK session does not belong/);
        await assert.rejects(()=>withIdentity(pool,owner,(c,t)=>createRun(
          c,t,owner.subject,{...payload,
            cwd:"/work/other",sessionId:"claude-sdk-session-45678"},
          randomUUID()+"_wrongfolder")),/Saved SDK session does not belong/);
        const existingId="existing-sdk-session-123";
        await withTenant(pool,tenantA,(c,t)=>storeSdkSnapshot(c,t,device.deviceId,
          {kinds:["claude_agent_turn"],sessions:[{kind:"claude_agent_turn",sessionId:existingId,cwd:payload.cwd,title:"Existing local project",modifiedAt:null,messages:[{role:"assistant",text:"Prior answer"}]}]}));
        assert.ok((await withIdentity(pool,owner,listProviderSessions)).some(s=>s.sessionId===existingId&&s.sourceKind==="sdk_discovered"));
        assert.deepEqual(await withIdentity(pool,stranger,listProviderSessions),[]);
        assert.deepEqual(await withIdentity(pool,owner,c=>providerSessionHistory(c,{kind:"claude_agent_turn",deviceId:device.deviceId,sessionId:existingId})),{turns:[]});
        assert.deepEqual((await withIdentity(pool,owner,c=>providerSessionHistory(c,{kind:"claude_agent_turn",deviceId:device.deviceId,sessionId:existingId,includeNative:true}))).messages,[{role:"assistant",text:"Prior answer"}]);
        const existingRun=await withIdentity(pool,owner,(c,t)=>createRun(c,t,owner.subject,{...payload,sessionId:existingId},randomUUID()+"_discovered"));
        assert.equal(existingRun.status,"waiting_for_approval");
        await withIdentity(pool,owner,(c,t)=>cancelRun(c,t,owner.subject,existingRun.runId));
        await withTenant(pool,tenantA,(c,t)=>storeSdkSnapshot(c,t,device.deviceId,{kinds:["claude_agent_turn"],sessions:[]}));
        await assert.rejects(()=>withIdentity(pool,owner,(c,t)=>createRun(c,t,owner.subject,{...payload,sessionId:existingId},randomUUID()+"_removed")),/does not belong/);
        const sdkContinued=await withIdentity(pool,owner,(c,t)=>createRun(
          c,t,owner.subject,{...payload,
            sessionId:"claude-sdk-session-45678"},
          randomUUID()+"_resume"));
        assert.equal(sdkContinued.status,"waiting_for_approval");
        await withIdentity(pool,owner,(c,t)=>
          cancelRun(c,t,owner.subject,sdkContinued.runId));
        // Real database round trip: a plan's immutable key is private and
        // restoration must not dispatch new work or require a currently online worker.
        const planRequest={requestId:randomUUID(),steps:[payload,{...payload,cwd:"/work/other"}]};
        const plan=await withIdentity(pool,owner,(c,t)=>createAssistantPlan(c,t,owner,planRequest));
        assert.equal(plan.runs.length,2);
        assert.ok(plan.runs.every(r=>r.status==="waiting_for_approval"));
        const planReplay=await withIdentity(pool,owner,(c,t)=>createAssistantPlan(c,t,owner,planRequest));
        assert.equal(planReplay.planId,plan.planId);
        assert.equal(planReplay.reused,true);
        assert.deepEqual(planReplay.runs.map(r=>r.runId),plan.runs.map(r=>r.runId));
        assert.equal((await withIdentity(pool,owner,listAssistantPlans))[0].status,"approval_required");
        assert.deepEqual(await withIdentity(pool,stranger,listAssistantPlans),[]);
        await assert.rejects(()=>withIdentity(pool,owner,(c,t)=>createAssistantPlan(c,t,owner,
          {...planRequest,steps:[{...payload,prompt:"Changed request"},planRequest.steps[1]]})),/changed steps/);
        for(const step of plan.runs)await withIdentity(pool,owner,(c,t)=>cancelRun(c,t,owner.subject,step.runId));
        assert.equal((await withIdentity(pool,owner,listAssistantPlans))[0].status,"cancelled");
        const original={provider:"ChatGPT",id:"chat-id",project:"Alpha",title:"Plan",updatedAt:"2026-01-01",messages:[{role:"user",text:"hello"}]};
        const upload=chat=>withIdentity(pool,owner,(c,t)=>saveChats(c,t,owner,{chats:[chat]}));
        await upload(original);
        await upload({...original,title:"New",updatedAt:"2026-02-01"});
        assert.equal((await upload(original)).saved,0);
        const archived=await withIdentity(pool,owner,c=>chatIndex(c));
        assert.equal(archived.chats.length,1);
        assert.equal(archived.chats[0].title,"New");
        const chatId=archived.chats[0].id;
        assert.deepEqual((await withIdentity(pool,owner,c=>chatDetail(c,chatId))).messages,original.messages);
        await assert.rejects(withIdentity(pool,stranger,c=>chatDetail(c,chatId)),/unavailable/);
        await assert.rejects(upload({...original,messages:[{role:"system",text:"secret"}]}),/role/);
        await withIdentity(pool,owner,c=>chatDetail(c,chatId,true));
        assert.equal((await withIdentity(pool,owner,c=>chatIndex(c))).chats.length,0);
        const bookmark={provider:"chatgpt",title:"Project discussion",project:"Test",url:"https://chatgpt.com/c/11111111-1111-4111-8111-111111111111"};
        const saved=await withIdentity(pool,owner,(c,t)=>saveConversationLink(c,t,owner.subject,bookmark));
        const duplicate=await withIdentity(pool,owner,(c,t)=>saveConversationLink(c,t,owner.subject,bookmark));
        assert.equal(duplicate.reused,true);assert.equal(duplicate.link.id,saved.link.id);
        assert.equal((await withIdentity(pool,owner,listConversationLinks)).length,1);
        assert.deepEqual(await withIdentity(pool,stranger,listConversationLinks),[]);
        await assert.rejects(()=>withIdentity(pool,stranger,(c,t)=>removeConversationLink(c,t,stranger.subject,saved.link.id)),/not found/);
        assert.equal((await withIdentity(pool,owner,assistantMonitor)).failureAlerts,false);
        await withIdentity(pool,owner,(c,t)=>setAssistantMonitor(c,t,owner,{failureAlerts:true}));
        assert.equal((await withIdentity(pool,owner,assistantMonitor)).failureAlerts,true);
        assert.equal((await withIdentity(pool,stranger,assistantMonitor)).failureAlerts,false);
        const memory=await withIdentity(pool,owner,(c,t)=>saveAssistantMemory(c,t,owner,{note:"Use the approved project branch"}));
        const repeated=await withIdentity(pool,owner,(c,t)=>saveAssistantMemory(c,t,owner,{note:"Use the approved project branch"}));
        assert.equal(repeated.reused,true);assert.equal(repeated.memory.id,memory.memory.id);
        assert.equal((await withIdentity(pool,owner,listAssistantMemory)).length,1);
        assert.deepEqual(await withIdentity(pool,stranger,listAssistantMemory),[]);
        await assert.rejects(()=>withIdentity(pool,stranger,(c,t)=>removeAssistantMemory(c,t,stranger,memory.memory.id)),/not found/);
        const exported=await withIdentity(pool,owner,c=>exportOwnerData(c,owner));
        assert.equal(exported.assistantPlans[0].id,plan.planId);
        assert.equal(exported.assistantMemory[0].note,"Use the approved project branch");
        await withIdentity(pool,owner,(c,t)=>removeAssistantMemory(c,t,owner,memory.memory.id));
        assert.deepEqual(await withIdentity(pool,owner,listAssistantMemory),[]);
        assert.equal(exported.conversationLinks[0].url,bookmark.url);
        await withIdentity(pool,owner,(c,t)=>removeConversationLink(c,t,owner.subject,saved.link.id));
        assert.deepEqual(await withIdentity(pool,owner,listConversationLinks),[]);
        assert.equal(exported.format,"oagent-tenant-export-v1");
        assert.ok(exported.runs.some(x=>x.id===run.runId));
        assert.ok(exported.audit.some(x=>x.action==="run.completed"));
        assert.ok(!JSON.stringify(exported).includes("PRIVATE KEY"));
        const strangerExport=await withIdentity(pool,stranger,c=>
          exportOwnerData(c,stranger));
        assert.equal(strangerExport.runs.length,0);
        assert.equal(strangerExport.devices.length,0);
        const subscription={endpoint:"https://fcm.googleapis.com/fcm/send/"+
          "a".repeat(60),keys:{auth:"A".repeat(22),p256dh:"B".repeat(87)}};
        await withIdentity(pool,owner,(c,t)=>registerPush(c,t,subscription));
        assert.equal((await withIdentity(pool,owner,pushStatus)).subscribedDevices,1);
        assert.equal((await withIdentity(pool,stranger,pushStatus)).subscribedDevices,0);
        let sentTo=[];
        const notify=await notifyTenant(pool,tenantA,{
          publicOrigin:"https://laptop.tail.ts.net",
          push:{publicKey:"P".repeat(87),privateKey:"S".repeat(43)},
        },{send:async(sub,payload)=>{
          sentTo.push({sub,payload});return {statusCode:201};
        }});
        assert.equal(notify.sent,1);
        assert.equal(sentTo[0].sub.endpoint,subscription.endpoint);
        assert.doesNotMatch(sentTo[0].payload,/test file|Explain this test/);
        await assert.rejects(()=>withIdentity(pool,owner,(c,t)=>registerPush(
          c,t,{...subscription,endpoint:"https://127.0.0.1/internal"})),
          /Invalid push subscription|Unsupported browser push service/);
        await assert.rejects(()=>withIdentity(pool,stranger,(c,t)=>
          registerPush(c,t,subscription)),error=>
          error.status===409&&/another account/.test(error.message));
        await withIdentity(pool,owner,c=>unregisterPush(c,subscription.endpoint));
        assert.equal((await withIdentity(pool,owner,pushStatus)).subscribedDevices,0);
        // Approve in reverse order. The device must still wait for success.
        for(const success of [true,false]){
          const plan=await withIdentity(pool,owner,(c,t)=>createAssistantPlan(c,t,owner,{
            requestId:randomUUID(),execution:"sequential",
            steps:[payload,{...payload,cwd:"/work/next"}],
          }));
          const [first,next]=plan.runs;
          const approve=item=>withIdentity(pool,owner,(c,t)=>decideApproval(c,t,owner.subject,
            item.approvalId,{approve:true,expectedActionHash:item.actionHash}));
          const claim=()=>withTenant(pool,tenantA,(c,t)=>claimRun(c,t,device.deviceId));
          await approve(next);
          assert.equal((await claim()).run,null);
          await approve(first);
          const current=(await claim()).run;
          assert.equal(current.id,first.runId);
          const finish=(r,ok)=>withTenant(pool,tenantA,(c,t)=>finishRun(c,t,device.deviceId,r.id,
            {leaseToken:r.leaseToken,ok,result:{message:"done"},error:ok?undefined:"test failure"}));
          await finish(current,success);
          const following=(await claim()).run;
          if(success){
            assert.equal(following.id,next.runId);
            await finish(following,true);
          }else{
            assert.equal(following,null);
            assert.equal((await withIdentity(pool,owner,c=>runDetail(c,next.runId))).status,"cancelled");
          }
        }
        const pending=await withIdentity(pool,owner,(c,t)=>
          createRun(c,t,owner.subject,payload,randomUUID()+"_pending"));
        assert.equal((await withIdentity(pool,owner,(c,t)=>
          cancelRun(c,t,owner.subject,pending.runId))).status,"cancelled");
        const interrupted=await withIdentity(pool,owner,(c,t)=>
          createRun(c,t,owner.subject,payload,randomUUID()+"_recover"));
        await withIdentity(pool,owner,(c,t)=>decideApproval(c,t,owner.subject,
          interrupted.approvalId,{approve:true,
            expectedActionHash:interrupted.actionHash}));
        const claimedInterrupted=await withTenant(pool,tenantA,(c,t)=>
          claimRun(c,t,device.deviceId));
        assert.equal(claimedInterrupted.run.id,interrupted.runId);
        await withTenant(pool,tenantA,c=>c.query(
          "UPDATE runs SET lease_expires_at=now()-interval '1 minute' WHERE id=$1",
          [interrupted.runId]));
        assert.equal((await withTenant(pool,tenantA,(c,t)=>checkWorkspaceHealth(c,t))).enabled,false);
        await withIdentity(pool,owner,(c,t)=>setAssistantMonitor(c,t,owner,{failureAlerts:true,healthAlerts:true}));
        await withTenant(pool,tenantA,c=>c.query("UPDATE devices SET last_seen_at=now()-interval '3 minutes' WHERE id=$1",[device.deviceId]));
        const health=await withTenant(pool,tenantA,(c,t)=>checkWorkspaceHealth(c,t));
        assert.deepEqual(health,{enabled:true,notify:true,offlineWorkers:1,interruptedRuns:1});
        assert.equal((await withTenant(pool,tenantA,(c,t)=>checkWorkspaceHealth(c,t))).notify,false);
        assert.equal((await withTenant(pool,tenantB,(c,t)=>checkWorkspaceHealth(c,t))).enabled,false);
        assert.equal((await withIdentity(pool,owner,assistantMonitor)).interruptedRuns,1);
        assert.equal((await withIdentity(pool,owner,c=>runDetail(c,interrupted.runId))).status,"needs_recovery");
        await withTenant(pool,tenantA,c=>heartbeat(c,device.deviceId));
        const halted=await withTenant(pool,tenantA,(c,t)=>
          claimRun(c,t,device.deviceId));
        assert.equal(halted.reason,"needs_recovery");
        assert.equal(halted.run,null);
        await assert.rejects(()=>withIdentity(pool,owner,(c,t)=>
          resolveInterruptedRun(c,t,owner.subject,interrupted.runId,
            {confirm:"REPLAY_AUTOMATICALLY"})),/confirmation required/);
        const recovered=await withIdentity(pool,owner,(c,t)=>
          resolveInterruptedRun(c,t,owner.subject,interrupted.runId,
            {confirm:"MARK_INTERRUPTED_RUN_FAILED"}));
        assert.deepEqual(recovered,{runId:interrupted.runId,
          status:"failed",replayed:false});
        const staleNonce="expired-"+randomUUID();
        await admin.query(
          "INSERT INTO device_replay_nonces(device_id,nonce,expires_at) VALUES($1,$2,now()-interval '1 minute')",
          [device.deviceId,staleNonce]);
        const stalePair=await startEnrollment(pool,{
          name:"Expired test pairing",publicKeyPem:keys.publicKeyPem,
        },sha256("expired-source-"+randomUUID()));
        await admin.query(
          "UPDATE pending_devices SET expires_at=now()-interval '1 minute' WHERE token_hash=$1",
          [sha256(stalePair.pairingToken)]);
        const pruned=await pruneEphemeralAuthenticationData(pool);
        assert.ok(pruned.expiredNonces>=1);
        assert.ok(pruned.expiredEnrollmentRequests>=1);
        const retained=await admin.query(
          "SELECT count(*)::int AS count FROM device_replay_nonces WHERE nonce=$1",
          [staleNonce]);
        assert.equal(retained.rows[0].count,0);
        const direct=await pool.query("SELECT count(*)::int AS count FROM runs");
        assert.equal(direct.rows[0].count,0,
          "FORCE RLS without a scoped transaction denies all tenant runs");
        const pendingOnRevoke=await withIdentity(pool,owner,(c,t)=>
          createRun(c,t,owner.subject,payload,randomUUID()+"_revoke"));
        const auditsBefore=await withIdentity(pool,owner,c=>listAuditEvents(c));
        assert.ok(auditsBefore.some(x=>x.action==="run.requested"));
        assert.equal((await withIdentity(pool,stranger,c=>listAuditEvents(c)))
          .some(x=>x.target_id===pendingOnRevoke.runId),false);
        await withIdentity(pool,owner,(c,t)=>revokeDevice(
          c,t,owner.subject,device.deviceId));
        assert.equal((await withIdentity(pool,owner,c=>
          runDetail(c,pendingOnRevoke.runId))).status,"cancelled");
        assert.ok(!(await withIdentity(pool,owner,c=>listApprovals(c)))
          .some(x=>x.run_id===pendingOnRevoke.runId));
        const replay=deviceHeaders(keys.privateKeyPem,{
          deviceId:device.deviceId,method:"POST",path:"/v1/device/heartbeat",
          rawBody:Buffer.from("{}"),
        });
        await assert.rejects(()=>verifyDeviceHeaders(pool,{
          headers:replay,method:"POST",path:"/v1/device/heartbeat",
          rawBody:Buffer.from("{}"),
        }),/Device authentication failed/);
        await assert.rejects(()=>withIdentity(pool,owner,(c,t)=>
          deleteOwnAccount(c,t,owner.subject,{
            confirmation:"DELETE",acknowledgeLocalData:true,
          })),/typed confirmation/);
        assert.equal((await withIdentity(pool,owner,(c,t)=>
          deleteOwnAccount(c,t,owner.subject,{
            confirmation:"DELETE_MY_OAGENT_WORKSPACE",
            acknowledgeLocalData:true,
          }))).deleted,true);
        assert.equal((await admin.query(
          "SELECT count(*)::int AS n FROM identities WHERE tenant_id=$1",
          [tenantA])).rows[0].n,0);
        assert.equal((await admin.query(
          "SELECT count(*)::int AS n FROM device_auth_keys WHERE device_id=$1",
          [device.deviceId])).rows[0].n,0);
        assert.equal((await withIdentity(pool,stranger,(_c,t)=>t)),tenantB);
        assert.notEqual((await withIdentity(pool,owner,(_c,t)=>t)),tenantA);
      }finally{await pool.end();}
    }finally{await admin.end();}
});
