import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";

function publisher(){
  const pending=[],uploads=[],stops=[],tracks=[],elements={};
  const element=id=>elements[id]??={addEventListener(event,fn){this[event]=fn;}};
  element("token").value="x".repeat(32);
  element("duration").value="30";
  Object.assign(element("video"),{videoWidth:640,videoHeight:480,play:async()=>{}});
  const canvas={getContext:()=>({drawImage(){}}),toBlob:fn=>pending.push(fn)};
  let sequence=0;
  const window=element("window");
  runInNewContext(readFileSync("apps/control-plane/public/screen-capture.js","utf8"),{
    document:{getElementById:element,createElement:()=>canvas},window,
    navigator:{mediaDevices:{async getDisplayMedia(){
      const track={readyState:"live",stop(){this.readyState="ended";},
        addEventListener(event,fn){this[event]=fn;}};
      tracks.push(track);
      return {getTracks:()=>[track],getVideoTracks:()=>[track]};
    }}},
    performance,AbortSignal,clearInterval(){},setInterval(){return 1;},
    async fetch(path,{headers,body}){
      if(path.endsWith("/start")){
        const n=++sequence;
        return Response.json({captureToken:"lease"+n,captureId:"id"+n,expiresAt:"2030-01-01"});
      }
      if(path.endsWith("/stop"))stops.push(headers["X-OAGENT-Capture-Id"]);
      if(path.endsWith("/frame"))uploads.push([headers["X-OAGENT-Capture-Token"],body]);
      return Response.json({});
    },
  });
  return {pending,uploads,stops,tracks,window,elements};
}
const flush=()=>new Promise(done=>setImmediate(done));

test("old display encoding and ended callbacks cannot cross a restart",async()=>{
  const {pending,uploads,stops,tracks,elements}=publisher();
  const first=elements.start.click();
  await flush();
  await elements.stop.click();
  const second=elements.start.click();
  await flush();
  tracks[0].ended();
  pending[0]({size:123,source:"old"});
  await first;
  assert.deepEqual(uploads,[]);
  assert.deepEqual(stops,["id1"]);
  pending[1]({size:123,source:"new"});
  await second;
  assert.equal(uploads.length,1);
  assert.equal(uploads[0][0],"lease2");
  assert.equal(uploads[0][1].source,"new");
});

test("pagehide stops local tracks and targets only the active capture",async()=>{
  const {pending,uploads,stops,tracks,window,elements}=publisher();
  const first=elements.start.click();
  await flush();
  window.pagehide();
  pending[0]({size:123});
  await first;
  assert.equal(tracks[0].readyState,"ended");
  assert.deepEqual(stops,["id1"]);
  assert.deepEqual(uploads,[]);
});
