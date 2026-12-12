import test from "node:test";
import assert from "node:assert/strict";
import {preflight} from "../scripts/preflight.mjs";
import {providerEnvironment} from "../apps/saas-worker/src/quickstart.mjs";

test("preflight reports all missing requirements without command output",()=>{
  const messages=[];
  assert.throws(()=>preflight({exists:()=>false,disk:()=>({bavail:0,bsize:4096}),
    run:()=>{throw Error("private-output");},print:m=>messages.push(m)}),err=>{
    assert.match(err.message,/compose.yaml/);
    assert.match(err.message,/Free space/);
    assert.match(err.message,/Docker Desktop/);
    assert.match(err.message,/Tailscale/);
    assert.doesNotMatch(err.message+messages,/private-output/);
    return true;
  });
});

test("running Tailscale and installed Compose pass without disclosing DNS",()=>{
  const messages=[];
  preflight({run:cmd=>cmd==="tailscale"?JSON.stringify({BackendState:"Running",
    Self:{DNSName:"hidden.ts.net."}}):"",print:m=>messages.push(m)});
  assert.match(messages.join(" "),/PASS/);
  assert.doesNotMatch(messages.join(" "),/hidden/);
});

test("provider startup checks enabled exports independently and keeps operator consent unchanged",async()=>{
  const env={OAGENT_ENABLE_CLAUDE_AGENT_SDK:"1",OAGENT_ENABLE_COPILOT_SDK:"1",
    OAGENT_ENABLE_SDK_DISCOVERY:"1"};
  const messages=[];
  const result=await providerEnvironment(env,name=>{
    if(name.includes("claude"))throw Error("secret");
    return {CopilotClient:class {}};
  },m=>messages.push(m));
  assert.equal(result.OAGENT_ENABLE_CLAUDE_AGENT_SDK,"0");
  assert.equal(result.OAGENT_ENABLE_COPILOT_SDK,"1");
  assert.equal(result.OAGENT_ENABLE_SDK_DISCOVERY,"1");
  assert.equal(env.OAGENT_ENABLE_CLAUDE_AGENT_SDK,"1");
  assert.doesNotMatch(messages.join(" "),/secret/);
  const disabled=await providerEnvironment({OAGENT_ENABLE_SDK_DISCOVERY:"1"},
    ()=>assert.fail("disabled SDK loaded"),()=>{});
  assert.equal(disabled.OAGENT_ENABLE_SDK_DISCOVERY,"0");
});
