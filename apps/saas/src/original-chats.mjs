import {randomUUID} from "node:crypto";
import {httpError} from "./operations.mjs";

function text(s,limit,empty=false){
  if(typeof s!=="string"||s.length>limit||(!empty&&!s.trim())||s.includes("\0"))
    throw httpError(400,"Invalid conversation text");
  return s;
}
export function visibleMessages(items,count=12000,limit=100000){
  if(!Array.isArray(items)||items.length>count)throw httpError(400,"Invalid message list");
  return items.map(m=>{
    if(!["user","assistant"].includes(m?.role))throw httpError(400,"Unsupported message role");
    return {role:m.role,text:text(m.text,limit)};
  });
}
export async function saveChats(client,tenant,identity,{chats}){
  if(!Array.isArray(chats)||!chats.length||chats.length>100)throw httpError(400,"Invalid import batch");
  let saved=0;
  for(const c of chats){
    if(!["ChatGPT","Claude","Gemini"].includes(c?.provider))throw httpError(400,"Unknown chat source");
    const messages=visibleMessages(c.messages);
    if(!messages.length)throw httpError(400,"No readable messages");
    const time=c.updatedAt==null?null:new Date(c.updatedAt);
    if(time&&(!Number.isFinite(time.getTime())||time.getTime()>Date.now()+86400000))
      throw httpError(400,"Invalid chat date");
    const result=await client.query(`INSERT INTO original_chats
      (id,tenant_id,issuer,subject,provider,external_id,title,project,modified_at,messages)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)
      ON CONFLICT (tenant_id,issuer,subject,provider,external_id) DO UPDATE SET
        title=excluded.title,project=excluded.project,modified_at=excluded.modified_at,
        messages=excluded.messages,synced_at=now()
      WHERE original_chats.modified_at IS NULL OR excluded.modified_at>=original_chats.modified_at`,
      [randomUUID(),tenant,identity.issuer,identity.subject,c.provider,text(c.id,300),
        text(c.title,1000),text(c.project,600,true),time,JSON.stringify(messages)]);
    saved+=result.rowCount;
  }
  return {saved};
}
export async function chatIndex(client,after){
  if(after&&!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(after))throw httpError(400,"Invalid cursor");
  const {rows}=await client.query(`SELECT id,provider,title,project,modified_at AS "updatedAt",
    synced_at AS "syncedAt",jsonb_array_length(messages) AS count
    FROM original_chats WHERE id>$1 ORDER BY id LIMIT 501`,[after||"00000000-0000-0000-0000-000000000000"]);
  return {chats:rows.slice(0,500),next:rows.length>500?rows[499].id:null};
}
export async function chatDetail(client,id,remove=false){
  const {rows}=await client.query(remove?"DELETE FROM original_chats WHERE id=$1 RETURNING id":
    "SELECT id,title,project,provider,messages FROM original_chats WHERE id=$1",[id]);
  if(!rows.length)throw httpError(404,"Chat unavailable");
  return rows[0];
}
