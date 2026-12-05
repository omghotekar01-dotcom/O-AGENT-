import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {launchOneClick,prepareDocker,startExistingRemoteGateway,inspectRemoteServe} from "../scripts/one-click-pilot.mjs";

const file=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");

test("one double-click starts Docker, private server, native login, phone instructions, then worker",async()=>{
  const steps=[],messages=[];
  await launchOneClick({
    prepare:async()=>steps.push("docker"),
    start:async()=>{steps.push("server");return {ready:true}},
    register:async()=>{steps.push("oauth");return {created:true}},
    previousGateway:async()=>steps.push("previous-gateway"),
    mobile:async()=>steps.push("phone"),
    worker:async()=>steps.push("worker"),
    print:msg=>messages.push(msg),
  });
  assert.deepEqual(steps,["docker","server","oauth","previous-gateway","phone","worker"]);
  assert.ok(messages.some(s=>s.includes("Native phone login registered")));
  assert.ok(messages.some(s=>s.includes("fingerprint")));
});

test("a failing prerequisite never runs the server or trusted worker",async()=>{
  const steps=[];
  await assert.rejects(launchOneClick({
    prepare:async()=>{steps.push("docker");throw Error("Missing Docker");},
    start:async()=>{steps.push("server");return {ready:true}},
    worker:async()=>steps.push("worker"),
    print:()=>{},
  }),/Missing Docker/);
  assert.deepEqual(steps,["docker"]);
});

test("server failing readiness prevents native login and worker enrollment",async()=>{
  const steps=[];
  await assert.rejects(launchOneClick({
    prepare:async()=>{},
    start:async()=>({ready:false,checks:[]}),
    register:async()=>steps.push("oauth"),
    worker:async()=>steps.push("worker"),
    print:()=>{},
  }),/not ready/);
  assert.deepEqual(steps,[]);
});

test("OAuth registration error never starts a worker",async()=>{
  let worker=false;
  await assert.rejects(launchOneClick({
    prepare:async()=>{},
    start:async()=>({ready:true}),
    register:async()=>{throw Error("Native OAuth client unavailable");},
    worker:async()=>{worker=true;},
    print:()=>{},
  }),/OAuth client unavailable/);
  assert.equal(worker,false);
});

test("existing Docker engine is reused without launching the Desktop UI",async()=>{
  let opened=false;
  await prepareDocker({ready:()=>true,start:()=>{opened=true;}});
  assert.equal(opened,false);
});

test("installed Docker Desktop is started only if the engine is offline",async()=>{
  let count=0,started=0,waited=0;
  await prepareDocker({
    ready:()=>++count>=4,platform:"win32",exists:()=>true,
    env:{ProgramFiles:"C:\\Program Files"},
    start:()=>{started++;return {unref(){}};},
    wait:async()=>{waited++;},print:()=>{},
  });
  assert.equal(started,1);
  assert.equal(waited,2);
});

test("missing Docker on Windows gives remedy without installing anything",async()=>{
  await assert.rejects(prepareDocker({
    ready:()=>false,platform:"win32",exists:()=>false,
    print:()=>{},
  }),/Install Docker Desktop/);
});

test("Windows entry point never deletes Docker data, resets Tailscale or calls multiple CMDs",()=>{
  const startup=file("START-O-AGENT.cmd");
  const worker=file("scripts/select-oagent-workspace.ps1");
  const helper=file("scripts/one-click-pilot.mjs");
  assert.match(startup,/scripts\\one-click-pilot\.mjs/);
  assert.doesNotMatch(startup,/call .*\.cmd|docker compose down|docker system prune/i);
  assert.match(worker,/trusted-workspace\.txt/);
  assert.match(worker,/Local\\OAgentPrivatePilotWorker/);
  assert.match(worker,/WaitOne\(0\)/);
  assert.match(worker,/OAGENT_CHANGE_WORKSPACE/);
  assert.match(helper,/ensureNativeClient/);
  assert.match(helper,/startWindowsWorker/);
  for(const script of [startup,worker,helper])
    assert.doesNotMatch(script,/docker compose down -v|tailscale (?:serve )?reset|tailscale funnel/i);
});

