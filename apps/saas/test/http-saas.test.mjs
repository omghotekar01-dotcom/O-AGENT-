import {cloudConfig} from "../src/cloud-ai.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {Pool} from "pg";
import {migrate} from "../src/store.mjs";
import {readMcpResponse} from "./mcp-response.mjs";
import {makeSaasServer} from "../src/server.mjs";
import {generateDeviceKeys,deviceHeaders} from "../src/device-crypto.mjs";

test("real HTTP + PostgreSQL: OIDC owner, exact fingerprint pairing, signed worker and native approvals",
  {timeout:45000,skip:!process.env.OAGENT_TEST_DATABASE_URL},async()=>{
  const admin=new Pool({connectionString:process.env.OAGENT_TEST_DATABASE_URL});
  let pool,app;
  try {
    await migrate(admin);
    await admin.query("DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='oagent_http_test') THEN CREATE ROLE oagent_http_test LOGIN PASSWORD 'only-ci-not-for-public' NOSUPERUSER NOBYPASSRLS; END IF; END $$");
    await admin.query("GRANT USAGE ON SCHEMA public TO oagent_http_test");
    await admin.query("GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO oagent_http_test");
    await admin.query("GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO oagent_http_test");
    const db=new URL(process.env.OAGENT_TEST_DATABASE_URL);
    db.username="oagent_http_test";db.password="only-ci-not-for-public";
    pool=new Pool({connectionString:db.href});
    const ownerId="owner-"+randomUUID(),otherId="another-"+randomUUID();
    const config={
      publicOrigin:"http://127.0.0.1",issuer:"https://auth.test/",jwksUrl:"https://auth.test/jwks",
      audience:"oagent-api",clientIds:["client-test"],webAuth:null,
    };
    const authenticate=async(header,scope)=>{
      const subject=header==="Bearer owner-user"?ownerId:
        header==="Bearer other-user"?otherId:null;
      if(!subject)throw Object.assign(Error("Not authenticated"),{status:401});
      return {issuer:config.issuer,subject,
        clientId:"client-test",scopes:new Set(["oagent-read","oagent-operate"]),
        expiresAt:Date.now()+60000};
    };
    const calls=[];
    const fetcher=async(url,options)=>{
      calls.push({url,options});
      return Response.json(options.method==="GET"?{id:"test"}:
        {output:[{type:"message",content:[{type:"output_text",text:"Cloud answer"}]}]});
    };
    app=makeSaasServer({config,pool,authenticate,fetcher});
    await new Promise(resolve=>app.server.listen(0,"127.0.0.1",resolve));
    config.publicOrigin="http://127.0.0.1:"+app.server.address().port;
    const url=config.publicOrigin,keys=generateDeviceKeys();
    async function request(path,{method="GET",token,body,headers={}}={}){
      const r=await fetch(url+path,{
        method,headers:{
          ...(token?{authorization:"Bearer "+token}:{}),
          ...(body!==undefined?{"content-type":"application/json"}:{}),...headers,
        },...(body!==undefined?{body:JSON.stringify(body)}:{}),
      });
      return {status:r.status,data:await (path==="/mcp"?readMcpResponse(r):r.json())};
    }
    async function mcp(name,args={},token="owner-user"){
      const r=await request("/mcp",{method:"POST",token,headers:{
        accept:"application/json, text/event-stream",
        "mcp-protocol-version":"2025-11-25",
      },body:{jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}}});
      assert.equal(r.status,200,JSON.stringify(r.data));
      const result=r.data.result;
      assert.ok(result&&!result.isError,JSON.stringify(r.data));
      return JSON.parse(result.content[0].text);
    }
    const health=await request("/health/ready");
    assert.equal(health.status,200);
    const missing=await request("/v1/devices");
    assert.equal(missing.status,401);
    const route="/v1/original-chats",ownerAccess={token:"owner-user"};
    assert.equal((await request(route)).status,401);
    const endpoint="/v1/cloud-ai/";
    const callAI=(action,body,token="owner-user")=>request(endpoint+action,{token,body,method:"POST"});
    assert.equal((await request(endpoint+"catalog",ownerAccess)).status,404);
    const personal="personal-test-key",included="managed-test-key";
    config.cloud=cloudConfig({OAGENT_AI_OPENAI_MODEL:"test",OAGENT_AI_OPENAI_KEY:included,
      OAGENT_AI_ENCRYPTION_KEY:"ab".repeat(32),OAGENT_AI_DAILY_LIMIT:"3"});
    const catalog=async token=>(await request(endpoint+"catalog",{token})).data;
    assert.equal((await request(endpoint+"catalog")).status,401);
    const first=await catalog("owner-user");
    assert.ok(first.providers[0].included&&!JSON.stringify(first).includes(included));
    const send={provider:"openai",prompt:"First",billing:"included"};
    const turn=await callAI("send",send);
    assert.equal(turn.data.answer,"Cloud answer",JSON.stringify(turn));
    assert.equal(calls[0].options.headers.authorization,"Bearer "+included);
    assert.equal((await callAI("send",send)).status,429);
    const chatId=turn.data.chatId;
    assert.equal((await callAI("send",{...send,chatId},"other-user")).status,404);
    const reset=()=>admin.query("UPDATE cloud_ai SET last_attempt=NULL WHERE subject=$1",[ownerId]);
    await reset();
    assert.equal((await callAI("connect",{provider:"openai",key:personal})).status,200);
    const stored=(await admin.query("SELECT secrets FROM cloud_ai WHERE subject=$1",[ownerId])).rows[0];
    assert.ok(stored.secrets.openai&&!JSON.stringify(stored).includes(personal));
    assert.equal((await catalog("other-user")).providers[0].personal,false);
    assert.equal((await catalog("owner-user")).providers[0].personal,true);
    const archive=await request("/v1/account/export",ownerAccess);
    assert.equal(archive.data.conversations[0].id,chatId);
    for(const secret of [stored.secrets.openai,personal,included])
      assert.ok(!JSON.stringify(archive.data).includes(secret));
    await reset();
    assert.equal((await callAI("send",send)).status,409);
    assert.equal((await callAI("send",{...send,chatId,billing:"personal"})).status,200);
    assert.equal(calls.at(-1).options.headers.authorization,"Bearer "+personal);
    assert.equal(JSON.parse(calls.at(-1).options.body).input.length,3);
    assert.equal((await request(route+"/"+chatId,ownerAccess)).data.messages.length,4);
    await reset();
    assert.equal((await callAI("send",{...send,billing:"personal"})).status,429);
    assert.equal((await callAI("disconnect",{provider:"openai"})).status,200);
    assert.equal((await catalog("owner-user")).providers[0].personal,false);
    assert.equal((await request(route+"/"+chatId,{...ownerAccess,method:"DELETE"})).status,200);
    delete config.cloud;
    const record={id:"example",provider:"Claude",project:"Private",title:"Notes",
      messages:[{role:"assistant",text:"Résumé नमस्कार"}]};
    const imported=await request(route,{...ownerAccess,method:"POST",body:{chats:[record]}});
    assert.equal(imported.data.saved,1);
    const index=(await request(route,ownerAccess)).data.chats;
    assert.equal(index.length,1);
    assert.equal(index[0].messages,undefined);
    assert.deepEqual((await request(route+"?after="+index[0].id,ownerAccess)).data.chats,[]);
    assert.equal((await request(route+"?after="+index[0].id+"&bad=1",ownerAccess)).status,400);
    const selected=route+"/"+index[0].id;
    assert.equal((await request(selected,{token:"other-user"})).status,404);
    assert.deepEqual((await request(selected,ownerAccess)).data.messages,record.messages);
    assert.equal((await request(selected,{...ownerAccess,method:"DELETE"})).status,200);
    assert.equal((await request(selected,ownerAccess)).status,404);
    const batch={provider:"Claude",conversationKey:"example",project:"Private",title:"Notes",
      eventId:"first",messages:record.messages};
    const receipt=await mcp("oagent_share_messages",batch);
    assert.equal(receipt.saved,1);
    assert.equal(receipt.messages,undefined);
    const share=body=>request(route+"/share",{...ownerAccess,method:"POST",body});
    const next={...batch,eventId:"second",messages:[{role:"user",text:"Follow up"}]};
    const results=await Promise.all([share(next),share(next)]);
    assert.deepEqual(results.map(r=>r.data.saved).sort(),[0,1]);
    assert.equal((await share({...next,eventId:"first"})).status,409);
    assert.equal((await share({...next,messages:[{role:"system",text:"hidden"}]})).status,400);
    const shared=route+"/"+receipt.id;
    assert.equal((await request(shared,{token:"other-user"})).status,404);
    assert.deepEqual((await request(shared,ownerAccess)).data.messages.map(m=>m.text),["Résumé नमस्कार","Follow up"]);
    assert.equal((await request(shared,{...ownerAccess,method:"DELETE"})).status,200);
    for(let i=0;i<=5;i++){
      const chats=Array.from({length:i===5?1:100},(_,n)=>({...record,id:"page-"+(i*100+n)}));
      assert.equal((await request(route,{...ownerAccess,method:"POST",body:{chats}})).data.saved,chats.length);
    }
    const page1=(await request(route,ownerAccess)).data;
    assert.equal(page1.chats.length,500);
    const page2=(await request(route+"?after="+page1.next,ownerAccess)).data;
    assert.equal(page2.chats.length,1);
    assert.equal(page2.next,null);
    assert.equal(new Set([...page1.chats,...page2.chats].map(r=>r.id)).size,501);
    const metadata=await request("/.well-known/oauth-protected-resource");
    assert.equal(metadata.status,200);
    assert.equal(metadata.data.resource,url+"/mcp");
    const started=await request("/v1/devices/enrollments",{
      method:"POST",body:{name:"Isolated test worker",publicKeyPem:keys.publicKeyPem},
    });
    assert.equal(started.status,201,JSON.stringify(started.data));
    const pairingToken=started.data.pairingToken;
    const ownerView=await request("/v1/devices/enrollments/inspect",{
      method:"POST",token:"owner-user",body:{pairingToken},
    });
    assert.equal(ownerView.status,200);
    const fingerprint=ownerView.data.fingerprint;
    assert.match(fingerprint,/^[a-f0-9]{24}$/);
    const wrong=await request("/v1/devices/enrollments/approve",{
      method:"POST",token:"owner-user",
      body:{pairingToken,expectedFingerprint:"000000000000000000000000"},
    });
    assert.equal(wrong.status,409);
    const approved=await request("/v1/devices/enrollments/approve",{
      method:"POST",token:"owner-user",
      body:{pairingToken,expectedFingerprint:fingerprint},
    });
    assert.equal(approved.status,201);
    const deviceId=approved.data.deviceId;
    const idResult=await request("/v1/devices/enrollments/status",{
      method:"POST",body:{pairingToken},
    });
    assert.equal(idResult.data.deviceId,deviceId);
    const reused=await request("/v1/devices/enrollments/approve",{
      method:"POST",token:"owner-user",body:{pairingToken,expectedFingerprint:fingerprint},
    });
    assert.equal(reused.status,404);
    const strangerDevices=await request("/v1/devices",{token:"other-user"});
    assert.deepEqual(strangerDevices.data.devices,[]);
    const ownerAudit=await request("/v1/audit",{token:"owner-user"});
    assert.equal(ownerAudit.status,200);
    assert.ok(ownerAudit.data.events.some(x=>x.action==="device.enrolled"));
    assert.ok(ownerAudit.data.events.every(x=>!Object.hasOwn(x,"detail")));
    const otherAudit=await request("/v1/audit",{token:"other-user"});
    assert.equal(otherAudit.status,200);
    assert.deepEqual(otherAudit.data.events,[]);
    assert.equal((await request("/v1/audit")).status,401);
    async function signed(path,body,method="POST"){
      const raw=method==="GET"?Buffer.alloc(0):Buffer.from(JSON.stringify(body));
      const proof=deviceHeaders(keys.privateKeyPem,{
        deviceId,method,path,rawBody:raw,
      });
      const response=await fetch(url+path,{method,
        headers:{...proof,...(method==="POST"?{"content-type":"application/json"}:{})},
        ...(method==="POST"?{body:raw}:{})});
      return {status:response.status,data:await response.json()};
    }
    const sdkCaps={capabilities:["claude_agent_turn"],workspaceRoot:"/trusted/oagent/project"};
    await signed("/v1/device/capabilities",sdkCaps);
    const sdkRecord={kind:"claude_agent_turn",sessionId:"sdk-test-123",cwd:sdkCaps.workspaceRoot,
      title:"Saved history",messages:[{role:"assistant",text:"Original response"}]};
    const sdkUpload=await signed("/v1/device/sdk-sessions",{kinds:[sdkRecord.kind],sessions:[sdkRecord]});
    assert.equal(sdkUpload.status,200);
    const historyPath="/v1/provider-sessions/claude_agent_turn/sdk-test-123?deviceId="+deviceId;
    assert.equal((await request(historyPath+"&deviceId="+deviceId,ownerAccess)).status,400);
    assert.deepEqual((await request(historyPath,ownerAccess)).data.messages,sdkRecord.messages);
    assert.equal((await request(historyPath,{token:"other-user"})).status,404);
    await signed("/v1/device/capabilities",{...sdkCaps,resetHistory:true});
    assert.equal((await request(historyPath,ownerAccess)).status,404);
    const caps=await signed("/v1/device/capabilities",
      {capabilities:["workspace_inventory","codex_cli_turn"],workspaceRoot:"/trusted/oagent/project"});
    assert.equal(caps.status,200);
    assert.equal((await signed("/v1/device/heartbeat",{})).status,200);

    // Device-signature + OIDC + tenant-RLS session snapshots. The saved
    // conversation belongs to the enrolled laptop, never another tenant.
    const savedSession={sessionId:"codex-thread-12345",
      cwd:"/trusted/oagent/project/subproject",
      title:"Existing CLI task",preview:"Continue the work",
      sourceKind:"cli",updatedAt:"2026-11-15T04:00:00Z",
      messages:[{role:"user",text:"Please finish the existing task"},
        {role:"assistant",text:"Ready for the next approval"}]};
    assert.equal((await request("/v1/sessions")).status,401);
    const malicious=await signed("/v1/device/sessions",{
      sessions:[{...savedSession,cwd:"/private/another-company"}]});
    assert.equal(malicious.status,400,JSON.stringify(malicious.data));
    const unicodeSnapshot=Array.from({length:10},(_,i)=>({...savedSession,
      sessionId:"unicode-session-"+i,messages:Array.from({length:20},()=>({role:"user",text:"म".repeat(1400)}))}));
    assert.equal((await signed("/v1/device/sessions",{sessions:unicodeSnapshot})).status,200);
    const published=await signed("/v1/device/sessions",{
      sessions:[savedSession]});
    assert.equal(published.status,200,JSON.stringify(published.data));
    assert.equal(published.data.synced,1);
    const ownerSessions=await request("/v1/sessions",{token:"owner-user"});
    assert.equal(ownerSessions.status,200,JSON.stringify(ownerSessions.data));
    assert.equal(ownerSessions.data.sessions.length,1);
    assert.equal(ownerSessions.data.sessions[0].sessionId,savedSession.sessionId);
    assert.deepEqual(ownerSessions.data.sessions[0].messages,savedSession.messages);
    const otherSessions=await request("/v1/sessions",{token:"other-user"});
    assert.deepEqual(otherSessions.data.sessions,[]);
    const codexRequest={deviceId,kind:"codex_cli_turn",
      mode:"read_only",prompt:"Continue this exact verified thread",
      cwd:savedSession.cwd,sessionId:savedSession.sessionId};
    const forged=await request("/v1/runs",{
      method:"POST",token:"owner-user",
      headers:{"idempotency-key":randomUUID()},
      body:{...codexRequest,sessionId:"another-unguessable-thread-1234"},
    });
    assert.equal(forged.status,409,
      "A valid owner token cannot request an unverified provider session");
    const wrongFolder=await request("/v1/runs",{
      method:"POST",token:"owner-user",
      headers:{"idempotency-key":randomUUID()},
      body:{...codexRequest,cwd:"/trusted/oagent/project/other"},
    });
    assert.equal(wrongFolder.status,409,
      "An exact saved Codex thread cannot be redirected to another subfolder");
    const expired=await admin.query(
      "UPDATE codex_sessions SET synced_at=now()-interval '10 minutes' WHERE session_id=$1",
      [savedSession.sessionId]);
    assert.equal(expired.rowCount,1);
    const stale=await request("/v1/runs",{
      method:"POST",token:"owner-user",
      headers:{"idempotency-key":randomUUID()},body:codexRequest,
    });
    assert.equal(stale.status,409,"Stale saved-session snapshots cannot execute");
    assert.equal((await signed("/v1/device/sessions",{
      sessions:[savedSession]})).status,200);
    // A workspace-writing Codex run still needs its separate approval.
    // Owner read-only sends are covered by read-only-owner-turn.test.mjs.
    const realCodex=await request("/v1/runs",{
      method:"POST",token:"owner-user",
      headers:{"idempotency-key":randomUUID()},
      body:{...codexRequest,mode:"workspace_write"},
    });
    assert.equal(realCodex.status,201,JSON.stringify(realCodex.data));
    assert.equal(realCodex.data.status,"waiting_for_approval");
    assert.equal((await signed("/v1/device/claim",{})).data.run,null,
      "Even a verified Codex session cannot execute before phone approval");
    const deniedCodex=await request(
      "/v1/approvals/"+realCodex.data.approvalId+"/decision",{
      method:"POST",token:"owner-user",body:{
        approve:false,expectedActionHash:realCodex.data.actionHash},
    });
    assert.equal(deniedCodex.status,200);

    const codexHealth=await signed("/v1/device/codex-health",{status:"available"});
    assert.equal(codexHealth.status,200);
    assert.equal(codexHealth.data.status,"available");
    assert.equal((await signed("/v1/device/codex-health",
      {status:"inject_backend_secrets"})).status,400);
    const ownerDevices=await request("/v1/devices",{token:"owner-user"});
    assert.equal(ownerDevices.data.devices[0].codex_session_health,"available");
    assert.ok(ownerDevices.data.devices[0].codex_last_checked_at);
    const foreignDevices=await request("/v1/devices",{token:"other-user"});
    assert.deepEqual(foreignDevices.data.devices,[]);

    const unavailable=await request("/v1/runs",{
      method:"POST",token:"other-user",headers:{"idempotency-key":randomUUID()},
      body:{deviceId,kind:"workspace_inventory",mode:"read_only"},
    });
    assert.equal(unavailable.status,409);
    // The same MCP request must appear in the mobile/web approval inbox,
    // execute only after the exact owner decision, and return to MCP.
    const workspaceId=(await request("/v1/me",{token:"owner-user"})).data.tenantId;
    const args={workspaceId,deviceId,kind:"workspace_inventory",mode:"read_only",requestId:randomUUID()};
    const created=await mcp("oagent_request_run",args);
    const requested={data:created};
    assert.equal(created.status,"waiting_for_approval");
    assert.equal((await mcp("oagent_request_run",args)).runId,created.runId);
    const inbox=await request("/v1/approvals",{token:"owner-user",headers:{"x-oagent-workspace":workspaceId}});
    assert.ok(inbox.data.approvals.some(a=>a.id===created.approvalId&&a.run_id===created.runId));
    const receiptArgs={workspaceId,runId:created.runId,approvalId:created.approvalId};
    assert.equal((await mcp("oagent_get_approval_receipt",receiptArgs)).decision,"pending");
    const approvalId=requested.data.approvalId;
    assert.equal((await signed("/v1/device/claim",{})).data.run,null,
      "No execution before exact owner approval");
    const decision=await request("/v1/approvals/"+approvalId+"/decision",{
      method:"POST",token:"owner-user",body:{approve:true,
        expectedActionHash:requested.data.actionHash},
    });
    assert.equal(decision.status,200,JSON.stringify(decision.data));
    assert.equal((await mcp("oagent_get_approval_receipt",receiptArgs)).decision,"approved");
    const repeat=await request("/v1/approvals/"+approvalId+"/decision",{
      method:"POST",token:"owner-user",body:{approve:true,
        expectedActionHash:requested.data.actionHash},
    });
    assert.equal(repeat.status,409);
    const claimed=await signed("/v1/device/claim",{});
    assert.equal(claimed.status,200);
    assert.equal(claimed.data.run.id,requested.data.runId);
    const events=await signed("/v1/device/runs/"+requested.data.runId+"/events",{
      leaseToken:claimed.data.run.leaseToken,kind:"status",text:"Workspace ready",
    });
    assert.equal(events.status,201);
    const history=await request("/v1/runs/"+requested.data.runId+"/events?after=0",
      {token:"owner-user"});
    assert.equal(history.status,200);
    assert.equal(history.data.events[0].text,"Workspace ready");
    const otherHistory=await request("/v1/runs/"+requested.data.runId+"/events?after=0",
      {token:"other-user"});
    assert.equal(otherHistory.status,404);
    const done=await signed("/v1/device/runs/"+requested.data.runId+"/complete",{
      leaseToken:claimed.data.run.leaseToken,ok:true,result:{verified:true},
    });
    assert.equal(done.status,200);
    const actual=await request("/v1/runs/"+requested.data.runId,{token:"owner-user"});
    assert.equal(actual.data.status,"completed");
    assert.deepEqual(actual.data.result,{verified:true});
    assert.deepEqual((await mcp("oagent_get_run",{workspaceId,runId:created.runId})).result,actual.data.result);
    assert.equal((await mcp("oagent_list_run_events",{workspaceId,runId:created.runId})).events[0].text,"Workspace ready");
    assert.equal((await mcp("oagent_get_approval_receipt",receiptArgs)).runStatus,"completed");
    const revoked=await request("/v1/devices/"+deviceId+"/revoke",{
      method:"POST",token:"owner-user",body:{},
    });
    assert.equal(revoked.status,200);
    assert.equal((await signed("/v1/device/heartbeat",{})).status,401);
    assert.equal((await request("/v1/account/delete",{
      method:"POST",token:"owner-user",body:{confirmation:"DELETE"},
    })).status,400);
    const erased=await request("/v1/account/delete",{
      method:"POST",token:"owner-user",
      body:{confirmation:"DELETE_MY_OAGENT_WORKSPACE",
        acknowledgeLocalData:true},
    });
    assert.equal(erased.status,200);
    assert.equal(erased.data.deleted,true);
    assert.equal(erased.data.providerAccountsDeleted,false);
    assert.equal(erased.data.localFilesDeleted,false);
    const remaining=await request("/v1/audit",{token:"owner-user"});
    assert.deepEqual(remaining.data.events,[]);
    const otherStill=await request("/v1/me",{token:"other-user"});
    assert.equal(otherStill.status,200);
  }finally{
    if(app)await app.close();
    if(pool)await pool.end();
    await admin.end();
  }
});
