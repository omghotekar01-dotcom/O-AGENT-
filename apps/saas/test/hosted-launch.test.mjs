import test from "node:test";
import assert from "node:assert/strict";
import {readSaasConfig} from "../src/config.mjs";
import {validateHosted} from "../../../deploy/saas/hosted-launch.mjs";

function valid(){
  const origin="https://agents.acme.test";
  const issuer=origin+"/auth/realms/oagent";
  const protocol=issuer+"/protocol/openid-connect/";
  return [{
    NODE_ENV:"production",HOST:"0.0.0.0",PORT:"8790",OAGENT_LOCAL_PILOT:"0",
    OAGENT_SAAS_ORIGIN:origin,DATABASE_URL:"postgresql://runtime:private-a@database.acme.test/oagent?sslmode=verify-full",
    OAGENT_OIDC_ISSUER:issuer,OAGENT_OIDC_JWKS_URL:protocol+"certs",OAGENT_OIDC_AUDIENCE:"oagent-api",
    OAGENT_OIDC_CLIENT_IDS:"oagent-web,oagent-mobile",OAGENT_OIDC_WEB_CLIENT_ID:"oagent-web",
    OAGENT_OIDC_AUTHORIZE_URL:protocol+"auth",OAGENT_OIDC_TOKEN_URL:protocol+"token",
  },{OAGENT_MIGRATION_DATABASE_URL:"postgresql://migrator:private-b@database.acme.test/oagent?sslmode=verify-full"},
  {OAGENT_PUBLIC_HOST:"agents.acme.test",OAGENT_KEYCLOAK_UPSTREAM:"https://identity.acme.test"}];
}
test("hosted configuration accepts secure same-origin OAuth and separated database roles",()=>{
  assert.equal(validateHosted(...valid()),"https://agents.acme.test");
});
test("hosted launch is not a bypass for public tenant email verification",()=>{
  const args=valid();args[0].OAGENT_REQUIRE_VERIFIED_EMAIL="0";
  assert.equal(readSaasConfig(args[0]).requireVerifiedEmail,true);
  args[0].OAGENT_LOCAL_PILOT="1";
  assert.throws(()=>validateHosted(...args),/pilot disabled/);
});
test("migration credentials cannot leak into general runtime or share identity",()=>{
  const args=valid();args[0].OAGENT_MIGRATION_DATABASE_URL=args[1].OAGENT_MIGRATION_DATABASE_URL;
  assert.throws(()=>validateHosted(...args),/never be in the runtime/);
  delete args[0].OAGENT_MIGRATION_DATABASE_URL;
  args[1].OAGENT_MIGRATION_DATABASE_URL=args[0].DATABASE_URL;
  assert.throws(()=>validateHosted(...args),/separate runtime and migration/);
});
test("hosted launch rejects sample settings, mismatched domain and identity downgrade",()=>{
  const args=valid();args[2].OAGENT_PUBLIC_HOST="agents.example.com";
  assert.throws(()=>validateHosted(...args),/still an example/);
  args[2].OAGENT_PUBLIC_HOST="other.acme.test";
  assert.throws(()=>validateHosted(...args),/must match/);
  args[2].OAGENT_PUBLIC_HOST="agents.acme.test";
  args[2].OAGENT_KEYCLOAK_UPSTREAM="http://identity.acme.test";
  assert.throws(()=>validateHosted(...args),/trusted HTTPS/);
});
test("native and web OAuth client settings must match the public realm",()=>{
  const args=valid();args[0].OAGENT_OIDC_CLIENT_IDS="oagent-web";
  assert.throws(()=>validateHosted(...args),/registered same-origin/);
});
test("download URLs default to unavailable and reject non-HTTPS or embedded credentials",()=>{
  const [env]=valid();
  assert.deepEqual(readSaasConfig(env).downloads,{android:null,ios:null});
  env.OAGENT_ANDROID_DOWNLOAD_URL="https://downloads.acme.test/oagent.apk";
  assert.equal(readSaasConfig(env).downloads.android,env.OAGENT_ANDROID_DOWNLOAD_URL);
  env.OAGENT_IOS_DOWNLOAD_URL="http://downloads.acme.test/ios";
  assert.throws(()=>readSaasConfig(env),/secure origin/);
  env.OAGENT_IOS_DOWNLOAD_URL="https://user:secret@downloads.acme.test/ios";
  assert.throws(()=>readSaasConfig(env),/secure origin/);
});
