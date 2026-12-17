import {readFile,realpath,stat} from "node:fs/promises";
import {hostname} from "node:os";
import {dirname,join,resolve,isAbsolute} from "node:path";
import {fileURLToPath} from "node:url";
import {enrollCloudWorker,readIdentity} from "./enroll.mjs";
import {SignedCloudWorker} from "./worker.mjs";

const here=dirname(fileURLToPath(import.meta.url));
const pilotConfig=join(here,"../../../deploy/saas/free-pilot/.env.local");
export async function getPilotOrigin(env=process.env){
  if(env.OAGENT_SAAS_ORIGIN)return env.OAGENT_SAAS_ORIGIN;
  let content;
  try{content=await readFile(pilotConfig,"utf8");}
  catch{throw Error("No local free pilot was set up. First run node deploy/saas/free-pilot/setup.mjs");}
  const match=content.match(/^OAGENT_ORIGIN=(https:\/\/[^\r\n]+)$/m);
  if(!match)throw Error("Local free pilot has no valid HTTPS origin");
  return match[1];
}
// Verify the same module exports used by provider-turn before advertising
// capabilities. Never sign in, read sessions or send a prompt during setup.
export async function providerEnvironment(env,load=name=>import(name),print=console.log){
  const result={...env};
  for(const [flag,name,entry,label] of [
    ["OAGENT_ENABLE_CLAUDE_AGENT_SDK","@anthropic-ai/claude-agent-sdk","query","Claude"],
    ["OAGENT_ENABLE_COPILOT_SDK","@microsoft/copilot-sdk","CopilotClient","Copilot"],
  ]){
    if(env[flag]!=="1")continue;
    try{
      if(typeof (await load(name))[entry]!=="function")throw Error();
      print("[INFO] "+label+" SDK loaded. Account access is unverified.");
    }catch{
      result[flag]="0";
      print("[WARN] "+label+" SDK unavailable. Check INSTALL-NATIVE-AGENT-SDKS.cmd and restart.");
    }
  }
  if(result.OAGENT_ENABLE_SDK_DISCOVERY==="1" &&
     result.OAGENT_ENABLE_CLAUDE_AGENT_SDK!=="1" && result.OAGENT_ENABLE_COPILOT_SDK!=="1"){
    result.OAGENT_ENABLE_SDK_DISCOVERY="0";
    print("[INFO] Session discovery paused until an enabled SDK is available.");
  }
  return result;
}
export async function main({argv=process.argv,env=process.env}={}){
  const input=argv[2]||env.OAGENT_WORKSPACE_ROOT;
  if(!input||!isAbsolute(input))
    throw Error("Give the workspace path: node apps/saas-worker/src/quickstart.mjs /absolute/workspace/path");
  const workspace=await realpath(resolve(input));
  if(!(await stat(workspace)).isDirectory())
    throw Error("Workspace must be an existing directory");
  const origin=await getPilotOrigin(env);
  console.log("O-AGENT private workspace: "+workspace);
  console.log("Only your enrolled project and explicitly approved turns will run.");
  await enrollCloudWorker({origin,name:"O-AGENT on "+hostname()});
  const identity=await readIdentity();
  if(!identity?.deviceId||!identity?.privateKeyPem)
    throw Error("Device was not enrolled. Approve the pairing link on your phone.");
  console.log("Encrypted HTTPS connection to private SaaS: "+origin);
  console.log("Worker started. Keep this computer awake for remote control.");
  console.log("Provider execution requires opt-in; saved Codex CLI/VS Code history is read-only.");
  console.log("Only threads beneath your enrolled workspace are listed. Disable with OAGENT_ENABLE_CODEX_DISCOVERY=0.");
  const verified=await providerEnvironment(env);
  await new SignedCloudWorker({
    origin,deviceId:identity.deviceId,privateKeyPem:identity.privateKeyPem,
    root:workspace,env:{
      ...verified,
      OAGENT_ENABLE_CODEX_DISCOVERY:env.OAGENT_ENABLE_CODEX_DISCOVERY??"1",
    },
  }).start();
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===resolve(process.argv[1]))
  await main();
