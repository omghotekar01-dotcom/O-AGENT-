"use strict";
const $ = id => document.getElementById(id);
const create = (tag,text,className) => {
  const element=document.createElement(tag);
  if(text!==undefined)element.textContent=String(text);
  if(className)element.className=className;
  return element;
};
const NONE = Object.freeze([]);
let config=null, accessToken=null, expiresAt=0,refreshing=false;
let scopeGeneration=0;
let state={devices:[],runs:[],approvals:[],audit:[],role:"viewer",workspaces:[],members:[],tenantId:null,billing:null};
const WORKSPACE_ID=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
let workspaceId=sessionStorage.getItem("oagent_active_workspace");
if(workspaceId && !WORKSPACE_ID.test(workspaceId)){
  sessionStorage.removeItem("oagent_active_workspace");workspaceId=null;
}
let activeView="overview",pendingPair=sessionStorage.getItem("oagent_pending_pair")||null;
let review=null, noticeTimeout=null;
const ACTIVE=new Set(["queued","running","waiting_for_tool","needs_recovery"]);
const TOOL_NAMES={
  workspace_inventory:"Workspace inventory",
  claude_agent_turn:"Claude Agent SDK",
  copilot_sdk_turn:"GitHub Copilot SDK",
  codex_cli_turn:"OpenAI Codex CLI",
  local_ai_turn:"O-AGENT Local AI (read-only)",
};
const statusText=status=>String(status||"unknown").replaceAll("_"," ");
const dateText=value=>{
  const ms=Date.parse(value);
  return Number.isFinite(ms)?new Date(ms).toLocaleString():"Unknown";
};
const fresh=device=>device && !device.revoked_at &&
  Date.parse(device.last_seen_at)>Date.now()-120000;
function notice(message,isError=false){
  $("notice").textContent=String(message||"");
  $("notice").classList.toggle("warning",isError);
  if(noticeTimeout)clearTimeout(noticeTimeout);
  if(message)noticeTimeout=setTimeout(()=>{$("notice").textContent=""},8000);
}
function badge(value){
  const status=String(value||"unknown"),label=statusText(status);
  return create("span",label,"pill "+status.replace(/[^a-z_]/gi,""));
}
function empty(target,message){
  target.replaceChildren(create("p",message,"empty"));
}
function entry(title,description,status){
  const node=create("article",undefined,"entry");
  const top=create("div",undefined,"entry-head");
  top.append(create("strong",title,"entry-title"));
  if(status)top.append(badge(status));
  node.append(top);
  if(description)node.append(create("p",description,"entry-detail"));
  return node;
}
function action(node,text,fn,style="secondary"){
  const b=create("button",text,"button "+style);
  b.type="button";
  b.addEventListener("click",async()=>{
    if(b.disabled)return;
    b.disabled=true;
    try{await fn();}catch(error){notice(error.message,true);}
    finally{b.disabled=false;}
  });
  node.append(b);
  return b;
}
function navigate(view){
  if(!["overview","approvals","runs","devices","audit","team","conversations"].includes(view))return;
  activeView=view;
  for(const panel of document.querySelectorAll("[data-panel]"))
    panel.hidden=panel.dataset.panel!==view;
  for(const button of document.querySelectorAll("[data-view]")){
    const selected=button.dataset.view===view;
    button.classList.toggle("active",selected);
    if(selected)button.setAttribute("aria-current","page");
    else button.removeAttribute("aria-current");
  }
  $("viewName").textContent=({
    overview:"Overview",approvals:"Action inbox",
    runs:"Agent runs",devices:"Connected devices",
    audit:"Security activity",team:"Team & workspaces",conversations:"AI conversations",
  })[view];
  $("sidebar").classList.remove("open");
  window.scrollTo({top:0,behavior:"instant"});
  if(view==="conversations")void loadConversations();
}
const base64url=bytes=>btoa(String.fromCharCode(...bytes))
  .replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
