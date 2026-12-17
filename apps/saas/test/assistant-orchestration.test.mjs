import test from "node:test";
import assert from "node:assert/strict";
import {validateAssistantPlan,createAssistantPlan,assistantPlanState} from "../src/assistant-orchestration.mjs";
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
  const create=async(_c,_t,_s,step,key,options)=>{calls.push({step,key,options});return {runId:"11111111-1111-4111-8111-11111111111"+calls.length,status:"waiting_for_approval"};};
  let record;
  const db={query:async(sql,args)=>{
    if(sql.startsWith("SELECT id,plan_hash"))return {rows:record?[record]:[]};
    if(sql.startsWith("INSERT INTO assistant_plans"))record={id:args[0],plan_hash:args[5],run_ids:args[6]};
    if(sql.startsWith("SELECT id,device_id,kind,mode"))return {rows:[{id:args[0],status:"waiting_for_approval"}]};
    return {rows:[]};
  }};
  const identity={issuer:"test",subject:"owner"};
  const first=await createAssistantPlan(db,"tenant",identity,plan,{create});
  const second=await createAssistantPlan(db,"tenant",identity,plan,{create});
  assert.equal(first.planId,second.planId);
  assert.equal(second.reused,true);
  assert.equal(calls.length,2);
  assert.deepEqual(first.runs.map(r=>r.runId),second.runs.map(r=>r.runId));
  await assert.rejects(()=>createAssistantPlan(db,"tenant",identity,{...plan,steps:[{...step,prompt:"changed"},plan.steps[1]]},{create}),/changed steps/);
  assert.equal(first.requiresIndependentApprovals,true);
  assert.equal(calls.every(c=>c.options.ownerInitiated===false),true);
  assert.notEqual(calls[0].key,calls[1].key);
});

test("durable plans summarize actual step states, including partial failure and approvals",()=>{
  const state=(...statuses)=>assistantPlanState(statuses.map(status=>({status})));
  assert.equal(state("completed","completed"),"completed");
  assert.equal(state("completed","failed"),"failed");
  assert.equal(state("running","waiting_for_approval"),"approval_required");
  assert.equal(state("completed","needs_recovery"),"needs_recovery");
  assert.equal(state("completed","running"),"active");
});

test("ordered scheduling is opt-in and cannot be silently downgraded",()=>{
  assert.equal(validateAssistantPlan(plan).execution,"parallel");
  assert.equal(validateAssistantPlan({...plan,execution:"sequential"}).execution,"sequential");
  assert.throws(()=>validateAssistantPlan({...plan,execution:"unknown"}),/execution/);
});
