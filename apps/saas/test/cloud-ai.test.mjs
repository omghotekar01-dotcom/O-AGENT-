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

import {checkCloud} from "../src/check-cloud.mjs";
test("deployment check tests metadata only and rejects mismatched native login",async()=>{
  const publicOrigin="https://app.example.org",issuer=publicOrigin+"/auth/realms/oagent";
  const webAuth={authorizationEndpoint:issuer+"/protocol/openid-connect/auth",
    tokenEndpoint:issuer+"/protocol/openid-connect/token"};
  const config={publicOrigin,issuer,webAuth,jwksUrl:issuer+"/certs",requireVerifiedEmail:true,
    audience:"oagent-api",clientIds:["oagent-mobile"],cloud:cloudConfig({
      OAGENT_AI_OPENAI_MODEL:"test",OAGENT_AI_OPENAI_KEY:"example-api-key"})};
  const pool={query:async sql=>sql.includes("pg_roles")?{rowCount:1,rows:[{}]}:
    sql.includes("relrowsecurity")?{rowCount:15,rows:[{relrowsecurity:true,relforcerowsecurity:true}]}:{rowCount:0}};
  const fetcher=async(url,opts)=>{
    assert.equal(opts.body,undefined);
    if(url.startsWith(issuer))return Response.json({issuer,authorization_endpoint:webAuth.authorizationEndpoint,
      token_endpoint:webAuth.tokenEndpoint,jwks_uri:config.jwksUrl});
    assert.equal(url,"https://api.openai.com/v1/models/test");
    return Response.json({id:"test"});
  };
  const checks=await checkCloud(config,pool,fetcher);
  assert.equal(checks[0].managedLookup,"passed");
  assert.ok(!JSON.stringify(checks).includes("example-api-key"));
  await assert.rejects(checkCloud({...config,audience:"other"},pool,fetcher),/sign-in/);
});
