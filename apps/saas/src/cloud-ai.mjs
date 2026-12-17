import {createCipheriv,createDecipheriv,randomBytes,randomUUID} from "node:crypto";
import * as z from "zod/v4";
import {httpError} from "./operations.mjs";

const vendors={
  openai:{label:"OpenAI",base:"https://api.openai.com/v1",path:"/responses",
    headers:key=>({authorization:"Bearer "+key}),
    body:(model,input)=>({model,input,store:false,max_output_tokens:1024}),
    extract:r=>r.output?.filter(x=>x.type==="message").flatMap(x=>x.content)
      .filter(x=>x.type==="output_text").map(x=>x.text).join("\n")},
  anthropic:{label:"Claude",base:"https://api.anthropic.com/v1",path:"/messages",
    headers:key=>({"x-api-key":key,"anthropic-version":"2023-06-01"}),
    body:(model,messages)=>({model,messages,max_tokens:1024}),
    extract:r=>r.content?.filter(x=>x.type==="text").map(x=>x.text).join("\n")},
  gemini:{label:"Gemini",base:"https://generativelanguage.googleapis.com/v1beta",
    headers:key=>({"x-goog-api-key":key}),
    body:(_,messages)=>({contents:messages.map(m=>({
      role:m.role==="assistant"?"model":"user",parts:[{text:m.content}]})),
      generationConfig:{maxOutputTokens:1024}}),
    extract:r=>r.candidates?.[0]?.content?.parts?.filter(x=>!x.thought).map(x=>x.text).join("\n")},
};
const keyFormat=/^[!-~]{12,512}$/;
export function cloudConfig(env){
  const secret=env.OAGENT_AI_ENCRYPTION_KEY?.trim();
  if(secret&&!/^[0-9a-f]{64}$/i.test(secret))throw Error("Expected 32-byte hex OAGENT_AI_ENCRYPTION_KEY");
  const limit=Number(env.OAGENT_AI_DAILY_LIMIT||25);
  if(!Number.isInteger(limit)||limit<1||limit>1000)throw Error("Invalid AI daily limit");
  const providers={};
  for(const id of Object.keys(vendors)){
    const prefix="OAGENT_AI_"+id.toUpperCase();
    const model=env[prefix+"_MODEL"]?.trim(),key=env[prefix+"_KEY"]?.trim();
    if(!model&&!key)continue;
    if(!model||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(model)||
       (key?!keyFormat.test(key):!secret))throw Error("Check "+prefix+" model and credentials");
    providers[id]={model,key};
  }
  return {providers,limit,vault:secret?Buffer.from(secret,"hex"):null};
}

function seal(key,vault,context){
  const iv=randomBytes(12),cipher=createCipheriv("aes-256-gcm",vault,iv);
  cipher.setAAD(Buffer.from(context));
  const data=Buffer.concat([cipher.update(key,"utf8"),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),data]).toString("base64");
}
function unlock(secret,vault,context){
  try{
    const data=Buffer.from(secret,"base64");
    const decipher=createDecipheriv("aes-256-gcm",vault,data.subarray(0,12));
    decipher.setAAD(Buffer.from(context));
    decipher.setAuthTag(data.subarray(12,28));
    return Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]).toString("utf8");
  }catch{throw httpError(409,"Reconnect this personal API key before sending.");}
}

