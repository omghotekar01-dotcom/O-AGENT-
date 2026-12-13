import {copilotOptions,startAuthenticated} from "./copilot-options.mjs";
import { realpath } from "node:fs/promises";
import { resolve, sep } from "node:path";

const SESSION_ID = /^[A-Za-z0-9_-]{8,120}$/;
const safeText = s => typeof s === "string"
  ? s.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 160) : "";
function safeDate(value) {
  const time = value instanceof Date ? value.getTime()
    : typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(time) && time > 0 ? new Date(time).toISOString() : null;
}

/** Enumerate SDK-saved sessions scoped to the user's explicitly enrolled directory.
 * Message text requires separate consent. Never serialize raw SDK objects.
 */
export async function discoverNativeSessions({
  root, env = process.env, importSdk = specifier => import(specifier),
  realpathImpl = realpath,
} = {}) {
  const normalize = path => process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
  const enrolledRoot = normalize(await realpathImpl(resolve(root || process.cwd())));
  const sessions = [], states = {}, seen = new Set();
  async function append(kind, entries, getCwd, read) {
    const start=sessions.length;
    const limit=env.OAGENT_ENABLE_CLAUDE_AGENT_SDK==="1"&&env.OAGENT_ENABLE_COPILOT_SDK==="1"?20:40;
    for (const item of Array.isArray(entries) ? entries.slice(0, 120) : []) {
      const sessionId = item?.sessionId ?? item?.session_id;
      if (typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) continue;
      const requested = getCwd(item);
      if (typeof requested !== "string" || requested.length < 3 ||
          requested.length > 600 || /[\x00-\x1f]/.test(requested)) continue;
      let cwd;
      try { cwd = resolve(await realpathImpl(resolve(requested))); }
      catch { continue; }
      if (item?.isRemote === true) continue;
      const normalized = normalize(cwd);
      if (normalized !== enrolledRoot &&
          !normalized.startsWith(enrolledRoot + sep.toLowerCase())) continue;
      const key = kind + "|" + sessionId;
      if (seen.has(key)) continue;
      seen.add(key);
      let messages;
      if(env.OAGENT_SYNC_SDK_TEXT==="1"&&env.OAGENT_ENABLE_SDK_DISCOVERY==="1"){
        try{messages=await read(sessionId,cwd);}catch{messages=[];}
      }
      sessions.push({
        ...(messages?{messages}:{}),
        kind, sessionId, cwd,
        title: safeText(item.title || item.summary || "Saved provider session"),
        modifiedAt: safeDate(item.modifiedTime ?? item.lastModified ??
          item.last_modified ?? item.startTime),
      });
      if (sessions.length-start >= limit) break;
    }
  }
  if (env.OAGENT_ENABLE_CLAUDE_AGENT_SDK === "1") {
    try {
      const sdk = await importSdk("@anthropic-ai/claude-agent-sdk");
      if (typeof sdk.listSessions !== "function") throw Error("Unsupported SDK");
      await append("claude_agent_turn", await sdk.listSessions({dir: root, limit: 120}), x => x?.cwd,
        async (id,dir)=>recentText((await sdk.getSessionMessages(id,{dir})).filter(m=>
          m.session_id===id&&!m.parent_tool_use_id&&!m.parent_agent_id&&!m.message?.isMeta)
          .map(m=>({role:m.type,content:m.message?.content}))));
      states.claude_agent_turn = "metadata_available";
    } catch { states.claude_agent_turn = "sdk_unavailable"; }
  }
  if (env.OAGENT_ENABLE_COPILOT_SDK === "1") {
    let client;
    try {
      const sdk = await importSdk("@microsoft/copilot-sdk");
      if (typeof sdk.CopilotClient !== "function") throw Error("Unsupported SDK");
      client = new sdk.CopilotClient(copilotOptions(root,env));
      await startAuthenticated(client);
      if (typeof client.listSessions !== "function") throw Error("Unsupported SDK");
      await append("copilot_sdk_turn", await client.listSessions(), x => x?.context?.cwd,
        async id=>{
          const result=await client.rpc.sessions.readPersistedEvents({sessionId:id,max:250,direction:"backward"});
          if(result.cursorStatus!=="ok")return [];
          return recentText(result.events.filter(e=>!e.agentId&&!e.data?.parentToolCallId&&
            ["user.message","assistant.message"].includes(e.type))
            .map(e=>({role:e.type.split(".")[0],content:e.data?.content})));
        });
      states.copilot_sdk_turn = "metadata_available";
    } catch { states.copilot_sdk_turn = "sdk_unavailable"; }
    finally { try { await client?.stop?.(); } catch {} }
  }
  return {sessions: sessions.slice(0, 40), states};
}

function recentText(entries){
  const result=[];
  let bytes=0;
  for(const {role,content} of entries.reverse()){
    if(!["user","assistant"].includes(role))continue;
    const body=Array.isArray(content)?content.filter(p=>p?.type==="text"&&typeof p.text==="string")
      .map(p=>p.text).join("\n"):content;
    if(typeof body!=="string"||!body.trim())continue;
    const text=body.replaceAll("\0","").slice(0,8000).replace(/[\uD800-\uDBFF]$/,"");
    if(!text.trim())continue;
    bytes+=Buffer.byteLength(JSON.stringify({role,text}))+1;
    if(bytes>42000)break;
    result.unshift({role,text});
    if(result.length===80)break;
  }
  return result;
}
