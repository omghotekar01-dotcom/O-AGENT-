import {readFile, readdir,lstat,realpath} from "node:fs/promises";
import {basename,join,isAbsolute,relative,resolve,sep} from "node:path";
import {pathToFileURL} from "node:url";
import {randomUUID} from "node:crypto";
import {deviceHeaders} from "../../saas/src/device-crypto.mjs";
import {runProviderTurn} from "../../gateway/src/provider-turn.mjs";
import {runCodexTurn} from "../../gateway/src/codex-turn.mjs";
import {discoverStoredCodexSessions} from "../../gateway/src/codex-session-discovery.mjs";
import {discoverNativeSessions} from "../../gateway/src/native-session-discovery.mjs";
import {readIdentity} from "./enroll.mjs";
import {checkLocalModel,runLocalModel} from "./local-model.mjs";

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const fail=message=>Object.assign(Error(message),{safe:true});
const EVENT_KINDS=new Set(["agent_delta","status","turn_completed","warning"]);
export function boundedProviderResult(result){
  const payload=JSON.stringify(result??{});
  if(Buffer.byteLength(payload,"utf8")<=14000)return result;
  // Provider has completed, but returning an oversized result must not
  // turn its successful native session into a false failure.
  const response=typeof result?.response==="string"
    ?result.response.slice(0,7000):"Provider result exceeded the mobile preview limit";
  return {providerStatus:result?.providerStatus==="completed"?"completed":"unknown",
    sessionId:typeof result?.sessionId==="string"?result.sessionId:null,
    response,truncated:true,
    notice:"Open the native provider session for the complete output"};
}
function safeUrl(origin) {
  const url=new URL(origin);
  if(url.protocol!=="https:" || url.pathname!=="/" || url.username || url.password)
    throw Error("Cloud worker requires a public HTTPS SaaS control-plane origin");
  return url.origin;
}
function allowedPath(root,folder){
  const rel=relative(root,folder);
  return !rel.startsWith(".."+sep)&&rel!==".."&&!isAbsolute(rel);
}
async function inventory(root){
  const children=(await readdir(root)).slice(0,100);
  const entries=[];
  for(const name of children){
    const stat=await lstat(join(root,name));
    entries.push({name:basename(name),
      type:stat.isSymbolicLink()?"symlink":
        stat.isDirectory()?"directory":stat.isFile()?"file":"other"});
  }
  return {root,entries};
}
function supported(env,localReady=false) {
  return ["workspace_inventory",
    ...(env.OAGENT_ENABLE_CLAUDE_AGENT_SDK==="1"?["claude_agent_turn"]:[]),
    ...(env.OAGENT_ENABLE_COPILOT_SDK==="1"?["copilot_sdk_turn"]:[]),
    ...(env.OAGENT_ENABLE_CODEX_LOCAL_SYNC==="1"?["codex_cli_turn"]:[]),
    ...(localReady?["local_ai_turn"]:[]),
  ];
}
/** Dedicated one-tenant worker; never share its filesystem or provider login
 * with other customers. Every request is signed and backed by a durable nonce.
 */
