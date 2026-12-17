import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";

const source=readFileSync(new URL("../public/app.js",import.meta.url),"utf8");
const home="11111111-1111-4111-8111-111111111111";
const team="22222222-2222-4222-8222-222222222222";
// Run the actual production function bodies against a deterministic DOM and
// HTTP harness. Delayed requests deliberately complete out of order.
function section(start,end){
  const a=source.indexOf(start),b=source.indexOf(end,a+start.length);
  assert.ok(a>=0&&b>a, "Missing web source section: "+start);
  return source.slice(a,b);
}
function harness(){
  const nodes=new Map(),requests=[],notices=[];
  const node=id=>{
    if(!nodes.has(id))nodes.set(id,{disabled:false,hidden:false,value:"",textContent:"",dataset:{},replaceChildren(){},append(){}});
    return nodes.get(id);
  };
  const context=vm.createContext({
    $:node,Date,Promise,Error,Array,
    Option:function(label,value){this.label=label;this.value=value;},
    create(tag,text){return {tag,text,append(){}};},
    document:{hidden:false},navigator:{},
    sessionStorage:{setItem(){},removeItem(){}},
    render(){},renderTeam(){},pillConnection(){},
    empty(el,message){el.textContent=message;},
    notice(message){notices.push(message);},
    showAuth(connected){node("app").hidden=!connected;},
    fetch(path,options){return new Promise(resolve=>requests.push({path,options,resolve}));},
    home,team
  });
  vm.runInContext(`
    const NONE=Object.freeze([]);
    const WORKSPACE_ID=/^[0-9a-f-]{36}$/i;
    let accessToken="old-token",expiresAt=Date.now()+60000,refreshing=false,scopeGeneration=0;
    let workspaceId=home, review=null;
    let state={tenantId:home,role:"owner",workspaces:[{tenant_id:home},{tenant_id:team}],devices:[{id:"old"}],runs:[],approvals:[],audit:[],members:[],billing:null};
    function loggedIn(){return !!accessToken&&expiresAt>Date.now()+5000;}
    `+section("function captureScope()","function pillConnection(")
      +section("function switchWorkspace(","function renderTeam(")
      +section("async function refresh()","function b64ToBytes("),context);
  const run=code=>vm.runInContext(code,context);
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  const reply=(request,data,status=200)=>request.resolve({status,ok:status>=200&&status<300,json:async()=>data});
  return {run,requests,node,reply,flush,notices};
}
test("workspace switch clears old state and late refresh cannot replace new workspace",async()=>{
  const h=harness();
  const old=h.run("refresh()");
  h.reply(h.requests[0],{tenantId:home,role:"owner"});
  await h.flush();
  const oldBatch=h.requests.slice(1);
  assert.equal(oldBatch.length,7);
  h.run("switchWorkspace(team)");
  assert.equal(h.run("state.devices.length"),0);
  assert.equal(h.run("state.role"),"viewer");
  assert.equal(h.node("statDevices").textContent,"—");
  const me=h.requests.at(-1);
  assert.equal(me.options.headers["x-oagent-workspace"],team);
  h.reply(me,{tenantId:team,role:"viewer"});
  await h.flush();
  const current=h.requests.slice(9);
  assert.equal(current.length,4);
  for(const req of current){
    assert.equal(req.options.headers["x-oagent-workspace"],team);
    h.reply(req,req.path==="/v1/devices"?{devices:[{id:"new"}]}:{});
  }
  await h.flush();
  for(const req of oldBatch)h.reply(req,{devices:[{id:"stale"}]});
  await old;
  assert.equal(h.run("state.tenantId"),team);
  assert.equal(h.run("state.devices[0].id"),"new");
});
test("stale unauthorized response does not sign out a newly selected workspace",async()=>{
  const h=harness();
  const old=h.run("refresh()");
  h.run("switchWorkspace(team)");
  h.reply(h.requests[0],{},401);
  await old;
  assert.equal(h.run("accessToken"),"old-token");
  assert.equal(h.run("refreshing"),true);
  assert.equal(h.node("refresh").disabled,true);
  h.reply(h.requests[1],{tenantId:team,role:"viewer"});
  await h.flush();
  for(const req of h.requests.slice(2))h.reply(req,{});
  await h.flush();
  assert.equal(h.run("state.tenantId"),team);
});
test("sign out invalidates delayed responses and clears previous data",async()=>{
  const h=harness();
  const old=h.run("refresh()");
  h.run("disconnect()");
  h.reply(h.requests[0],{tenantId:home,role:"owner"});
  await old;
  assert.equal(h.run("accessToken"),null);
  assert.equal(h.run("state.devices.length"),0);
  assert.equal(h.run("state.workspaces.length"),0);
  assert.equal(h.node("app").hidden,true);
  assert.equal(h.requests.length,1);
});
test("current 401 clears identity and prevents stale data from resurfacing",async()=>{
  const h=harness();
  const old=h.run("refresh()");
  h.reply(h.requests[0],{},401);
  await old;
  assert.equal(h.run("accessToken"),null);
  assert.equal(h.run("state.role"),"viewer");
  assert.equal(h.run("state.devices.length"),0);
  assert.equal(h.node("app").hidden,true);
});

test("cloud chat uses the included service and drops late replies after logout",async()=>{
  const h=harness();
  h.node("cloudPanel").hidden=true;
  h.run("enableCloud(true)");
  h.reply(h.requests[0],{providers:[{id:"openai",model:"test",included:true}],dailyLimit:25});
  await h.flush();
  h.reply(h.requests[1],{chats:[]});
  await h.flush();
  assert.equal(h.node("cloudSend").disabled,false);
  h.node("cloudPrompt").value="Hello";
  const sent=h.node("cloudSend").onclick();
  assert.equal(h.requests[2].path,"/v1/cloud-ai/send");
  assert.deepEqual(JSON.parse(h.requests[2].options.body),{provider:"openai",prompt:"Hello",billing:"included",project:""});
  h.node("cloudKey").value="temporary";
  h.run("disconnect()");
  h.reply(h.requests[2],{chatId:"old",answer:"private"});
  await sent;
  assert.equal(h.node("cloudKey").value,"");
  assert.equal(h.node("cloudPrompt").value,"");
  assert.equal(h.node("cloudPanel").hidden,true);
  assert.equal(h.run("cloudChatId"),null);
});
