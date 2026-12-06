// Streamable HTTP permits either JSON or an SSE message for a request.
export async function readMcpResponse(response){
  const type=response.headers.get("content-type")||"";
  if(type.includes("application/json"))return response.json();
  if(!type.includes("text/event-stream"))throw Error("Unexpected MCP response type: "+type);
  const raw=await response.text();
  const messages=raw.split(/\r?\n\r?\n/).flatMap(frame=>{
    const data=frame.split(/\r?\n/).filter(line=>line.startsWith("data:"))
      .map(line=>line.slice(5).replace(/^ /,"")).join("\n");
    return data?[JSON.parse(data)]:[];
  });
  const replies=messages.filter(message=>message.jsonrpc==="2.0"&&message.id===1);
  if(replies.length!==1)throw Error("Expected exactly one MCP response for request 1");
  return replies[0];
}
