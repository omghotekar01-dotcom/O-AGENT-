import test from "node:test";
import assert from "node:assert/strict";
import {readMcpResponse} from "./mcp-response.mjs";
test("MCP HTTP response reader handles JSON and SSE with CRLF and notifications",async()=>{
  const reply={jsonrpc:"2.0",id:1,result:{ok:true}};
  assert.deepEqual(await readMcpResponse(new Response(JSON.stringify(reply),{headers:{"content-type":"application/json"}})),reply);
  const stream=": heartbeat\r\n\r\nevent: message\r\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\"}\r\n\r\nevent: message\r\ndata: "+JSON.stringify(reply)+"\r\n\r\n";
  assert.deepEqual(await readMcpResponse(new Response(stream,{headers:{"content-type":"text/event-stream"}})),reply);
  await assert.rejects(readMcpResponse(new Response("data: "+JSON.stringify({...reply,id:2})+"\n\n",{headers:{"content-type":"text/event-stream"}})),/exactly one/);
});