const randomUrl=length=>base64url(crypto.getRandomValues(new Uint8Array(length)));
async function shaChallenge(verifier){
  return base64url(new Uint8Array(await crypto.subtle.digest(
    "SHA-256",new TextEncoder().encode(verifier))));
}
async function authorize(){
  if(!config?.authEnabled){
    notice("Identity provider not configured. Contact your O-AGENT administrator.",true);
    return;
  }
  const verifier=randomUrl(48),stateNonce=randomUrl(24);
  sessionStorage.setItem("oagent_pkce_state",stateNonce);
  sessionStorage.setItem("oagent_pkce_verifier",verifier);
  const target=new URL(config.authorizationEndpoint);
  for(const [key,value] of Object.entries({
    response_type:"code",client_id:config.clientId,
    redirect_uri:config.redirectUri,scope:config.scope,
    state:stateNonce,code_challenge:await shaChallenge(verifier),
    code_challenge_method:"S256",audience:config.audience,
  }))target.searchParams.set(key,value);
  location.assign(target.href);
}
async function exchangeCallback(){
  const url=new URL(location.href);
  const code=url.searchParams.get("code"),stateReturned=url.searchParams.get("state");
  const oauthError=url.searchParams.get("error");
  if(!code&&!oauthError)return;
  url.searchParams.delete("code");url.searchParams.delete("state");
  url.searchParams.delete("error");url.searchParams.delete("error_description");
  history.replaceState(null,"",url.pathname+url.search+url.hash);
  if(oauthError)throw Error("Identity provider refused sign-in. Check your account permissions.");
  const expected=sessionStorage.getItem("oagent_pkce_state");
  const verifier=sessionStorage.getItem("oagent_pkce_verifier");
  sessionStorage.removeItem("oagent_pkce_state");
  sessionStorage.removeItem("oagent_pkce_verifier");
  if(!expected||!verifier||expected!==stateReturned)
    throw Error("Invalid sign-in state. Begin a new secure login.");
  if(!config?.authEnabled)throw Error("Identity provider is unavailable.");
  const body=new URLSearchParams({
    grant_type:"authorization_code",code,code_verifier:verifier,
    client_id:config.clientId,redirect_uri:config.redirectUri,
  });
  const response=await fetch(config.tokenEndpoint,{
    method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},
    body,cache:"no-store",redirect:"error",
  });
  const token=await response.json().catch(()=>({}));
  if(!response.ok||typeof token.access_token!=="string"||
      !Number.isFinite(Number(token.expires_in))||
      Number(token.expires_in)<30)
    throw Error("OIDC token exchange failed. Check client, redirect URI and provider CORS setup.");
  // Access tokens are only ever kept in memory. Never localStorage, URLs, or logs.
  invalidateScope();
  accessToken=token.access_token;
  expiresAt=Date.now()+Number(token.expires_in)*1000;
}
function loggedIn(){
  return !!accessToken && expiresAt>Date.now()+5000;
}
function showAuth(connected){
  $("auth").hidden=connected;$("app").hidden=!connected;
}
function captureScope(){
  return {generation:scopeGeneration,token:accessToken,workspace:workspaceId};
}
function scopeCurrent(scope){
  return scope.generation===scopeGeneration&&scope.token===accessToken&&scope.workspace===workspaceId;
}
function invalidateScope(){
  clearCloud();
  scopeGeneration++;
  refreshing=false;
  $("refresh").disabled=false;
  review?.close();
  for(const id of ["providerConnections","verifiedSessions","conversationLinks"])$(id).textContent="";
  for(const id of ["chatTitle","chatProject","chatUrl"])$(id).value="";
  $("conversationOwner").hidden=true;
}
async function api(path,{method="GET",body,headers}={}){
  if(!loggedIn())throw Error("Session expired. Sign in securely again.");
  const scope=captureScope();
  const result=await fetch(path,{
    method,headers:{authorization:"Bearer "+scope.token,
      accept:"application/json",
      ...(scope.workspace?{"x-oagent-workspace":scope.workspace}:{}),
      ...(body!==undefined?{"content-type":"application/json"}:{}),...headers},
    ...(body!==undefined?{body:JSON.stringify(body)}:{}),
    cache:"no-store",redirect:"error",
  });
  const json=await result.json().catch(()=>({}));
  if(!scopeCurrent(scope))throw Error("Workspace or login changed. Retry in the current workspace.");
  if(result.status===401){
    disconnect();
    throw Error("Your session expired. Sign in again.");
  }
  if(!result.ok)throw Error(String(json.error||"HTTP "+result.status));
  return json;
}
// Never cache cloud content or credentials across authentication boundaries.
let cloudProviders=[],cloudChatId=null,cloudDailyLimit=0,cloudBusy=false;
function clearCloud(){
  cloudProviders=[];cloudChatId=null;cloudBusy=false;
  $("cloudPanel").hidden=true;
  for(const id of ["cloudPrompt","cloudKey","cloudProject"])$(id).value="";
  for(const id of ["cloudMessages","cloudProvider","cloudHistory","cloudStatus","cloudPlan"])$(id).textContent="";
  $("cloudPersonal").open=false;
}
function selectedCloud(){
  return cloudProviders.find(p=>p.id===$("cloudProvider").value);
}
function renderCloud(){
  const p=selectedCloud();
  for(const id of ["cloudHistory","cloudReload","cloudNew","cloudLink","cloudKey","cloudPrompt"])
    $(id).disabled=cloudBusy;
  $("cloudProvider").disabled=$("cloudProject").disabled=cloudBusy||!!cloudChatId;
  $("cloudPersonal").hidden=!p||!(p.canConnect||p.personal);
  $("cloudKey").hidden=!!p?.personal;
  $("cloudSend").disabled=cloudBusy||!(p?.personal||p?.included);
  $("cloudLink").textContent=p?.personal?"Disconnect personal key":"Verify and connect";
  $("cloudDisclosure").textContent=p?.personal?
    "Disconnect removes the stored key. Revoke it with the provider separately.":
    "Only use an API key. We verify model access and store the key encrypted on the server. Personal API usage may be billed to you.";
  const billing=p?.personal?"Personal API billing":p?.included?"Included with your account":"Personal API key required";
  $("cloudPlan").textContent=p?[p.model,billing,cloudDailyLimit+" attempts per day"].join(" · "):"Service unavailable";
}
async function cloudWork(work){
  if(cloudBusy)return;
  const scope=captureScope();
  cloudBusy=true;renderCloud();$("cloudStatus").textContent="Working…";
  try{
    const message=await work(scope);
    if(scopeCurrent(scope))$("cloudStatus").textContent=message||"";
  }catch(error){
    if(scopeCurrent(scope)){ $("cloudHistory").value=cloudChatId||""; $("cloudStatus").textContent=error.message; }
  }finally{
    if(scopeCurrent(scope)){cloudBusy=false;renderCloud();}
  }
}
async function cloudCatalog(scope){
  const result=await api("/v1/cloud-ai/catalog");
  if(!scopeCurrent(scope))return;
  const selected=$("cloudProvider").value;
  cloudProviders=result.providers;cloudDailyLimit=result.dailyLimit;
  $("cloudProvider").replaceChildren(...cloudProviders.map(p=>new Option(p.label,p.id)));
  $("cloudProvider").value=cloudProviders.find(p=>p.id===selected)?.id||
    cloudProviders.find(p=>p.personal||p.included)?.id||cloudProviders[0]?.id||"";
}
async function cloudHistory(scope){
  const chats=[];
  let cursor="";
  do{
    const page=await api("/v1/original-chats"+(cursor?"?after="+encodeURIComponent(cursor):""));
    if(!scopeCurrent(scope))return;
    chats.push(...page.chats);
    cursor=page.next;
  }while(cursor);
  const rows=chats.filter(c=>c.provider.startsWith("Cloud/"))
    .sort((a,b)=>Date.parse(b.updatedAt)-Date.parse(a.updatedAt));
  $("cloudHistory").replaceChildren(new Option("New chat",""),...rows.map(c=>new Option(c.title,c.id)));
  $("cloudHistory").value=cloudChatId||"";
}
function enableCloud(enabled){
  if(!enabled){if(!$("cloudPanel").hidden)clearCloud();return;}
  if(!$("cloudPanel").hidden)return;
  $("cloudPanel").hidden=false;
  void cloudWork(async scope=>{await cloudCatalog(scope);if(scopeCurrent(scope))await cloudHistory(scope);});
}
function cloudMessage(role,text){
  const log=$("cloudMessages"),line=create("div",undefined,"cloud-"+role);
  line.append(create("strong",role==="user"?"You":selectedCloud()?.label||"AI"),create("p",text));
  log.append(line);log.scrollTop=log.scrollHeight;
}
function newCloudChat(){
  cloudChatId=null;
  for(const id of ["cloudHistory","cloudPrompt","cloudKey","cloudProject"])$(id).value="";
  $("cloudMessages").textContent=$("cloudStatus").textContent="";
  $("cloudPersonal").open=false;renderCloud();
}
$("cloudProvider").onchange=()=>{$("cloudKey").value="";$("cloudPersonal").open=false;renderCloud();};
$("cloudNew").onclick=newCloudChat;
$("cloudReload").onclick=()=>cloudWork(async scope=>{
  await cloudCatalog(scope);if(scopeCurrent(scope))await cloudHistory(scope);
});
$("cloudHistory").onchange=()=>{
  const id=$("cloudHistory").value;
  if(!id){newCloudChat();return;}
  void cloudWork(async scope=>{
    const chat=await api("/v1/original-chats/"+encodeURIComponent(id));
    if(!scopeCurrent(scope))return;
    const provider=cloudProviders.find(p=>"Cloud/"+p.id===chat.provider);
    if(!provider){$("cloudHistory").value=cloudChatId||"";throw Error("Provider unavailable");}
    newCloudChat();cloudChatId=id;
    $("cloudHistory").value=id;$("cloudProvider").value=provider.id;$("cloudProject").value=chat.project;
    for(const m of chat.messages)cloudMessage(m.role,m.text);
  });
};
$("cloudLink").onclick=()=>cloudWork(async scope=>{
  const p=selectedCloud(),key=$("cloudKey").value.trim();$("cloudKey").value="";
  if(!p.personal&&!key)return "Enter an API key first.";
  const op=p.personal?"disconnect":"connect";
  await api("/v1/cloud-ai/"+op,{method:"POST",body:{provider:p.id,...(p.personal?{}:{key})}});
  if(!scopeCurrent(scope))return;
  $("cloudPersonal").open=false;
  await cloudCatalog(scope);
  return p.personal?"Personal key removed.":"Model access verified.";
});
$("cloudSend").onclick=()=>cloudWork(async scope=>{
  const p=selectedCloud(),prompt=$("cloudPrompt").value.trim();
  if(!prompt)return "Enter a message first.";
  const result=await api("/v1/cloud-ai/send",{method:"POST",body:{
    provider:p.id,prompt,billing:p.personal?"personal":"included",
    ...(cloudChatId?{chatId:cloudChatId}:{project:$("cloudProject").value.trim()})}});
  if(!scopeCurrent(scope))return;
  cloudChatId=result.chatId;$("cloudPrompt").value="";
  cloudMessage("user",prompt);cloudMessage("assistant",result.answer);
  try{await cloudHistory(scope);}catch{return "Message saved. Refresh to update the list."; }
});

