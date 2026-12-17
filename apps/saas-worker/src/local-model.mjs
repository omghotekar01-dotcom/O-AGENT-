// Deliberately text-only: no filesystem, shell, tool invocation or network
// destinations supplied by the caller/model. Ollama must be locally installed.
const ORIGIN="http://127.0.0.1:11434";
const fail=message=>Object.assign(Error(message),{safe:true});
const modelName=env=>{
  const name=env.OAGENT_LOCAL_MODEL;
  if(env.OAGENT_ENABLE_LOCAL_AI!=="1"||env.OLLAMA_NO_CLOUD!=="1"||
      typeof name!=="string"||!/^[a-z0-9][a-z0-9._-]*:[a-z0-9][a-z0-9._-]*$/i.test(name)||
      /cloud|remote/i.test(name))
    throw fail("Local AI is disabled or the offline model configuration is invalid");
  return name;
};
async function request(path,{fetchImpl,signal,body,timeout,maxBytes}){
  const deadline=AbortSignal.timeout(timeout);
  const bounded=signal?AbortSignal.any([signal,deadline]):deadline;
  try{
    const response=await fetchImpl(ORIGIN+path,{
      method:body?"POST":"GET",redirect:"error",cache:"no-store",
      headers:{"accept":"application/json",...(body?{"content-type":"application/json"}:{})},
      ...(body?{body:JSON.stringify(body)}:{}),signal:bounded,
    });
    if(!response.ok||!response.body)throw Error("Unavailable");
    const reader=response.body.getReader(),decoder=new TextDecoder("utf-8",{fatal:true});
    let size=0,text="";
    try{
      for(;;){
        const {done,value}=await reader.read();
        if(done)break;
        size+=value.byteLength;
        if(size>maxBytes){await reader.cancel();throw Error("Oversized response");}
        text+=decoder.decode(value,{stream:true});
      }
      text+=decoder.decode();
    }finally{reader.releaseLock();}
    if(bounded.aborted)throw Error("Cancelled");
    return JSON.parse(text);
  }catch{
    throw fail("Local model unavailable, cancelled, or returned an invalid response");
  }
}
export async function checkLocalModel({env=process.env,fetchImpl=fetch,signal}={}){
  const model=modelName(env);
  const result=await request("/api/tags",{fetchImpl,signal,timeout:5000,maxBytes:262144});
  const found=Array.isArray(result?.models)&&result.models.find(m=>
    m?.name===model&&Number.isSafeInteger(m.size)&&m.size>0&&
    /^[a-f0-9]{64}$/i.test(m.digest||"")&&
    m.details?.format==="gguf"&&!m.remote_host&&!m.remote_model);
  if(!found)throw fail("Configured local GGUF model is not installed");
  return model;
}
export async function runLocalModel(task,{env=process.env,fetchImpl=fetch,signal,sendUpdate=async()=>{}}={}){
  const {mode,prompt,sessionId}=task?.parameters||{};
  if(task?.kind!=="local_ai_turn"||mode!=="read_only"||sessionId!=null||
      typeof prompt!=="string"||!prompt.trim()||prompt.length>4000)
    throw fail("Local AI only accepts fresh read-only text tasks");
  const model=await checkLocalModel({env,fetchImpl,signal});
  await sendUpdate({type:"status",text:"Running an approved prompt on the local model"});
  const result=await request("/api/generate",{
    fetchImpl,signal,timeout:180000,maxBytes:131072,
    body:{model,prompt,stream:false,options:{num_predict:1024,num_ctx:4096}},
  });
  if(result?.done!==true||result.model!==model||typeof result.response!=="string"||
      !result.response.trim()||result.remote_host||result.remote_model)
    throw fail("Local model did not confirm a completed text response");
  const response=result.response.slice(0,2400);
  const truncated=result.response.length>response.length||result.done_reason==="length";
  await sendUpdate({type:"turn_completed",text:truncated?"Local model completed with output limit":"Local model completed"});
  return {providerStatus:"completed",model,response,truncated};
}
