import test from "node:test";
import assert from "node:assert/strict";
import {cloudConfig,providerCall} from "../src/cloud-ai.mjs";

test("cloud services fail closed and credentials never go into a URL",async()=>{
  assert.deepEqual(cloudConfig({}).providers,{});
  assert.throws(()=>cloudConfig({OAGENT_AI_OPENAI_MODEL:"test"}));
  assert.throws(()=>cloudConfig({OAGENT_AI_ENCRYPTION_KEY:"password"}));
  assert.throws(()=>cloudConfig({OAGENT_AI_GEMINI_MODEL:"../x",OAGENT_AI_GEMINI_KEY:"test-key-123456"}));
  const key="example-credential";
  for(const [name,host,body] of [
    ["openai","api.openai.com",{output:[{type:"message",content:[{type:"output_text",text:"reply"}]}]}],
    ["anthropic","api.anthropic.com",{content:[{type:"text",text:"reply"}]}],
    ["gemini","generativelanguage.googleapis.com",{candidates:[{content:{parts:[{thought:true,text:"omit"},{text:"reply"}]}}]}],
  ]){
    const fetcher=async(url,options)=>{
      assert.equal(new URL(url).host,host);
      assert.ok(!url.includes(key)&&!options.body.includes(key));
      assert.equal(options.redirect,"error");
      assert.ok(JSON.stringify(options.headers).includes(key));
      return Response.json(body);
    };
    assert.equal(await providerCall(fetcher,name,"model",key,[{role:"user",content:"hello"}]),"reply");
    await assert.rejects(providerCall(async()=>Response.json({error:key},{status:401}),name,"model",key),
      e=>e.status===502&&!e.message.includes(key));
  }
});