function pillConnection(ok){
  $("connectionPill").textContent=ok?"Backend connected":"Not connected";
  $("connectionPill").classList.toggle("online",ok);
  $("sideConnect").textContent=ok?"Secure connection":"Backend unavailable";
  $("sideDot").classList.toggle("online",ok);
}
function renderDevice(node,device){
  const online=fresh(device),deviceStatus=device.revoked_at?
    "revoked":online?"online":"offline";
  const el=entry(device.name||"Enrolled device",
    "Device "+device.id+" · Last heartbeat "+dateText(device.last_seen_at),deviceStatus);
  const caps=Array.isArray(device.capabilities)?device.capabilities:[];
  el.append(create("p",caps.length?
    caps.map(x=>TOOL_NAMES[x]||x).join(" · "):
    "No provider execution capability advertised","entry-detail"));
  if(device.workspace_root)el.append(create("p",
    "Enrolled workspace: "+device.workspace_root,"entry-detail"));
  if(!device.revoked_at && state.role==="owner"){
    const buttons=create("div",undefined,"entry-actions");
    action(buttons,"Revoke device",async()=>{
      const agree=await reviewExact({
        title:"Revoke trusted device?",
        description:"The device will lose its authorization immediately.",
        detail:"Name: "+device.name+"\nDevice ID: "+device.id+
          "\n\nThis cannot be undone. The device must enroll again.",
        buttons:"revoke",
      });
      if(!agree)return;
      await api("/v1/devices/"+encodeURIComponent(device.id)+"/revoke",
        {method:"POST",body:{}});
      notice("Device authorization revoked.");
      await refresh();
    },"danger");
    el.append(buttons);
  }
  node.append(el);
}
function renderRun(node,run){
  const title=(TOOL_NAMES[run.kind]||run.kind||"Agent")+" · "+
    (run.mode==="workspace_write"?"Edits":"Read only");
  const el=entry(title,
    "Device "+run.device_id+" · "+dateText(run.created_at),run.status);
  if(run.error)el.append(create("p",run.error,"entry-detail"));
  const actions=create("div",undefined,"entry-actions");
  action(actions,"View actual activity",async()=>{
    const exact=await api("/v1/runs/"+encodeURIComponent(run.id));
    const events=await api("/v1/runs/"+encodeURIComponent(run.id)+"/events?after=0");
    const items=Array.isArray(events.events)?events.events:[];
    await reviewExact({
      title:"Verified agent run",
      description:"Provider: "+(TOOL_NAMES[exact.kind]||exact.kind)+
        " · "+statusText(exact.status),
      detail:"Run ID: "+exact.id+"\nWorkspace: "+(exact.cwd||"enrolled root")+
        "\nSession: "+(exact.session_id||"new provider session")+
        "\nPrompt: "+exact.prompt+
        "\n\nRecent real activity:\n"+items.map(e=>e.kind+": "+e.text).join("\n")+
        (exact.error?"\n\nFailure: "+exact.error:"")+
        (exact.result?"\n\nProvider result:\n"+JSON.stringify(exact.result,null,2):""),
      buttons:"close",
    });
  });
  if(state.role!=="viewer" && ["waiting_for_approval","queued"].includes(run.status)){
    action(actions,"Cancel pending run",async()=>{
      const decision=await reviewExact({
        title:"Cancel the pending task?",
        description:"A queued task can be cancelled before its worker claims it.",
        detail:"Run: "+run.id+"\nStatus: "+statusText(run.status),
        buttons:"confirm",confirmLabel:"Cancel pending run",
      });
      if(!decision)return;
      await api("/v1/runs/"+encodeURIComponent(run.id)+"/cancel",{
        method:"POST",body:{},
      });
      notice("Pending run cancelled.");await refresh();
    },"danger");
  }
  if(state.role!=="viewer" && run.status==="needs_recovery"){
    action(actions,"Resolve interrupted run",async()=>{
      const exact=await api("/v1/runs/"+encodeURIComponent(run.id));
      const confirmed=await reviewExact({
        title:"A provider run was interrupted",
        description:"Inspect your provider and project state before proceeding. O-AGENT never silently retries a potentially side-effecting command.",
        detail:"Run: "+exact.id+"\nProvider: "+exact.kind+
          "\nWorkspace: "+exact.cwd+"\nLast status: "+exact.status+
          "\n\nMark this interrupted run failed WITHOUT replaying it?",
        buttons:"confirm",confirmLabel:"Mark run failed",
      });
      if(!confirmed)return;
      await api("/v1/runs/"+encodeURIComponent(run.id)+"/resolve-interrupted",{
        method:"POST",body:{confirm:"MARK_INTERRUPTED_RUN_FAILED"},
      });
      notice("Interrupted run marked failed. No replay was performed.");
      await refresh();
    },"danger");
  }
  el.append(actions);node.append(el);
}
function renderApproval(node,approval){
  const el=entry(approval.kind==="tool"?"Agent tool permission":"Supervised agent task",
    approval.description, "pending");
  el.append(create("p","Device "+approval.device_id+" · Expires "+
    dateText(approval.expires_at),"entry-detail"));
  const actions=create("div",undefined,"entry-actions");
  const reviewButton=action(actions,state.role==="viewer"?"Viewer cannot decide":"Review exact request",
    ()=>approveDialog(approval),"primary");
  if(state.role==="viewer")reviewButton.disabled=true;
  if(approval.actionable===false){
    reviewButton.disabled=true;
    el.append(create("p",approval.unavailableReason||
      "The original worker is unavailable. Refresh to recheck.","entry-detail"));
  }
  el.append(actions);node.append(el);
}
async function approveDialog(item){
  if(Date.parse(item.expires_at)<=Date.now()){
    notice("Approval expired. Refresh your inbox.",true);await refresh();return;
  }
  // Fetch the original run immediately before prompting for a decision.
  const run=await api("/v1/runs/"+encodeURIComponent(item.run_id));
  if(run.id!==item.run_id||run.device_id!==item.device_id ||
      !(item.kind==="tool"?run.status==="waiting_for_tool":
        run.status==="waiting_for_approval")){
    notice("This action changed. Refresh to inspect the latest request.",true);
    await refresh();return;
  }
  const details="Provider: "+(TOOL_NAMES[run.kind]||run.kind)+
    "\nWorker: "+run.device_id+
    "\nPermission mode: "+run.mode+
    "\nWorkspace: "+(run.cwd||"Enrolled root")+
    "\nSession: "+(run.session_id||"new session")+
    "\nAction checksum: "+item.action_hash+
    "\nExpires: "+dateText(item.expires_at)+
    "\n\nExact request:\n"+item.description+
    "\n\nOriginal agent prompt:\n"+run.prompt;
  const decision=await reviewExact({
    title:item.kind==="tool"?"Tool permission review":"Approve supervised run?",
    description:"One-time decision. O-AGENT cannot bypass provider permissions.",
    detail:details,buttons:"approve-deny",
  });
  if(decision===null)return;
  // Expiration and action hash are enforced in the server transaction again.
  await api("/v1/approvals/"+encodeURIComponent(item.id)+"/decision",{
    method:"POST",body:{approve:decision,expectedActionHash:item.action_hash},
  });
  notice(decision?"Approval recorded. Watch the run for actual progress.":
    "Request denied.");
  await refresh();
}
function reviewExact({title,description,detail,buttons="close",confirmLabel="Confirm action"}){
  if(review)return Promise.resolve(null);
  const scope=captureScope();
  $("reviewTitle").textContent=title;
  $("reviewDescription").textContent=description;
  $("reviewDetails").textContent=detail;
  $("reviewApprove").textContent=buttons==="revoke"?"Revoke device":
    buttons==="confirm"?confirmLabel:"Approve once";
  $("reviewApprove").hidden=buttons==="close";
  $("reviewDeny").hidden=buttons!=="approve-deny";
  $("reviewCancel").textContent=buttons==="close"?"Close":"Cancel";
  $("reviewDialog").showModal();
  return new Promise(resolve=>{
    let settled=false;
    function done(result){
      if(settled)return;settled=true;
      $("reviewDialog").removeEventListener("close",onClose);
      $("reviewApprove").removeEventListener("click",yes);
      $("reviewDeny").removeEventListener("click",no);
      $("reviewCancel").removeEventListener("click",cancel);
      if($("reviewDialog").open)$("reviewDialog").close();
      review=null;resolve(scopeCurrent(scope)?result:null);
    }
    const yes=()=>done(true),no=()=>done(false),
      cancel=()=>done(null),onClose=()=>done(null);
    review={close:cancel};
    $("reviewApprove").addEventListener("click",yes);
    $("reviewDeny").addEventListener("click",no);
    $("reviewCancel").addEventListener("click",cancel);
    $("reviewDialog").addEventListener("close",onClose,{once:true});
  });
}
async function startSupervisedRun(event){
  event.preventDefault();
  const deviceId=$("deviceSelect").value,kind=$("providerSelect").value;
  const mode=$("modeSelect").value,prompt=$("prompt").value.trim(),
    cwd=$("cwd").value.trim(),sessionId=$("sessionId").value.trim();
  if(!deviceId||!kind)throw Error("Select an online compatible device.");
  if(kind==="local_ai_turn"&&(mode!=="read_only"||sessionId))
    throw Error("Local AI only accepts fresh read-only text tasks.");
  const selected=state.devices.find(x=>x.id===deviceId);
  if(!fresh(selected)||!selected.capabilities?.includes(kind))
    throw Error("Device is not online or no longer supports the selected provider.");
  const description="Device: "+selected.name+"\nProvider: "+(TOOL_NAMES[kind]||kind)+
    "\nMode: "+mode+"\nWorkspace: "+(cwd||"enrolled root")+
    "\nProvider session: "+(sessionId||"new session")+
    "\n\nPrompt:\n"+prompt+
    "\n\nSubmitting creates an approval request; it does NOT execute automatically.";
  const confirmed=await reviewExact({
    title:"Request a supervised agent run",
    description:"Review exact destination, provider and permission mode.",
    detail:description,buttons:"confirm",confirmLabel:"Request approval",
  });
  if(!confirmed)return;
  const created=await api("/v1/runs",{method:"POST",
    headers:{"idempotency-key":crypto.randomUUID()},
    body:{deviceId,kind,mode,prompt,cwd,...(sessionId?{sessionId}:{})}});
  navigate("approvals");
  notice("Supervised request created. It must be approved separately before execution.");
  await refresh();
  return created;
}
function updateProviderOptions(){
  const device=state.devices.find(x=>x.id===$("deviceSelect").value);
  const old=$("providerSelect").value;
  $("providerSelect").replaceChildren();
  for(const type of Array.isArray(device?.capabilities)?device.capabilities:[]){
    if(!Object.hasOwn(TOOL_NAMES,type))continue;
    const opt=create("option",TOOL_NAMES[type]);opt.value=type;
    $("providerSelect").append(opt);
  }
  if([...$("providerSelect").options].some(x=>x.value===old))
    $("providerSelect").value=old;
  $("submitRun").disabled=!fresh(device)||!$("providerSelect").options.length;
}
async function loadConversations(){
  const scope=captureScope();
  const targets=[$("providerConnections"),$("verifiedSessions"),$("conversationLinks")];
  for(const node of targets)empty(node,"Checking authorized connections…");
  $("conversationOwner").hidden=state.role!=="owner";
  if(!loggedIn()||!state.tenantId)return;
  try{
    const [directory,links]=await Promise.all([api("/v1/session-directory"),
      state.role==="owner"?api("/v1/conversation-links"):Promise.resolve({links:[]})]);
    if(!scopeCurrent(scope))return;
    targets.forEach(node=>node.replaceChildren());
    for(const provider of directory.providers||[]){
      const online=provider.devices.filter(d=>d.online);
      const node=entry(provider.label,online.length?online.map(d=>d.name+(d.lastSuccessfulRunAt?" (last successful run "+dateText(d.lastSuccessfulRunAt)+")":" (no recent execution evidence)")).join(", ")+" · current provider login not verified":"No online compatible worker",
        online.length?"online":"offline");
      targets[0].append(node);
    }
    if(!directory.sessions?.length)empty(targets[1],"No verified resumable sessions reported.");
    for(const session of directory.sessions||[]){
      const node=entry(TOOL_NAMES[session.kind]||session.kind,session.cwd+" · "+dateText(session.updatedAt),session.ready?"ready":"offline");
      if(session.ready&&state.role!=="viewer")action(node,"Continue with approval",async()=>{
        if(!scopeCurrent(scope))return;
        const d=state.devices.find(d=>d.id===session.deviceId);
        if(!fresh(d)||!d.capabilities?.includes(session.kind))throw Error("Refresh the selected worker first.");
        $("deviceSelect").value=session.deviceId;updateProviderOptions();
        $("providerSelect").value=session.kind;$("cwd").value=session.cwd;
        $("sessionId").value=session.sessionId;$("prompt").value="";
        $("modeSelect").value="read_only";navigate("runs");$("prompt").focus();
      });
      targets[1].append(node);
    }
    if(!links.links?.length)empty(targets[2],"No private conversation links saved.");
    for(const link of links.links||[]){
      const node=entry(link.title,link.provider+" · "+(link.project||"No project")+" · Manual link only");
      const url=new URL(link.url);
      if(url.protocol==="https:"&&!url.username&&!url.password){
        const open=create("a","Open original conversation","button secondary");
        open.href=url.href;open.target="_blank";open.rel="noopener noreferrer";node.append(open);
      }
      action(node,"Remove link",async()=>{
        if(!scopeCurrent(scope))return;
        const confirmed=await reviewExact({title:"Remove private conversation link?",description:"The original provider conversation is not deleted.",detail:link.title,buttons:"confirm",confirmLabel:"Remove link"});
        if(!confirmed||!scopeCurrent(scope))return;
        await api("/v1/conversation-links/"+link.id,{method:"DELETE"});
        await loadConversations();
      });
      targets[2].append(node);
    }
  }catch(error){
    if(scopeCurrent(scope))for(const node of targets)empty(node,error.message);
  }
}
function renderAudit(node,record){
  const label=String(record.action||"security event").replaceAll("."," · ");
  const el=entry(label,"Actor: "+(record.actor||"unknown")+
    " · "+dateText(record.created_at));
  if(record.target_id)el.append(create("p",
    "Related request: "+record.target_id,"entry-detail"));
  node.append(el);
}
function render(){
  const {devices,runs,approvals,audit}=state;
  $("statDevices").textContent=String(devices.filter(fresh).length);
  $("statRunning").textContent=String(runs.filter(x=>ACTIVE.has(x.status)).length);
  $("statApprovals").textContent=String(approvals.length);
  $("statCompleted").textContent=String(runs.filter(x=>x.status==="completed").length);
  $("sidePending").textContent=String(approvals.length);
  const recentApprovals=$("overviewApprovals");recentApprovals.replaceChildren();
  if(approvals.length)for(const a of approvals.slice(0,4))renderApproval(recentApprovals,a);
  else empty(recentApprovals,"All caught up. No genuine pending approvals.");
  const recentDevices=$("overviewDevices");recentDevices.replaceChildren();
  if(devices.length)for(const d of devices.slice(0,4))renderDevice(recentDevices,d);
  else empty(recentDevices,"No trusted devices enrolled yet.");
  const recentRuns=$("overviewRuns");recentRuns.replaceChildren();
  if(runs.length)for(const r of runs.slice(0,5))renderRun(recentRuns,r);
  else empty(recentRuns,"No real agent runs have been requested.");
  const fullApprovals=$("approvalList");fullApprovals.replaceChildren();
  if(approvals.length)for(const a of approvals)renderApproval(fullApprovals,a);
  else empty(fullApprovals,"No pending requests. They appear only when agents really ask.");
  const fullRuns=$("runList");fullRuns.replaceChildren();
  if(runs.length)for(const r of runs)renderRun(fullRuns,r);
  else empty(fullRuns,"Run history will appear after a supervised task is requested.");
  const allDevices=$("deviceList");allDevices.replaceChildren();
  if(devices.length)for(const d of devices)renderDevice(allDevices,d);
  else empty(allDevices,"Your account has no enrolled device.");
  const auditList=$("auditList");auditList.replaceChildren();
  if(audit.length)for(const event of audit)renderAudit(auditList,event);
  else empty(auditList,"No server-recorded account actions yet.");
  const select=$("deviceSelect"),previous=select.value;
  select.replaceChildren();
  for(const device of devices.filter(fresh)){
    const option=create("option",device.name+" · "+device.id.slice(0,8));
    option.value=device.id;select.append(option);
  }
  if([...select.options].some(x=>x.value===previous))select.value=previous;
  updateProviderOptions();
  const selected=state.devices.find(x=>x.id===select.value);
  if(!$("cwd").value.trim()&&selected?.workspace_root)
    $("cwd").value=selected.workspace_root;
}

