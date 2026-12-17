import {preflight} from "./preflight.mjs";
import {execFileSync,spawn} from "node:child_process";
import {existsSync} from "node:fs";
import {join,dirname,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {startFreePilot} from "../deploy/saas/free-pilot/start.mjs";
import {ensureNativeClient} from "../deploy/saas/free-pilot/ensure-native-client.mjs";
import {showMobileLogin} from "./show-mobile-login.mjs";

const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const dockerReady=()=>{
  try{
    execFileSync("docker",["info","--format","{{.ServerVersion}}"],{
      stdio:["ignore","pipe","pipe"],timeout:9000,windowsHide:true});
    return true;
  }catch{return false;}
};

/** Only launch the locally installed Docker Desktop; never install packages
 * or modify global OS settings without owner participation.
 */
export async function prepareDocker({
  ready=dockerReady,platform=process.platform,
  exists=existsSync,start=spawn,wait=delay,print=console.log,
  env=process.env,
}={}){
  if(ready())return;
  if(platform!=="win32")throw Error(
    "Docker engine is not running. Start Docker Desktop and try again.");
  const candidates=[
    join(env.ProgramFiles||"C:\\Program Files","Docker","Docker","Docker Desktop.exe"),
    ...(env.LOCALAPPDATA?[join(env.LOCALAPPDATA,"Programs","Docker","Docker","Docker Desktop.exe")]:[]),
  ];
  const program=candidates.find(exists);
  if(!program)throw Error(
    "Docker Desktop is not installed or could not be found. Install Docker Desktop first.");
  print("[SETUP] Starting installed Docker Desktop...");
  const child=start(program,[],{
    detached:true,windowsHide:true,stdio:"ignore",cwd:dirname(program)});
  child.unref?.();
  for(let attempt=0;attempt<40;attempt++){
    if(ready())return;
    await wait(3000);
  }
  throw Error("Docker Desktop did not become ready. Open it and resolve its on-screen error, then try again.");
}

export async function startWindowsWorker({
  command=spawn,platform=process.platform,
}={}){
  if(platform!=="win32")throw Error("This one-click shortcut is for Windows only.");
  const script=join(root,"scripts","select-oagent-workspace.ps1");
  return new Promise((done,fail)=>{
    const child=command("powershell.exe",[
      "-NoProfile","-ExecutionPolicy","Bypass","-STA","-File",script,
    ],{cwd:root,stdio:"inherit",windowsHide:false});
    child.once("error",()=>fail(Error(
      "Windows PowerShell could not start the trusted worker. Check your Windows installation.")));
    child.once("exit",(code,signal)=>{
      if(code===0)done();
      else fail(Error(signal?
        "Trusted worker was interrupted. Keep the O-AGENT window open.":
        "Trusted worker could not start. Read the [FIX] message above."));
    });
  });
}

const REMOTE_LOCAL=8788,REMOTE_HTTPS=8444;
const remoteProxy="http://127.0.0.1:"+REMOTE_LOCAL;
const runTailscale=(args)=>execFileSync("tailscale",args,{
  encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:30000,windowsHide:true,
});
export function inspectRemoteServe(raw){
  const status=typeof raw==="string"?JSON.parse(raw):raw;
  if(status===null)return false;
  if(!status||typeof status!=="object"||Array.isArray(status))
    throw Error("Invalid Serve status");
  const onPort=key=>String(key)==="8444"||String(key).endsWith(":8444");
  if(Object.entries(status.AllowFunnel||{}).some(([k,v])=>onPort(k)&&v))
    throw Error("Remote port has public sharing enabled");
  const web=Object.entries(status.Web||{}).filter(([k])=>onPort(k));
  const tcp=Object.entries(status.TCP||{}).filter(([k])=>onPort(k));
  if(!web.length&&!tcp.length)return false;
  if(web.length!==1||tcp.length!==1||tcp[0][1]?.HTTPS!==true)
    throw Error("Remote HTTPS port is occupied");
  const handlers=Object.entries(web[0][1]?.Handlers||{});
  if(handlers.length!==1||handlers[0][0]!=="/"||
     handlers[0][1]?.Proxy!==remoteProxy)
    throw Error("Remote HTTPS port has an unrelated route");
  return true;
}
async function checkRemoteGateway(){
  try{
    const response=await fetch(remoteProxy+"/health",{redirect:"error",signal:AbortSignal.timeout(3000)});
    const health=await response.json();
    return response.ok&&health.status==="ok"&&health.service==="oagent-control-plane";
  }catch{return false;}
}
/** Reuse the previous owner's consented remote desktop/project gateway
 * when this Windows account already configured it. Nothing is installed,
 * no tokens are exported, and the existing OIDC SaaS port remains unchanged.
 * Failures do not stop the secure native control plane.
 */
export async function startExistingRemoteGateway({
  platform=process.platform, env=process.env, exists=existsSync,
  command=spawn, print=console.log, tailscale=runTailscale, health=checkRemoteGateway,
}={}) {
  if(platform!=="win32" || env.OAGENT_START_PREVIOUS_WORKSPACE==="0")return false;
  const base=env.OAGENT_HOME ||
    (env.LOCALAPPDATA?join(env.LOCALAPPDATA,"OAgent"):null);
  if(!base || !exists(join(base,"settings.json"))) {
    print("[INFO] Previous screen-control gateway is not configured; existing SaaS startup continues.");
    return false;
  }
  print("[SETUP] Starting your PREVIOUSLY AUTHORIZED screen/project gateway...");
  const script=join(root,"tools","windows","start.ps1");
  if(!exists(script)){
    print("[WARN] Old remote gateway launcher is missing. Native agent work is still available.");
    return false;
  }
  try {
    // Refuse conflicts before starting the gateway. Do not touch ports 443 or 8443.
    inspectRemoteServe(tailscale(["serve","status","--json"]));
    const code=await new Promise((done,fail)=>{
      const child=command("powershell.exe",[
        "-NoProfile","-ExecutionPolicy","Bypass","-File",script,
      ],{cwd:root,stdio:"inherit",windowsHide:false,
        // Do not force-open the old web dashboard when the user requested
        // one native mobile interface. The gateway still runs locally.
        env:{...env,OAGENT_PORT:String(REMOTE_LOCAL),OAGENT_NO_BROWSER:"0"}});
      child.once("error",fail);
      child.once("exit",(code,signal)=>done(signal?1:code));
    });
    if(code===0&&await health()){
      if(!inspectRemoteServe(tailscale(["serve","status","--json"])))
        tailscale(["serve","--bg","--https="+REMOTE_HTTPS,remoteProxy]);
      if(!inspectRemoteServe(tailscale(["serve","status","--json"])))
        throw Error("Private remote route was not verified");
      print("[PASS] Remote gateway ready on local 8788 / private HTTPS 8444.");
      print("In the opened local dashboard, sign in and choose Live desktop > Share this computer\u0027s screen.");
      print("Use the visible authorized helper and activate Control on the phone. Screen consent is still required.");
      return true;
    }
  } catch { /* previous backend is optional; no private error details */ }
  print("[WARN] Existing screen-control gateway could not start. Its local settings were preserved. Inspect O-AGENT.cmd diagnostics if needed.");
  return false;
}

/** Everything runs in sequence inside ONE console and ONE double-click.
 * Failure of a required step stops later steps; no bogus READY banner.
 * Hardware login and explicit fingerprint approval remain human decisions.
 */
export async function launchOneClick({
  prepare=prepareDocker,start=startFreePilot,register=ensureNativeClient,
  mobile=showMobileLogin,worker=startWindowsWorker,
  previousGateway=startExistingRemoteGateway,print=console.log,
}={}){
  print("===============================================");
  print(" O-AGENT   |   ONE-CLICK PRIVATE MISSION CONTROL");
  print("===============================================");
  print("[1/5] Checking the local Docker engine.");
  await prepare({print});
  print("[2/5] Starting and checking your private O-AGENT server.");
  const outcome=await start({notify:print});
  if(!outcome?.ready)throw Error(
    "The private server is not ready. Read the [FIX] checks above. No worker was started.");
  print("[3/5] Registering or verifying secure Android login.");
  const client=await register();
  print("[PASS] Native phone login "+(client?.created?"registered.":"verified."));
  print("[4/5] Restoring your previously authorized live screen/projects if configured.");
  const remoteReady=await previousGateway({print});
  print("[5/5] Showing your phone address and connecting your trusted project.");
  const address=await mobile({print});
  if(remoteReady===true&&typeof address==="string"){
    const remoteUrl=new URL(address);remoteUrl.port=String(REMOTE_HTTPS);
    print("Remote tab > existing gateway HTTPS address: "+remoteUrl.origin);
    print("Use your existing gateway owner token, not the native account password.");
  }
  print("On your phone: use the address above, sign in, then inspect the laptop");
  print("fingerprint in Devices. First-time owner approval cannot be skipped.");
  print("If asked, select ONE trusted project folder on this PC.");
  print("This window remains open while your laptop worker is available.");
  await worker();
  print("[INFO] Worker is no longer running. Local Docker services are not deleted.");
}

if(process.argv[1]&&fileURLToPath(import.meta.url)===resolve(process.argv[1])){
  Promise.resolve().then(()=>preflight()).then(()=>launchOneClick()).catch(error=>{
    // All operational errors are deliberate user-facing remedies.
    // Never print Docker credentials, environment values or stack traces.
    console.error("[FIX] "+(error instanceof Error?error.message:"O-AGENT setup failed."));
    process.exitCode=1;
  });
}
