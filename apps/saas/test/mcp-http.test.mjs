import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {createMcp} from "../src/mcp.mjs";

test("official MCP v2 Streamable HTTP exposes real scoped tools and never an approval bypass",
  {timeout:15000},async()=>{
  const pool={connect:async()=>{throw Error("Read-only protocol enumeration should not query tenant database");}};
  const handler=createMcp({pool,config:{issuer:"https://issuer.example/",publicOrigin:"https://app.example"}});
  async function request(method,params={},scope="oagent-read"){
    const raw={jsonrpc:"2.0",id:1,method,params};
    const result=await handler.fetch(new Request("https://app.example/mcp",{
      method:"POST",headers:{
        "content-type":"application/json","accept":"application/json, text/event-stream",
        "mcp-protocol-version":"2025-11-25",
      },body:JSON.stringify(raw),
    }),{authInfo:{token:"verified-test-identity",clientId:"user-A",scopes:[scope]}});
    return {status:result.status,body:await result.text()};
  }
  try{
    const init=await request("initialize",{
      protocolVersion:"2025-11-25",
      capabilities:{},clientInfo:{name:"oagent-test-client",version:"1.0"},
    });
    assert.equal(init.status,200,init.body);
    assert.match(init.body,/o-agent/);
    const tools=await request("tools/list");
    assert.equal(tools.status,200,tools.body);
    for(const name of ["oagent_list_runs","oagent_list_approvals",
      "oagent_get_run","oagent_request_run","oagent_list_devices",
      "oagent_list_sessions","oagent_list_run_events"]){
      assert.match(tools.body,new RegExp(name));
    }
    assert.doesNotMatch(tools.body,/oagent_approve|arbitrary_shell|steal_session/);
    const denied=await request("tools/call",{name:"oagent_request_run",
      arguments:{deviceId:randomUUID(),kind:"workspace_inventory",
        mode:"read_only",prompt:"Inspect",cwd:""}},"oagent-read");
    assert.equal(denied.status,200,denied.body);
    assert.match(denied.body,/Write scope required/);
    assert.match(denied.body,/"isError":true/);
  }finally{await handler.close();}
});

test("MCP session discovery returns real routing metadata without transcript or revoked devices",
  {timeout:15000},async()=>{
  const deviceId=randomUUID(),revokedId=randomUUID(),tenantId=randomUUID();
  const now=new Date().toISOString();
  const client={release(){},async query(sql){
    if(sql.includes("SELECT tenant_id FROM identities"))return {rows:[{tenant_id:tenantId}]};
    if(sql.includes("SELECT role FROM tenant_members"))return {rows:[{role:"owner"}]};
    if(sql.includes("FROM devices ORDER BY"))return {rows:[
      {id:deviceId,name:"PC",capabilities:["codex_cli_turn","claude_agent_turn"],workspace_root:"/project",last_seen_at:now},
      {id:revokedId,name:"Revoked",revoked_at:now,capabilities:["codex_cli_turn"],last_seen_at:now},
    ]};
    if(sql.includes("FROM codex_sessions s"))return {rows:[
      {deviceId,sessionId:"codex-test-123",cwd:"/project",sourceKind:"cli",updatedAt:now,syncedAt:now,messages:[{text:"TRANSCRIPT_SECRET"}],preview:"SECRET_PREVIEW"},
      {deviceId:revokedId,sessionId:"revoked-test-123",cwd:"/project",syncedAt:now},
    ]};
    if(sql.includes("FROM runs r JOIN devices d"))return {rows:[
      {deviceId,sessionId:"claude-test-123",kind:"claude_agent_turn",cwd:"/project",updatedAt:now,lastPrompt:"SECRET_PROMPT"},
    ]};
    return {rows:[]};
  }};
  const handler=createMcp({pool:{connect:async()=>client},config:{issuer:"https://issuer.example/",publicOrigin:"https://app.example"}});
  try{
    const response=await handler.fetch(new Request("https://app.example/mcp",{
      method:"POST",headers:{"content-type":"application/json","accept":"application/json, text/event-stream","mcp-protocol-version":"2025-11-25"},
      body:JSON.stringify({jsonrpc:"2.0",id:2,method:"tools/call",params:{name:"oagent_list_sessions",arguments:{}}}),
    }),{authInfo:{token:"verified",clientId:"owner-A",scopes:["oagent-read"]}});
    const result=await response.text();
    assert.equal(response.status,200,result);
    assert.match(result,/codex-test-123/);
    assert.match(result,/claude-test-123/);
    assert.doesNotMatch(result,/revoked-test-123|TRANSCRIPT_SECRET|SECRET_PREVIEW|SECRET_PROMPT/);
  }finally{await handler.close();}
});