function switchWorkspace(next){
  if(!WORKSPACE_ID.test(next)||!state.workspaces.some(w=>w.tenant_id===next))
    throw Error("Choose an authorized workspace");
  selectWorkspace(next);
  void refresh();
}
function selectWorkspace(next){
  invalidateScope();
  workspaceId=next;
  if(next)sessionStorage.setItem("oagent_active_workspace",next);
  else sessionStorage.removeItem("oagent_active_workspace");
  clearWorkspaceView();
}
function clearWorkspaceView({keepWorkspaces=true}={}){
  state={devices:[],runs:[],approvals:[],audit:[],role:"viewer",
    workspaces:keepWorkspaces?state.workspaces:[],members:[],tenantId:null,billing:null};
  for(const id of ["cwd","prompt","sessionId","generatedInvite","workspaceName"])
    $(id).value="";
  $("inviteResult").hidden=true;
  $("pairPanel").hidden=true;
  $("pairApprove").dataset.fingerprint="";
  render();renderTeam();pillConnection(false);
  for(const id of ["statDevices","statRunning","statApprovals","statCompleted","sidePending"])
    $(id).textContent="—";
  for(const id of ["overviewApprovals","overviewDevices","overviewRuns","approvalList","runList","deviceList","auditList"])
    empty($(id),"Verifying selected workspace…");
  if(navigator.clearAppBadge)void navigator.clearAppBadge().catch(()=>{});
}
function renderTeam(){
  const selector=$("workspaceSwitch");
  const previous=workspaceId||state.tenantId;
  selector.replaceChildren();
  for(const item of state.workspaces){
    const option=create("option",(item.display_name||"Private workspace")+" · "+item.role);
    option.value=item.tenant_id;selector.append(option);
  }
  selector.value=previous;
  if(!selector.value && state.tenantId)selector.value=state.tenantId;
  const active=state.workspaces.find(w=>w.tenant_id===state.tenantId);
  $("teamRole").textContent=(active?.display_name||"Selected workspace")+
    " · "+state.role.toUpperCase();
  if(state.role==="owner"){
    const counts=state.billing?.usage;
    $("billingUsage").textContent=counts?
      "This month: "+counts.requests_this_month+
      " supervised requests · Last 24h: "+counts.requests_last_24_hours+
      " / "+state.billing.limits.runsPerRolling24Hours+
      " · Payment processing: not configured":
      "Usage unavailable. No billing activation has been verified.";
  }
  $("teamAdmin").hidden=state.role!=="owner";
  $("workspaceName").value=active?.display_name||"";
  $("deleteAccount").disabled=state.role!=="owner";
  $("exportAccount").disabled=state.role!=="owner";
  $("pairApprove").disabled=state.role!=="owner";
  $("enableAlerts").disabled=state.role==="viewer";
  for(const element of $("runForm").querySelectorAll("input,select,textarea,button"))
    element.disabled=state.role==="viewer";
  for(const button of document.querySelectorAll('[data-view="audit"]'))
    button.hidden=state.role==="viewer";
  const people=$("teamMemberList");people.replaceChildren();
  if(state.role==="owner"){
    for(const member of state.members){
      const row=entry(member.subject,member.issuer,member.role);
      if(member.role!=="owner"){
        const actions=create("div",undefined,"entry-actions");
        action(actions,"Remove member",async()=>{
          const confirmed=await reviewExact({
            title:"Revoke this member's access?",
            description:"Their access to this shared workspace ends immediately.",
            detail:"Signed identity: "+member.issuer+" / "+member.subject+
              "\nRole: "+member.role,
            buttons:"confirm",confirmLabel:"Remove team member",
          });
          if(!confirmed)return;
          await api("/v1/team/members/remove",{method:"POST",
            body:{issuer:member.issuer,subject:member.subject}});
          notice("Team member access revoked.");await refresh();
        },"danger");
        row.append(actions);
      }
      people.append(row);
    }
    if(!state.members.length)empty(people,"No member records.");
  }
}

