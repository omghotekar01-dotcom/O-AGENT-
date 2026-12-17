import {readFileSync} from "node:fs";
import {parseEnv} from "node:util";
import {spawnSync} from "node:child_process";
import {fileURLToPath, pathToFileURL} from "node:url";
import {dirname, resolve} from "node:path";
import {readSaasConfig} from "../../apps/saas/src/config.mjs";

const directory=dirname(fileURLToPath(import.meta.url));
const fail=message=>{throw new Error(message);};
const placeholder=value=>!value || /REPLACE|example\.(com|org|net)|change-me/i.test(value);
export function validateHosted(runtime,migration,edge){
  for(const settings of [runtime,migration,edge])
    for(const key of Object.keys(settings))
      if(placeholder(settings[key]))fail(key+" is missing or still an example.");
  if(runtime.OAGENT_LOCAL_PILOT==="1" || runtime.NODE_ENV!=="production" ||
      runtime.HOST!=="0.0.0.0" || runtime.PORT!=="8790")
    fail("Hosted runtime requires production mode, pilot disabled, and container port 8790.");
  if("OAGENT_MIGRATION_DATABASE_URL" in runtime)fail("Migration credentials must never be in the runtime file.");
  if(Object.keys(migration).length!==1)fail("Migration file may contain only OAGENT_MIGRATION_DATABASE_URL.");
  if(Object.keys(edge).some(key=>!["OAGENT_PUBLIC_HOST","OAGENT_KEYCLOAK_UPSTREAM"].includes(key)))
    fail("Edge file may contain only the two documented public routing settings.");
  const config=readSaasConfig(runtime);
  const host=edge.OAGENT_PUBLIC_HOST;
  if(!host || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(host) ||
      /\.ts\.net$/i.test(host) || config.publicOrigin!=="https://"+host.toLowerCase())
    fail("Public host must match the configured HTTPS origin, not a private tailnet.");
  let upstream,db,migrator;
  try{
    upstream=new URL(edge.OAGENT_KEYCLOAK_UPSTREAM);
    db=new URL(runtime.DATABASE_URL);
    migrator=new URL(migration.OAGENT_MIGRATION_DATABASE_URL);
  }catch{fail("Invalid identity upstream or database URL.");}
  if(upstream.protocol!=="https:"||upstream.pathname!=="/"||upstream.search||upstream.hash||
      upstream.username||upstream.password||upstream.origin===config.publicOrigin)
    fail("Keycloak upstream must be a separate trusted HTTPS origin.");
  if(migrator.protocol!==db.protocol||migrator.hostname!==db.hostname||migrator.port!==db.port||
      migrator.pathname!==db.pathname||!migrator.username||!migrator.password||
      !db.username||!db.password||migrator.username===db.username||migrator.password===db.password||
      migrator.searchParams.get("sslmode")!=="verify-full")
    fail("Use separate runtime and migration identities on the same TLS-verified database.");
  const issuer=config.publicOrigin+"/auth/realms/oagent";
  const protocol=issuer+"/protocol/openid-connect/";
  if(config.issuer!==issuer||config.jwksUrl!==protocol+"certs"||
      config.audience!=="oagent-api"||config.webAuth?.clientId!=="oagent-web"||
      !config.clientIds.includes("oagent-mobile")||config.webAuth.authorizationEndpoint!==protocol+"auth"||
      config.webAuth.tokenEndpoint!==protocol+"token")
    fail("Hosted mobile and web require the registered same-origin O-AGENT Keycloak realm and OAuth clients.");
  return config.publicOrigin;
}
function read(name){
  try{return parseEnv(readFileSync(resolve(directory,name),"utf8"));}
  catch{fail("Missing or invalid "+name+"; copy the provided example and configure privately.");}
}
function docker(args,edge){
  const result=spawnSync("docker",["compose","--env-file",".env.hosted.edge","-f","compose.hosted.yaml",...args],
    {cwd:directory,stdio:"inherit",windowsHide:true,env:{...process.env,...edge}});
  if(result.error||result.status!==0)fail("Docker Compose step failed. Check the preceding diagnostic.");
}
export function main(args=process.argv.slice(2)){
  if(args.length!==1||!["check","up","verify"].includes(args[0]))
    fail("Usage: node deploy/saas/hosted-launch.mjs check | up | verify");
  const edge=read(".env.hosted.edge");
  const origin=validateHosted(read(".env.hosted.runtime"),read(".env.hosted.migration"),edge);
  // config --quiet deliberately never dumps expanded secrets.
  docker(["--profile","migration","config","--quiet"],edge);
  console.log("Configuration passed. This is not proof of live provider or identity access.");
  if(args[0]==="check")return;
  if(args[0]==="verify"){
    docker(["exec","-T","api","node","apps/saas/src/check-cloud.mjs"],edge);
    return;
  }
  docker(["--profile","migration","run","--rm","--build","migrate"],edge);
  docker(["up","-d","--build","--wait","--wait-timeout","180","api","gateway"],edge);
  console.log("Containers ready. Verify HTTPS, real sign-in and device pairing from a second network: "+origin);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{main();}catch(error){console.error("[FIX] "+error.message);process.exitCode=1;}
}