export class SignedCloudWorker {
  constructor({origin,deviceId,privateKeyPem,root,env=process.env,
    fetchImpl=fetch,providerRunner=runProviderTurn,codexRunner=runCodexTurn,
    sessionReader=discoverStoredCodexSessions,localFetch=fetch,
    now=()=>Date.now(),wait=sleep,renewIntervalMs=30000}){
    this.origin=safeUrl(origin);
    this.deviceId=deviceId;this.privateKeyPem=privateKeyPem;
    this.root=resolve(root);this.env={...env,OAGENT_WORKSPACE_ROOT:this.root};
    this.fetchImpl=fetchImpl;this.providerRunner=providerRunner;
    this.codexRunner=codexRunner;this.sessionReader=sessionReader;
    this.localFetch=localFetch;this.localReady=false;this.lastLocalCheck=-Infinity;
    this.lastSessionSync=-Infinity;this.lastSdkSync=-Infinity;this.sdkSync=null;this.now=now;this.wait=wait;
    this.renewIntervalMs=renewIntervalMs;this.revoked=false;
  }
  async api(path,{body={},method="POST"}={}){
    const raw=method==="GET"?Buffer.alloc(0):Buffer.from(JSON.stringify(body),"utf8");
    const proof=deviceHeaders(this.privateKeyPem,{
      deviceId:this.deviceId,method,path,rawBody:raw,now:this.now,
    });
    const response=await this.fetchImpl(this.origin+path,{
      method,headers:{...proof,accept:"application/json",
        ...(method==="POST"?{"content-type":"application/json"}:{})},
      ...(method==="POST"?{body:raw}:{}),
      signal:AbortSignal.timeout(15000),
    });
    const result=await response.json().catch(()=>({}));
    if(!response.ok){
      if(response.status===401){
        this.revoked=true;
        throw fail("Device authentication failed or was revoked. Re-enroll only if this device was explicitly revoked.");
      }
      if(response.status===403)
        throw fail("Worker operation was forbidden for this action; device identity remains enrolled.");
      throw fail("O-AGENT signed worker request failed (HTTP "+response.status+")");
    }
    return result;
  }
  async initialize(){
    const enrolledRoot=await realpath(this.root);
    if(this.env.OAGENT_ENABLE_LOCAL_AI==="1"){
      this.lastLocalCheck=this.now();
      try{await checkLocalModel({env:this.env,fetchImpl:this.localFetch});this.localReady=true;}
      catch{this.localReady=false;console.warn("Local AI unavailable; not advertising local model capability.");}
    }
    await this.api("/v1/device/capabilities",
      {body:{capabilities:supported(this.env,this.localReady),workspaceRoot:enrolledRoot,resetHistory:true}});
  }
  async execute(run){
    if(!run?.id||!run.leaseToken)throw fail("Missing server-issued run lease");
    const lease=run.leaseToken;
    let lost=false;
    const abort=new AbortController();
    // One lease-renewal failure shuts down execution rather than risking an
    // unauthorized prolonged turn. Expiry never auto-requeues side effects.
    let renewing=false;
    const renewal=setInterval(async()=>{
      if(renewing||lost)return;
      renewing=true;
      try{
        await this.api("/v1/device/runs/"+run.id+"/renew",
          {body:{leaseToken:lease}});
      }catch{
        lost=true;abort.abort();
      }finally{renewing=false;}
    },this.renewIntervalMs);
    let completed=false;
    try{
      const root=await realpath(this.root);
      let result;
      if(run.kind==="workspace_inventory"){
        result=await inventory(root);
      }else{
        if(typeof run.cwd!=="string" || !isAbsolute(run.cwd))
          throw fail("Server-approved workspace is not absolute");
        const actual=await realpath(run.cwd);
        if(!allowedPath(root,actual) ||
           resolve(actual).toLowerCase()!==resolve(run.cwd).toLowerCase())
          throw fail("Workspace outside enrolled isolated worker root");
        const task={id:run.id,kind:run.kind,
          parameters:{cwd:actual,mode:run.mode,
            prompt:run.prompt,sessionId:run.session_id??null}};
        let eventCount=0,previewLimited=false;
        const callbacks={
          env:this.env,signal:abort.signal,
          sendUpdate:async event=>{
            if(lost||abort.signal.aborted)throw fail("Run lease lost");
            const kind=EVENT_KINDS.has(event?.type)?event.type:"status";
            const raw=typeof event?.text==="string"?event.text:"";
            const cleaned=raw.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,"");
            if(eventCount>=490)return; // leave space for terminal status
            const chunks=cleaned.match(/[\s\S]{1,1700}/g)||[""];
            for(const text of chunks.slice(0,8)){
              if(eventCount>=490)break;
              await this.api("/v1/device/runs/"+run.id+"/events",
                {body:{leaseToken:lease,kind,text}});
              eventCount++;
            }
            if(chunks.length>8&&!previewLimited&&eventCount<490){
              previewLimited=true;
              await this.api("/v1/device/runs/"+run.id+"/events",{
                body:{leaseToken:lease,kind:"warning",
                  text:"An oversized provider progress message was shortened; the native session remains available"},
              });
              eventCount++;
            }
          },
          askPermission:async request=>{
            if(lost || abort.signal.aborted)return false;
            const entry=await this.api("/v1/device/runs/"+run.id+"/approvals",
              {body:{leaseToken:lease,requestId:request.id,
                description:request.description}});
            const until=this.now()+180000;
            while(this.now()<until && !lost && !abort.signal.aborted){
              await this.wait(1800);
              const status=await this.api("/v1/device/approvals/"+
                entry.approvalId,{method:"GET"});
              if(status.state==="approved")return true;
              if(["denied","expired"].includes(status.state))return false;
            }
            return false;
          },
        };
        if(["claude_agent_turn","copilot_sdk_turn"].includes(run.kind)){
          result=await this.providerRunner(task,{
            ...callbacks,importSdk:specifier=>import(specifier),
          });
        }else if(run.kind==="local_ai_turn"){
          if(!this.localReady)throw fail("Local AI was not verified at worker startup");
          result=await runLocalModel(task,{...callbacks,fetchImpl:this.localFetch});
        }else if(run.kind==="codex_cli_turn"){
          result=await this.codexRunner(task,callbacks);
        }else throw fail("Worker cannot execute this task kind");
        if(result?.providerStatus!=="completed")
          throw fail("Provider did not confirm completion");
      }
      if(lost || abort.signal.aborted)throw fail("Run authorization expired");
      await this.api("/v1/device/runs/"+run.id+"/complete",
        {body:{leaseToken:lease,ok:true,result:boundedProviderResult(result)}});
      completed=true;
      return {completed:true};
    }catch(error){
      // A lost lease may have been revoked; no result may be persisted,
      // and the server will move it to needs_recovery (never duplicate).
      if(!lost){
        try{await this.api("/v1/device/runs/"+run.id+"/complete",
          {body:{leaseToken:lease,ok:false,
            error:error.safe?error.message:"Provider turn failed; inspect the worker locally"}});}
        catch{}
      }
      return {completed:false,error:error.safe?error.message:
        "Provider execution failed"};
    }finally{clearInterval(renewal);}
  }
  async syncSavedSessions(){
    if(this.env.OAGENT_ENABLE_CODEX_DISCOVERY!=="1" ||
       this.now()-this.lastSessionSync<90000)return;
    // Never block a pending approved run to scan local histories.
    this.lastSessionSync=this.now();
    try{
      const sessions=await this.sessionReader({
        root:this.root,env:this.env,
      });
      if(this.revoked)return;
      await this.api("/v1/device/sessions",{body:{sessions}});
      await this.api("/v1/device/codex-health",{
        body:{status:sessions.length?"available":"no_saved_threads"},
      });
      // Only an actual working local Codex app-server with at least one
      // verified stored thread can activate the Codex continuation adapter.
      // All agent turns still require a separate owner approval, and "0"
      // remains an explicit opt-out. No API key or password is provisioned.
      if(sessions.length>0 &&
         this.env.OAGENT_ENABLE_CODEX_LOCAL_SYNC!=="0" &&
         this.env.OAGENT_ENABLE_CODEX_LOCAL_SYNC!=="1"){
        const root=await realpath(this.root);
        await this.api("/v1/device/capabilities",{
          body:{capabilities:supported({
            ...this.env,OAGENT_ENABLE_CODEX_LOCAL_SYNC:"1",
          },this.localReady),workspaceRoot:root},
        });
        this.env.OAGENT_ENABLE_CODEX_LOCAL_SYNC="1";
      }
    }catch(error){
      // Only publish bounded diagnostic categories; never provider output,
      // secrets, local paths or exception messages.
      const message=String(error?.message||"");
      const status=/Codex CLI is not installed/i.test(message)?"missing_cli":
        /unavailable|rejected|exited/i.test(message)?"rpc_unavailable":
        /timed out|timeout/i.test(message)?"scan_timeout":"unavailable";
      if(!this.revoked){
        try{await this.api("/v1/device/codex-health",{body:{status}});}catch{}
      }
      console.warn("Codex session listing unavailable on this worker; supervised operations remain available.");
    }
  }
  // Explicit opt-in metadata discovery. Keep it separate from execution/heartbeat
  // so a slow SDK listing cannot freeze the trusted worker. Never scan other apps.
  syncNativeSdkSessions(){
    if(this.revoked||this.env.OAGENT_ENABLE_SDK_DISCOVERY!=="1"||
       this.sdkSync||this.now()-this.lastSdkSync<90000)return;
    this.lastSdkSync=this.now();
    this.sdkSync=(async()=>{
      const result=await discoverNativeSessions({root:this.root,env:this.env});
      const kinds=Object.entries(result.states).filter(([,state])=>state==="metadata_available").map(([kind])=>kind);
      if(!this.revoked&&kinds.length)await this.api("/v1/device/sdk-sessions",{
        body:{kinds,sessions:result.sessions.filter(s=>kinds.includes(s.kind))},
      });
    })().catch(()=>console.warn("Native SDK discovery unavailable; existing supervised tools remain available."))
      .finally(()=>{this.sdkSync=null;});
  }
  async refreshLocalCapability(){
    if(this.env.OAGENT_ENABLE_LOCAL_AI!=="1"||this.now()-this.lastLocalCheck<60000)return;
    let ready=false;
    try{await checkLocalModel({env:this.env,fetchImpl:this.localFetch});ready=true;}catch{}
    if(ready!==this.localReady){
      const root=await realpath(this.root);
      await this.api("/v1/device/capabilities",{body:{capabilities:supported(this.env,ready),workspaceRoot:root}});
      this.localReady=ready;
    }
    this.lastLocalCheck=this.now();
  }
  async tick(){
    if(this.revoked)throw fail("Device identity revoked");
    await this.api("/v1/device/heartbeat");
    await this.refreshLocalCapability();
    const {run}=await this.api("/v1/device/claim");
    if(!run){
      this.syncNativeSdkSessions();
      await this.syncSavedSessions();
      return {claimed:false};
    }
    const result=await this.execute(run);
    return {claimed:true,...result};
  }
  async start(){
    await this.initialize();
    while(!this.revoked){
      try{await this.tick();}catch(error){
        if(this.revoked)throw error;
        console.error("O-AGENT worker temporarily disconnected; retrying securely");
      }
      await this.wait(3500);
    }
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const env=process.env;
  const identity=await readIdentity();
  const privateKeyPem=env.OAGENT_DEVICE_PRIVATE_KEY_FILE
    ? await readFile(env.OAGENT_DEVICE_PRIVATE_KEY_FILE,"utf8")
    : identity?.privateKeyPem;
  const deviceId=env.OAGENT_DEVICE_ID||identity?.deviceId;
  if(!privateKeyPem || !deviceId || !env.OAGENT_WORKSPACE_ROOT)
    throw Error("Enroll with npm run enroll first and set OAGENT_WORKSPACE_ROOT");
  const worker=new SignedCloudWorker({
    origin:env.OAGENT_SAAS_ORIGIN,deviceId,
    privateKeyPem,root:env.OAGENT_WORKSPACE_ROOT,
  });
  await worker.start();
}