async function inspectPairing(){
  if(!pendingPair)return;
  if(!/^oen_[A-Za-z0-9_-]{43}$/.test(pendingPair)){
    pendingPair=null;sessionStorage.removeItem("oagent_pending_pair");
    notice("Invalid pairing link. Create a new enrollment on your computer.",true);
    return;
  }
  try{
    const item=await api("/v1/devices/enrollments/inspect",{
      method:"POST",body:{pairingToken:pendingPair},
    });
    if(item.approved){
      pendingPair=null;sessionStorage.removeItem("oagent_pending_pair");
      notice("This device has already been approved.");
      return;
    }
    $("pairPanel").hidden=false;
    $("pairDescription").textContent="Device: "+item.name+
      " · Confirm the fingerprint matches what your computer displays.";
    $("pairFingerprint").textContent="Fingerprint: "+item.fingerprint;
    $("pairApprove").dataset.fingerprint=item.fingerprint;
  }catch(error){
    pendingPair=null;sessionStorage.removeItem("oagent_pending_pair");
    $("pairPanel").hidden=true;notice(error.message,true);
  }
}
async function refresh(){
  if(!loggedIn()||refreshing||document.hidden)return;
  const scope=captureScope();
  refreshing=true;$("refresh").disabled=true;
  try{
    const me=await api("/v1/me");
    if(!scopeCurrent(scope))return;
    if(!me.tenantId|| (scope.workspace&&me.tenantId!==scope.workspace) || !["owner","operator","viewer"].includes(me.role))
      throw Error("Account workspace role was not verified.");
    const [deviceData,runData,approvalData,auditData,workspaceData,memberData,billingData]=await Promise.all([
      api("/v1/devices"),api("/v1/runs"),api("/v1/approvals"),
      me.role==="viewer"?Promise.resolve({events:[]}):api("/v1/audit"),
      api("/v1/team/workspaces"),
      me.role==="owner"?api("/v1/team/members"):Promise.resolve({members:[]}),
      me.role==="owner"?api("/v1/billing/usage"):Promise.resolve(null),
    ]);
    if(!scopeCurrent(scope))return;
    state={
      tenantId:me.tenantId,role:me.role,
      devices:Array.isArray(deviceData.devices)?deviceData.devices:NONE,
      runs:Array.isArray(runData.runs)?runData.runs:NONE,
      approvals:Array.isArray(approvalData.approvals)?approvalData.approvals:NONE,
      audit:Array.isArray(auditData.events)?auditData.events:NONE,
      workspaces:Array.isArray(workspaceData.workspaces)?workspaceData.workspaces:NONE,
      members:Array.isArray(memberData.members)?memberData.members:NONE,
      billing:billingData,
    };
    render();renderTeam();pillConnection(true);showAuth(true);
    enableCloud(me.role==="owner"&&me.capabilities?.includes("cloud_ai"));
    if(typeof activeView!=="undefined"&&activeView==="conversations")void loadConversations();
    if(navigator.setAppBadge){
      void navigator.setAppBadge(state.approvals.length).catch(()=>{});
    }
  }catch(error){
    if(!scopeCurrent(scope))return;
    pillConnection(false);
    // An unavailable provider must never be displayed as zero approved tasks.
    for(const id of ["statDevices","statRunning","statApprovals","statCompleted"])
      $(id).textContent="—";
    $("sidePending").textContent="!";
    if(workspaceId && /Workspace membership or permission required/.test(error.message)){
      selectWorkspace(null);
      notice("Shared workspace access changed. Switched to private workspace.",true);
      void refresh();
    }else notice("Unable to verify current workspace: "+error.message,true);
  }finally{
    if(scopeCurrent(scope)){refreshing=false;$("refresh").disabled=false;}
  }
}
function disconnect(){
  invalidateScope();
  accessToken=null;expiresAt=0;
  workspaceId=null;sessionStorage.removeItem("oagent_active_workspace");
  showAuth(false);clearWorkspaceView({keepWorkspaces:false});
}
function b64ToBytes(value){
  const raw=value.replace(/-/g,"+").replace(/_/g,"/");
  const padded=raw.padEnd(Math.ceil(raw.length/4)*4,"=");
  return Uint8Array.from(atob(padded),char=>char.charCodeAt(0));
}
async function enableAlerts(){
  if(!loggedIn())throw Error("Sign in first to enable your private alerts.");
  if(!("Notification" in window)||!("serviceWorker" in navigator)||
      !("PushManager" in window))
    throw Error("This browser does not support standard web push. On iPhone, install the app to your Home Screen.");
  const permission=await Notification.requestPermission();
  if(permission!=="granted")throw Error("Browser notification permission was not granted.");
  const push=await api("/v1/push/config");
  if(!push.enabled||!push.vapidPublicKey)
    throw Error("Approval alerts are not configured on this O-AGENT server.");
  const service=await navigator.serviceWorker.ready;
  let subscription=await service.pushManager.getSubscription();
  if(!subscription){
    subscription=await service.pushManager.subscribe({
      userVisibleOnly:true,applicationServerKey:b64ToBytes(push.vapidPublicKey),
    });
  }
  const saved=await api("/v1/push/subscriptions",{
    method:"POST",body:subscription.toJSON(),
  });
  if(saved.subscribed){
    $("enableAlerts").textContent="Alerts enabled for this device";
    notice("Private approval alerts enabled. Delivery depends on the browser and network.");
  }
}
async function disableAlerts(){
  if(!loggedIn())throw Error("Sign in to change browser notifications.");
  if(!("serviceWorker" in navigator))return;
  const service=await navigator.serviceWorker.ready;
  const subscription=await service.pushManager?.getSubscription();
  if(!subscription)return;
  await api("/v1/push/subscriptions",{
    method:"DELETE",body:{endpoint:subscription.endpoint},
  });
  await subscription.unsubscribe();
  $("enableAlerts").textContent="Enable approval alerts";
  notice("Approval alerts are disabled on this phone.");
}
async function signOut(){
  // Do not leave another user's notifications on a shared browser.
  try{await disableAlerts();}catch{
    notice("Push service could not be unsubscribed. Review notification permissions.",true);
  }
  const endpoint=config?.logoutEndpoint;
  disconnect();
  sessionStorage.removeItem("oagent_pending_pair");
  if(endpoint){
    const target=new URL(endpoint);
    target.searchParams.set("client_id",config.clientId);
    target.searchParams.set("post_logout_redirect_uri",config.redirectUri);
    location.assign(target.href);
  }else notice("Signed out locally; identity provider logout is not configured.");
}
async function exportMyAccount(){
  if(!loggedIn())throw Error("Sign in securely to export your own workspace");
  const data=await api("/v1/account/export");
  if(data.format!=="oagent-tenant-export-v1")
    throw Error("Unexpected data export format");
  const blob=new Blob([JSON.stringify(data,null,2)],{
    type:"application/json;charset=utf-8",
  });
  const target=URL.createObjectURL(blob);
  const link=document.createElement("a");
  link.href=target;
  link.download="oagent-workspace-"+new Date().toISOString().slice(0,10)+".json";
  document.body.append(link);
  try{link.click();}
  finally{
    link.remove();
    setTimeout(()=>URL.revokeObjectURL(target),60000);
  }
  notice("Your private workspace export was prepared on this device.");
}
async function deleteMyAccount(){
  const phrase=$("deletePhrase").value;
  if(phrase!=="DELETE_MY_OAGENT_WORKSPACE"||!$("ackLocalData").checked)
    throw Error("Type the exact confirmation and acknowledge remaining local data.");
  await api("/v1/account/delete",{
    method:"POST",body:{confirmation:phrase,acknowledgeLocalData:true},
  });
  $("deleteDialog").close();
  $("deletePhrase").value="";
  $("ackLocalData").checked=false;
  disconnect();
  $("authHint").textContent="Your server-side workspace data was deleted. Provider accounts, local files and backups are separate.";
  $("signIn").disabled=false;
}
async function bootstrap(){
  const hash=location.hash.startsWith("#pair=")?
    location.hash.slice("#pair=".length):null;
  if(hash){
    pendingPair=decodeURIComponent(hash);
    sessionStorage.setItem("oagent_pending_pair",pendingPair);
    history.replaceState(null,"",location.pathname+location.search);
  }
  const requestedView=new URL(location.href).searchParams.get("view");
  if(["overview","approvals","runs","devices","audit","team"].includes(requestedView)){
    navigate(requestedView);
  }
  try{
    const response=await fetch("/v1/public-config",{cache:"no-store"});
    config=await response.json();
    if(!response.ok)throw Error("Workspace configuration unavailable");
    $("signIn").disabled=!config.authEnabled;
    let available=0;
    for (const [platform,id] of [["android","androidDownload"],["ios","iosDownload"]]) {
      const link=$(id);
      const value=config.downloads?.[platform];
      try {
        const url=new URL(value);
        if(url.protocol!=="https:"||url.username||url.password)throw Error("Untrusted download URL");
        link.href=url.href;link.hidden=false;available++;
      } catch {
        link.hidden=true;link.removeAttribute("href");
      }
    }
    $("downloadHint").textContent=available?
      "Choose an available platform. If your device is not listed, use the web app.":
      "No native release is published for this service yet. Use the web app.";

    $("authHint").textContent=config.authEnabled?
      "Your administrator's identity provider manages your secure sign-in.":
      "Authentication is not configured on this server. Contact your administrator.";
    await exchangeCallback();
    if(loggedIn()){
      showAuth(true);
      await refresh();
      await inspectPairing();
    }
  }catch(error){
    $("signIn").disabled=!config?.authEnabled;
    $("authHint").textContent=error.message;
    $("downloadHint").textContent="App downloads could not be verified. Try reloading.";
    notice(error.message,true);
  }
}
for(const btn of document.querySelectorAll("[data-view]"))
  btn.addEventListener("click",()=>navigate(btn.dataset.view));
