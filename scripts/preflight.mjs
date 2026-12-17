import {execFileSync} from "node:child_process";
import {existsSync,statfsSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

const root=fileURLToPath(new URL("../",import.meta.url));
const expected="feat/saas-secure-control-plane-20261114";
const required=[
  "scripts/select-oagent-workspace.ps1","deploy/saas/free-pilot/compose.yaml",
  "deploy/saas/free-pilot/oagent-realm.json","apps/saas-worker/src/quickstart.mjs",
  "apps/saas/src/server.mjs","apps/saas/src/mcp.mjs",
];

// Read-only. Do not log raw local paths, command output or tailnet identities.
export function preflight({print=console.log,exists=existsSync,disk=statfsSync,
  run=(cmd,args)=>execFileSync(cmd,args,{cwd:root,encoding:"utf8",
    stdio:["ignore","pipe","pipe"],windowsHide:true,timeout:8000})}={}){
  const fixes=[];
  for(const file of required)if(!exists(join(root,file)))fixes.push("Restore "+file+" from the development branch.");
  try{
    const branch=run("git",["branch","--show-current"]).trim();
    if(branch!==expected)print("[WARN] Expected "+expected+". Check your checkout before updating.");
  }catch{print("[INFO] Git branch unavailable. Using the current files.");}
  try{
    const {bavail,bsize}=disk(root);
    const bytes=bavail*bsize;
    if(bytes<=0)fixes.push("Free space on the project drive.");
    else print((bytes<2**31?"[WARN] Low disk space. ":"[INFO] ")+
      (bytes/2**30).toFixed(1)+" GiB free on project drive. Docker storage may differ.");
  }catch{print("[WARN] Could not measure free project drive space.");}
  try{run("docker",["compose","version"]);}
  catch{fixes.push("Install Docker Desktop with Docker Compose and reopen the launcher.");}
  try{
    const status=JSON.parse(run("tailscale",["status","--json"]));
    if(status.BackendState!=="Running"||!status.Self?.DNSName)
      fixes.push("Connect Tailscale on this PC and check its DNS name.");
  }catch{fixes.push("Install Tailscale, sign in and check tailscale status.");}
  if(fixes.length)throw Error(fixes.join("\n[FIX] "));
  print("[PASS] Required files, Compose CLI and local Tailscale status checked.");
}
