import {randomUUID} from "node:crypto";
import {httpError,isUUID} from "./operations.mjs";
import {audit} from "./store.mjs";

export function validateMemoryNote(body){
  if(!body||typeof body.note!=="string"||body.note.length>500||
      !body.note.trim()||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(body.note))
    throw httpError(400,"Write a memory note of 1–500 characters");
  return body.note.trim();
}
export async function listAssistantMemory(client){
  const {rows}=await client.query("SELECT id,note,created_at FROM assistant_memory ORDER BY created_at DESC,id LIMIT 50");
  return rows;
}
export async function saveAssistantMemory(client,tenantId,identity,body){
  const note=validateMemoryNote(body);
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
    [tenantId+":assistant-memory:"+identity.issuer+":"+identity.subject]);
  const prior=await client.query("SELECT id,note,created_at FROM assistant_memory WHERE note=$1",[note]);
  if(prior.rows[0])return {memory:prior.rows[0],reused:true};
  const count=await client.query("SELECT count(*)::int AS n FROM assistant_memory");
  if(count.rows[0].n>=50)throw httpError(409,"Remove a memory note before saving another");
  const {rows}=await client.query("INSERT INTO assistant_memory(id,tenant_id,issuer,subject,note) VALUES($1,$2,$3,$4,$5) RETURNING id,note,created_at",
    [randomUUID(),tenantId,identity.issuer,identity.subject,note]);
  await audit(client,tenantId,identity.subject,"assistant_memory.saved",rows[0].id,{});
  return {memory:rows[0],reused:false};
}
export async function removeAssistantMemory(client,tenantId,identity,id){
  if(!isUUID(id))throw httpError(400,"Invalid memory ID");
  const {rows}=await client.query("DELETE FROM assistant_memory WHERE id=$1 RETURNING id",[id]);
  if(!rows[0])throw httpError(404,"Memory note not found");
  await audit(client,tenantId,identity.subject,"assistant_memory.removed",id,{});
  return {removed:true};
}