for(const btn of document.querySelectorAll("[data-go]"))
  btn.addEventListener("click",()=>navigate(btn.dataset.go));

$("workspaceSwitch").addEventListener("change",event=>{
  try{switchWorkspace(event.target.value);}
  catch(error){notice(error.message,true);}
});
$("joinTeamForm").addEventListener("submit",event=>{
  event.preventDefault();
  const button=event.currentTarget.querySelector("button");button.disabled=true;
  void (async()=>{
    const inviteToken=$("joinToken").value.trim();
    const result=await api("/v1/team/join",{method:"POST",body:{inviteToken}});
    $("joinToken").value="";
    notice("Team joined. Verify your role before requesting work.");
    if(!WORKSPACE_ID.test(result.workspaceId))throw Error("Invalid joined workspace.");
    selectWorkspace(result.workspaceId);
    await refresh();navigate("team");
  })().catch(error=>notice(error.message,true)).finally(()=>{button.disabled=false;});
});
$("workspaceNameForm").addEventListener("submit",event=>{
  event.preventDefault();
  const button=event.currentTarget.querySelector("button");button.disabled=true;
  void api("/v1/team/settings",{method:"POST",
    body:{name:$("workspaceName").value.trim()}})
    .then(()=>{notice("Workspace name updated.");return refresh();})
    .catch(error=>notice(error.message,true))
    .finally(()=>{button.disabled=false;});
});
$("inviteTeamForm").addEventListener("submit",event=>{
  event.preventDefault();
  const button=event.currentTarget.querySelector("button");button.disabled=true;
  void api("/v1/team/invites",{method:"POST",
    body:{role:$("teamInviteRole").value}})
    .then(result=>{
      $("generatedInvite").value=result.inviteToken;
      $("inviteResult").hidden=false;
      notice("15-minute invitation created. Share it only with the intended teammate.");
    }).catch(error=>notice(error.message,true))
    .finally(()=>{button.disabled=false;});
});
$("copyTeamInvite").addEventListener("click",()=>{
  const value=$("generatedInvite").value;
  if(!/^oti_[A-Za-z0-9_-]{43}$/.test(value))return;
  void navigator.clipboard.writeText(value)
    .then(()=>notice("Invitation copied privately."))
    .catch(()=>notice("Copy unavailable. Select the invitation manually.",true));
});

