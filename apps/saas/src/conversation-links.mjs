import {randomUUID} from "node:crypto";
import {audit} from "./store.mjs";
import {httpError,isUUID} from "./operations.mjs";

// Deliberate allowlist of private conversation routes only. No shared links,
// query credentials, arbitrary destinations, requests to the provider, or cookies.
const routes={
  chatgpt:["chatgpt.com",/^\/(?:g\/g-[A-Za-z0-9_-]{1,120}\/)?c\/[A-Za-z0-9_-]{8,120}$/],
  claude:["claude.ai",/^\/chat\/[A-Za-z0-9_-]{8,120}$/],
  gemini:["gemini.google.com",/^\/app\/[A-Za-z0-9_-]{8,120}$/],
  grok:["grok.com",/^\/c\/[A-Za-z0-9_-]{8,120}$/],
  perplexity:["www.perplexity.ai",/^\/search\/[A-Za-z0-9_-]{8,200}$/],
  deepseek:["chat.deepseek.com",/^\/a\/chat\/s\/[A-Za-z0-9_-]{8,120}$/],
  copilot:["copilot.microsoft.com",/^\/chats\/[A-Za-z0-9_-]{8,120}$/],
  cursor:["cursor.com",/^\/agents\/[A-Za-z0-9_-]{8,120}$/],
};
const safeLabel=(v,required=false)=>{
  if(typeof v!=="string"||v.length>120||/[\x00-\x1f\x7f]/.test(v)||required&&!v.trim())
    throw httpError(400,"Enter a valid conversation title and optional project (120 characters)");
  return v.trim();
};
export function validateConversationLink(body){
  if(!body||!Object.hasOwn(routes,body.provider)||typeof body.url!=="string"||body.url.length>400)
    throw httpError(400,"Choose a supported provider and private conversation URL");
  const [host,path]=routes[body.provider];
  let url;
  try{url=new URL(body.url);}catch{throw httpError(400,"Invalid conversation URL");}
  if(url.protocol!=="https:"||url.hostname!==host||url.port||url.username||url.password||
     url.search||url.hash||!path.test(url.pathname))
    throw httpError(400,"Use the private conversation URL, without sharing links, query parameters or credentials");
  return {provider:body.provider,url:url.origin+url.pathname,
    title:safeLabel(body.title,true),project:safeLabel(body.project??"")};
}
export async function listConversationLinks(client){
  const {rows}=await client.query("SELECT id,provider,title,project,url,created_at FROM conversation_links ORDER BY created_at DESC,id LIMIT 200");
  return rows;
}
export async function saveConversationLink(client,tenantId,actor,body){
  const item=validateConversationLink(body);
  // Bound per-workspace metadata; serialize concurrent owner requests.
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[tenantId+":conversation-links"]);
  const existing=await client.query("SELECT id,provider,title,project,url,created_at FROM conversation_links WHERE provider=$1 AND url=$2",[item.provider,item.url]);
  if(existing.rows.length)return {link:existing.rows[0],reused:true};
  const count=await client.query("SELECT count(*)::int AS n FROM conversation_links");
  if(count.rows[0].n>=200)throw httpError(409,"Remove an old conversation link before adding another");
  const {rows}=await client.query("INSERT INTO conversation_links(id,tenant_id,provider,title,project,url) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,provider,title,project,url,created_at",
    [randomUUID(),tenantId,item.provider,item.title,item.project,item.url]);
  await audit(client,tenantId,actor,"conversation_link.saved",rows[0].id,{provider:item.provider});
  return {link:rows[0],reused:false};
}
export async function removeConversationLink(client,tenantId,actor,id){
  if(!isUUID(id))throw httpError(400,"Invalid conversation link ID");
  const {rows}=await client.query("DELETE FROM conversation_links WHERE id=$1 RETURNING id,provider",[id]);
  if(!rows.length)throw httpError(404,"Conversation link not found");
  await audit(client,tenantId,actor,"conversation_link.removed",id,{provider:rows[0].provider});
  return {removed:true};
}
