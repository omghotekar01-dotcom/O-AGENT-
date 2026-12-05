import test from "node:test";
import assert from "node:assert/strict";
import {validateAssistantPlan,createAssistantPlan} from "../src/assistant-orchestration.mjs";
const step={deviceId:"11111111-1111-4111-8111-111111111111",kind:"claude_agent_turn",
  cwd:"/project",prompt:"Review the project",mode:"read_only"};
const plan={requestId:"0123456789abcdef",steps:[step,{...step,kind:"copilot_sdk_turn"}]};
test("plan enforces a bounded distinct read-only target list",()=>{
  assert.equal(validateAssistantPlan(plan).steps.length,2);
  assert.throws(()=>validateAssistantPlan({...plan,steps:[step,step]}),/distinct/);
  assert.throws(()=>validateAssistantPlan({...plan,steps:[step,{...step,mode:"workspace_write"}]}),/read-only/);
  assert.throws(()=>validateAssistantPlan({...plan,steps:[step,{...step,kind:"codex_cli_turn"}]}),/supported/);
});
test("all steps use separate deterministic request keys and never auto approve",async()=>{
  const calls=[];
  const create=async(_c,_t,_s,step,key,options)=>{calls.push({step,key,options});return {runId:key,status:"waiting_for_approval"};};
  const db={query:async()=>({rows:[]})};
  const identity={issuer:"test",subject:"owner"};
  const first=await createAssistantPlan(db,"tenant",identity,plan,{create});
  const second=await createAssistantPlan(db,"tenant",identity,plan,{create});
  assert.deepEqual(first,second);
  assert.equal(first.requiresIndependentApprovals,true);
  assert.equal(calls.every(c=>c.options.ownerInitiated===false),true);
  assert.notEqual(calls[0].key,calls[1].key);
});