$("refreshConversations").addEventListener("click",()=>void loadConversations());
$("conversationForm").addEventListener("submit",async event=>{
  event.preventDefault();const scope=captureScope();
  if(state.role!=="owner")return;
  try{
    await api("/v1/conversation-links",{method:"POST",body:{provider:$("chatProvider").value,title:$("chatTitle").value,project:$("chatProject").value,url:$("chatUrl").value}});
    if(!scopeCurrent(scope))return;
    $("conversationForm").reset();await loadConversations();
  }catch(error){if(scopeCurrent(scope))notice(error.message,true);}
});
$("signIn").addEventListener("click",()=>void authorize().catch(e=>notice(e.message,true)));
$("enableAlerts").addEventListener("click",()=>{
  const btn=$("enableAlerts");btn.disabled=true;
  void enableAlerts().catch(error=>notice(error.message,true)).finally(()=>{
    btn.disabled=false;
  });
});
if("serviceWorker" in navigator){
  navigator.serviceWorker.addEventListener("message",event=>{
    if(event.data?.type==="oagent-review-runs"){navigate("runs");void refresh();}
    if(event.data?.type==="oagent-review-approvals"){
      navigate("approvals");void refresh();
    }
  });
}
$("signOut").addEventListener("click",()=>void signOut().catch(e=>notice(e.message,true)));
$("disableAlerts").addEventListener("click",()=>void disableAlerts().catch(e=>notice(e.message,true)));
$("refreshAudit").addEventListener("click",refresh);
$("exportAccount").addEventListener("click",()=>{
  const button=$("exportAccount");
  button.disabled=true;
  void exportMyAccount().catch(e=>notice(e.message,true))
    .finally(()=>{button.disabled=false;});
});
$("deleteAccount").addEventListener("click",()=>{
  $("deletePhrase").value="";$("ackLocalData").checked=false;
  $("deleteConfirm").disabled=true;
  $("deleteDialog").showModal();
});
const checkDelete=()=>{
  $("deleteConfirm").disabled=$("deletePhrase").value!=="DELETE_MY_OAGENT_WORKSPACE"||
    !$("ackLocalData").checked;
};
$("deletePhrase").addEventListener("input",checkDelete);
$("ackLocalData").addEventListener("change",checkDelete);
$("deleteCancel").addEventListener("click",()=>$("deleteDialog").close());
$("deleteConfirm").addEventListener("click",async()=>{
  const btn=$("deleteConfirm");btn.disabled=true;
  try{await deleteMyAccount();}
  catch(e){notice(e.message,true);checkDelete();}
});
$("menuButton").addEventListener("click",()=>$("sidebar").classList.toggle("open"));
$("refresh").addEventListener("click",refresh);
$("refreshApprovals").addEventListener("click",refresh);
$("deviceSelect").addEventListener("change",()=>{
  const selected=state.devices.find(x=>x.id===$("deviceSelect").value);
  $("cwd").value=selected?.workspace_root||"";
  updateProviderOptions();
});
$("runForm").addEventListener("submit",event=>
  void startSupervisedRun(event).catch(e=>notice(e.message,true)));