test("one-click starts the consented older gateway only when local configuration exists",async()=>{
  const events=[];let routed=false;
  const success=await startExistingRemoteGateway({
    health:async()=>true,
    tailscale:args=>{if(args[1]==="status")return routed?remoteStatus():null;routed=true;assert.deepEqual(args,["serve","--bg","--https=8444","http://127.0.0.1:8788"]);},
    platform:"win32",env:{LOCALAPPDATA:"C:\\\\Users\\\\test\\\\AppData\\\\Local"},
    exists:()=>true,
    command:(_program,args,options)=>{events.push(args);assert.equal(options.env.OAGENT_PORT,"8788");const handlers={};
      queueMicrotask(()=>handlers.exit?.(0,null));
      return {once:(name,cb)=>{handlers[name]=cb;}};
    },
    print:()=>{},
  });
  assert.equal(success,true);
  assert.equal(events.length,1);
  assert.ok(events[0].includes("-File"));
  let called=false;
  const disabled=await startExistingRemoteGateway({
    platform:"win32",env:{LOCALAPPDATA:"x",OAGENT_START_PREVIOUS_WORKSPACE:"0"},
    exists:()=>true,command:()=>{called=true;},
  });
  assert.equal(disabled,false);
  assert.equal(called,false);
  const missing=await startExistingRemoteGateway({
    platform:"win32",env:{LOCALAPPDATA:"x"},
    exists:()=>false,command:()=>{called=true;},print:()=>{},
  });
  assert.equal(missing,false);
  assert.equal(called,false);
});

test("Windows signed worker reuses old Codex opt-in or asks once, never silently discovers threads",()=>{
  const script=file("scripts/select-oagent-workspace.ps1");
  assert.match(script,/codex-session-sync\.consent/);
  assert.match(script,/CodexLocalEnabled/);
  assert.match(script,/Read-Host 'Enable Codex saved-session sync/);
  assert.match(script,/OAGENT_ENABLE_CODEX_LOCAL_SYNC/);
  assert.match(script,/OAGENT_ENABLE_CODEX_DISCOVERY/);
  assert.match(script,/\$authorized\s*=\s*\$false/);
  assert.doesNotMatch(script,/Unlock-OAgentSecret|Write-Host.*ApiTokenEncrypted/);
});

function remoteStatus(){
  return {TCP:{"443":{HTTPS:true},"8443":{HTTPS:true},"8444":{HTTPS:true}},
    Web:{"test.ts.net:443":{Handlers:{"/":{Proxy:"http://127.0.0.1:8000"}}},
      "test.ts.net:8443":{Handlers:{"/":{Proxy:"http://127.0.0.1:8787"}}},
      "test.ts.net:8444":{Handlers:{"/":{Proxy:"http://127.0.0.1:8788"}}}}};
}
test("remote route reuses only exact private 8444 -> 8788; preserves both existing applications",()=>{
  assert.equal(inspectRemoteServe(remoteStatus()),true);
  const status=remoteStatus();delete status.Web["test.ts.net:8444"];delete status.TCP["8444"];
  assert.equal(inspectRemoteServe(status),false);
  const conflict=remoteStatus();conflict.Web["test.ts.net:8444"].Handlers["/"].Proxy="http://127.0.0.1:9999";
  assert.throws(()=>inspectRemoteServe(conflict),/unrelated/);
  const funnel=remoteStatus();funnel.AllowFunnel={"test.ts.net:8444":true};
  assert.throws(()=>inspectRemoteServe(funnel),/public sharing/);
});
test("occupied HTTPS remote port does not launch or mutate an unrelated service",async()=>{
  let launched=false,mutations=0;
  const result=await startExistingRemoteGateway({
    platform:"win32",env:{LOCALAPPDATA:"x"},exists:()=>true,
    command:()=>{launched=true;},
    tailscale:args=>{if(args[1]!=="status")mutations++;return {TCP:{"8444":{TCPForward:"127.0.0.1:9999"}}};},
    print:()=>{},
  });
  assert.equal(result,false);assert.equal(launched,false);assert.equal(mutations,0);
});
test("failed local gateway health does not publish a private route",async()=>{
  let mutations=0;
  const result=await startExistingRemoteGateway({
    platform:"win32",env:{LOCALAPPDATA:"x"},exists:()=>true,
    command:()=>{const handlers={};queueMicrotask(()=>handlers.exit?.(0,null));return {once:(key,cb)=>{handlers[key]=cb;}};},
    health:async()=>false,
    tailscale:args=>{if(args[1]!=="status")mutations++;return null;},
    print:()=>{},
  });
  assert.equal(result,false);assert.equal(mutations,0);
});
