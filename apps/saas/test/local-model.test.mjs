import test from "node:test";
import assert from "node:assert/strict";
import {checkLocalModel,runLocalModel} from "../../saas-worker/src/local-model.mjs";
const model="llama3.2:3b";
const env={OAGENT_ENABLE_LOCAL_AI:"1",OLLAMA_NO_CLOUD:"1",OAGENT_LOCAL_MODEL:model};
const task={kind:"local_ai_turn",parameters:{mode:"read_only",prompt:"Explain a concept",sessionId:null}};
const tags={models:[{name:model,size:1000,digest:"a".repeat(64),details:{format:"gguf"}}]};
test("local AI uses only fixed loopback API and returns confirmed text",async()=>{
  const seen=[];
  const result=await runLocalModel(task,{env,fetchImpl:async(url,options)=>{
    seen.push(url);assert.equal(options.redirect,"error");
    if(url.endsWith("/tags"))return Response.json(tags);
    const payload=JSON.parse(options.body);
    assert.deepEqual(Object.keys(payload).sort(),["model","options","prompt","stream"]);
    assert.equal(payload.stream,false);
    return Response.json({model,done:true,response:"Real response",done_reason:"stop"});
  }});
  assert.deepEqual(seen,["http://127.0.0.1:11434/api/tags","http://127.0.0.1:11434/api/generate"]);
  assert.equal(result.providerStatus,"completed");
  assert.equal(result.response,"Real response");
});
test("disabled, cloud model, write or resumed task cannot issue any HTTP request",async()=>{
  const fetchImpl=async()=>assert.fail("HTTP must not be called");
  for(const invalid of [{...env,OLLAMA_NO_CLOUD:"0"},{...env,OAGENT_LOCAL_MODEL:"model:cloud"},{...env,OAGENT_LOCAL_MODEL:"https://bad.example"}])
    await assert.rejects(checkLocalModel({env:invalid,fetchImpl}),/configuration/);
  for(const parameters of [{...task.parameters,mode:"workspace_write"},{...task.parameters,sessionId:"old"}])
    await assert.rejects(runLocalModel({...task,parameters},{env,fetchImpl}),/read-only/);
});
test("uninstalled or remote model fails closed before prompt dispatch",async()=>{
  for(const response of [{models:[]},{models:[{...tags.models[0],remote_host:"https://example.com"}]}]){
    let calls=0;
    await assert.rejects(runLocalModel(task,{env,fetchImpl:async()=>{calls++;return Response.json(response);}}),/not installed/);
    assert.equal(calls,1);
  }
});
test("missing completion, malformed output and oversized body are not success",async()=>{
  for(const response of [()=>Response.json({model,done:false,response:"partial"}),()=>new Response("bad json"),()=>new Response("x".repeat(131073))]){
    await assert.rejects(runLocalModel(task,{env,fetchImpl:async(url)=>url.endsWith("/tags")?Response.json(tags):response()}),/invalid response|did not confirm/);
  }
});
test("local result preview is explicitly limited",async()=>{
  const result=await runLocalModel(task,{env,fetchImpl:async(url)=>url.endsWith("/tags")?Response.json(tags):Response.json({model,done:true,response:"x".repeat(5000)})});
  assert.equal(result.response.length,2400);
  assert.equal(result.truncated,true);
});
