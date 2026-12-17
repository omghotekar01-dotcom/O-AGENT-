import {pathToFileURL} from "node:url";
import {readSaasConfig} from "./config.mjs";
import {providerCall} from "./cloud-ai.mjs";
import {createPool,assertTenantDatabaseSecurity} from "./store.mjs";

export async function checkCloud(config,pool,fetcher=fetch){
  const {cloud,webAuth,publicOrigin}=config;
  const issuer=publicOrigin+"/auth/realms/oagent";
  const endpoints=issuer+"/protocol/openid-connect/";
  if(config.localPilot||!config.requireVerifiedEmail||config.audience!=="oagent-api"||
    config.issuer!==issuer||!config.clientIds.includes("oagent-mobile")||
    webAuth?.authorizationEndpoint!==endpoints+"auth"||webAuth.tokenEndpoint!==endpoints+"token")
    throw Error("Public mobile and web sign-in settings are inconsistent");
  if(!Object.keys(cloud.providers).length)throw Error("No AI providers configured");
  await assertTenantDatabaseSecurity(pool);
  await pool.query("SELECT secrets,lease_until FROM cloud_ai LIMIT 0");
  const discovery=await fetcher(issuer+"/.well-known/openid-configuration",
    {redirect:"error",signal:AbortSignal.timeout(10000)});
  const identity=await discovery.json();
  if(!discovery.ok||identity.issuer!==issuer||identity.authorization_endpoint!==webAuth.authorizationEndpoint||
    identity.token_endpoint!==webAuth.tokenEndpoint||identity.jwks_uri!==config.jwksUrl)
    throw Error("Unexpected identity service discovery settings");
  const checks=[];
  for(const [id,p] of Object.entries(cloud.providers)){
    if(p.key){
      try{await providerCall(fetcher,id,p.model,p.key);}
      catch{throw Error(id+" model lookup failed. Check API access and model name.");}
    }
    checks.push({id,model:p.model,managedLookup:p.key?"passed":"personal keys only"});
  }
  return checks;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  let pool;
  try{
    const config=readSaasConfig();
    pool=createPool(config);
    console.table(await checkCloud(config,pool));
    console.log("Identity discovery, runtime isolation and configured model checks passed.");
  }catch(e){
    const reason=e.message||"";
    console.error(/^(Public mobile|No AI providers|Unexpected identity|Unsafe PostgreSQL|Tenant isolation|Unsafe runtime|(?:openai|anthropic|gemini) model lookup)/.test(reason)?
      reason:"Check service configuration, migration, runtime database credentials and network access.");
    process.exitCode=1;
  }finally{await pool?.end();}
}