export async function providerCall(fetcher,id,model,key,messages){
  const v=vendors[id],modelPath="/models/"+encodeURIComponent(model);
  const path=messages?(v.path||modelPath+":generateContent"):modelPath;
  let response;
  try{
    response=await fetcher(v.base+path,{
      method:messages?"POST":"GET",redirect:"error",signal:AbortSignal.timeout(15000),
      headers:{...v.headers(key),"content-type":"application/json"},
      ...(messages?{body:JSON.stringify(v.body(model,messages))}:{})
    });
  }catch{throw httpError(502,"Provider unreachable. Check the conversation before retrying.");}
  if(!response.ok){
    await response.body?.cancel().catch(()=>{});
    if(response.status===429)throw httpError(429,"Provider usage limit reached.");
    throw httpError(502,"Provider declined access. Check the API key, model permissions and billing.");
  }
  try{
    const json=await response.json();
    if(!messages){
      if(!(json.id||json.name))throw Error();
      return;
    }
    const result=v.extract(json);
    if(!result?.trim()||result.length>24000||result.includes("\0"))throw Error();
    return result;
  }catch{throw httpError(502,"Provider returned no usable text or model details.");}
}
const provider=z.enum(["openai","anthropic","gemini"]);
const schemas={
  connect:z.object({provider,key:z.string().regex(keyFormat)}).strict(),
  disconnect:z.object({provider}).strict(),
  send:z.object({provider,prompt:z.string().trim().min(1).max(4000),
    chatId:z.string().uuid().optional(),project:z.string().trim().max(120).optional(),
    billing:z.enum(["personal","included"])}).strict(),
};
export async function cloudAction({action,input,cloud,identity,asTenant,fetcher}){
  const owner=fn=>asTenant(fn,"owner");
  if(!cloud||!Object.keys(cloud.providers).length)throw httpError(404,"Cloud AI disabled");
  if(action==="catalog")return owner(async c=>{
    const {rows:[row]}=await c.query("SELECT secrets FROM cloud_ai");
    return {dailyLimit:cloud.limit,providers:Object.entries(cloud.providers).map(([id,p])=>({
      id,label:vendors[id].label,model:p.model,included:!!p.key,canConnect:!!cloud.vault,
      personal:!!row?.secrets[id],
    }))};
  });
  const parsed=schemas[action].safeParse(input);
  if(!parsed.success||JSON.stringify(parsed.data).includes("\\u0000"))
    throw httpError(400,"Invalid AI request");
  const {provider:id,key,chatId,prompt,project,billing}=parsed.data;
  const p=cloud.providers[id];
  if(!p)throw httpError(400,"Provider disabled");
  if(action==="disconnect")return owner(async c=>{
    await c.query("UPDATE cloud_ai SET secrets=secrets-$1::text",[id]);
    return {disconnected:true};
  });
  if(action==="connect"&&!cloud.vault)throw httpError(403,"Personal connections disabled");
  const lease=randomUUID(),source="Cloud/"+id;
  // Commit a bounded reservation first. No database connection is held during inference.
  const state=await owner(async(c,t)=>{
    await c.query("INSERT INTO cloud_ai(tenant_id,issuer,subject) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
      [t,identity.issuer,identity.subject]);
    const {rows:[row]}=await c.query(`UPDATE cloud_ai SET
      attempts=CASE WHEN quota_day=(now() AT TIME ZONE 'UTC')::date THEN attempts+1 ELSE 1 END,
      quota_day=(now() AT TIME ZONE 'UTC')::date,last_attempt=now(),
      lease=$1,lease_until=now()+interval '30 seconds'
      WHERE (lease_until IS NULL OR lease_until<now())
        AND (last_attempt IS NULL OR last_attempt<now()-interval '1 second')
        AND (quota_day IS DISTINCT FROM (now() AT TIME ZONE 'UTC')::date OR attempts<$2)
      RETURNING secrets`,[lease,cloud.limit]);
    if(!row)throw httpError(429,"Another request is active or your daily AI limit was reached.");
    const context=JSON.stringify([t,identity.issuer,identity.subject,id]);
    if(action==="connect")return {context,t};
    const secret=row.secrets[id];
    if(billing!==(secret?"personal":"included"))throw httpError(409,"Billing changed. Refresh your connections.");
    const credential=secret?unlock(secret,cloud.vault,context):p.key;
    if(!credential)throw httpError(403,"Connect a personal API key first.");
    const chat=chatId?(await c.query("SELECT messages FROM original_chats WHERE id=$1 AND provider=$2",
      [chatId,source])).rows[0]:{messages:[]};
    if(!chat)throw httpError(404,"Cloud chat unavailable");
    if(chat.messages.length>=100)throw httpError(409,"Start another chat after 50 exchanges.");
    return {credential,t,messages:chat.messages};
  });
  try{
    const messages=state.messages?.slice(-12).map(m=>({role:m.role,content:m.text.slice(0,4000)}));
    messages?.push({role:"user",content:prompt});
    const answer=await providerCall(fetcher,id,p.model,key??state.credential,messages);
    return await owner(async(c,t)=>{
      if(t!==state.t)throw httpError(409,"Workspace changed");
      const locked=await c.query("UPDATE cloud_ai SET lease=NULL,lease_until=NULL WHERE lease=$1",[lease]);
      if(!locked.rowCount)throw httpError(409,"Request expired");
      if(action==="connect"){
        const secret=seal(key,cloud.vault,state.context);
        await c.query("UPDATE cloud_ai SET secrets=secrets||$1::jsonb",[JSON.stringify({[id]:secret})]);
        return {connected:true};
      }
      const turns=JSON.stringify([{role:"user",text:prompt},{role:"assistant",text:answer}]);
      const uuid=chatId??randomUUID();
      if(chatId){
        const result=await c.query(`UPDATE original_chats SET messages=messages||$2::jsonb,
          modified_at=now(),synced_at=now() WHERE id=$1 AND provider=$3`,[uuid,turns,source]);
        if(!result.rowCount)throw httpError(404,"Conversation removed");
      }else{
        await c.query(`INSERT INTO original_chats
          (id,tenant_id,issuer,subject,provider,external_id,title,project,modified_at,messages)
          VALUES ($1,$2,$3,$4,$5,$1::uuid::text,$6,$7,now(),$8::jsonb)`,
          [uuid,t,identity.issuer,identity.subject,source,Array.from(prompt).slice(0,80).join(""),project||"",turns]);
      }
      return {chatId:uuid,answer};
    });
  }catch(error){
    await owner(c=>c.query("UPDATE cloud_ai SET lease=NULL,lease_until=NULL WHERE lease=$1",[lease])).catch(()=>{});
    throw error;
  }
}