$("pairCancel").addEventListener("click",()=>{
  pendingPair=null;sessionStorage.removeItem("oagent_pending_pair");
  $("pairPanel").hidden=true;notice("Device pairing dismissed.");
});
$("pairApprove").addEventListener("click",async()=>{
  if(!pendingPair)return;
  const button=$("pairApprove");button.disabled=true;
  try{
    const verified=await api("/v1/devices/enrollments/inspect",{
      method:"POST",body:{pairingToken:pendingPair}});
    if(verified.fingerprint!==button.dataset.fingerprint)
      throw Error("The device public key changed. Generate a new pairing link.");
    const consent=await reviewExact({
      title:"Approve this exact device?",
      description:"Only approve a device that you personally own or administer.",
      detail:"Device: "+verified.name+"\nFingerprint: "+verified.fingerprint+
        "\n\nThis authorizes one signing key; it does not automatically grant agent tool access.",
      buttons:"confirm",confirmLabel:"Enroll this device",
    });
    if(!consent)return;
    await api("/v1/devices/enrollments/approve",{
      method:"POST",body:{pairingToken:pendingPair,
        expectedFingerprint:verified.fingerprint},
    });
    pendingPair=null;sessionStorage.removeItem("oagent_pending_pair");
    $("pairPanel").hidden=true;
    notice("Device approved. Its worker can now finish enrollment.");
    await refresh();
  }catch(error){notice(error.message,true);}
  finally{button.disabled=false;}
});
document.addEventListener("visibilitychange",()=>{if(!document.hidden)void refresh();});
setInterval(()=>{if(loggedIn())void refresh();},12000);
if("serviceWorker" in navigator){
  navigator.serviceWorker.register("/sw.js",{scope:"/"}).catch(()=>{
    // Installability is optional. Security-critical API calls work without SW.
  });
}
void bootstrap();
