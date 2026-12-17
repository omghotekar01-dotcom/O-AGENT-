import test from "node:test";
import assert from "node:assert/strict";
import { ScreenShare } from "../apps/control-plane/src/screen-share.mjs";

const frame = Buffer.concat([Buffer.from([0xff,0xd8]), Buffer.alloc(120,0x22), Buffer.from([0xff,0xd9])]);
test("screen capture is disabled until human-enabled owner session and only accepts JPEG frames", () => {
  let clock=10000;
  const share=new ScreenShare({now:()=>clock});
  assert.equal(share.status().capturing,false);
  assert.throws(()=>share.frame(),/No fresh/);
  const started=share.start();
  assert.equal(started.capturing,true);
  assert.ok(started.captureToken.length>=40);
  assert.equal(started.fresh,false);
  assert.throws(()=>share.start(),/already active/);
  assert.throws(()=>share.publish("wrong",frame),/Invalid capture-session/);
  assert.throws(()=>share.publish(started.captureToken,Buffer.alloc(120)),/bounded JPEG/);
  assert.throws(()=>share.publish(started.captureToken,Buffer.alloc(240001)),/bounded JPEG/);
  const accepted=share.publish(started.captureToken,frame);
  assert.equal(accepted.frameSequence,1);
  assert.deepEqual(share.frame().bytes,frame);
  assert.equal(share.frameSince(1),null, "unchanged frame must return 204 in HTTP API");
  assert.equal(share.frameSince(0).sequence,1);
  assert.equal(share.status().fresh,true);
  assert.throws(()=>share.publish(started.captureToken,frame),/capture rate/);
  clock+=600;
  assert.equal(share.publish(started.captureToken,frame).frameSequence,2);
  clock+=4100;
  assert.equal(share.status().fresh,false);
  assert.throws(()=>share.frame(),/No fresh/);
  assert.equal(share.stop().capturing,false);
  assert.throws(()=>share.publish(started.captureToken,frame),/No active/);
});
test("capture lease expires on server without retaining stale screenshots",()=>{
  let now=25000;const share=new ScreenShare({now:()=>now});
  const start=share.start();share.publish(start.captureToken,frame);
  now+=31*60*1000;
  assert.equal(share.status().capturing,false);
  assert.throws(()=>share.frame(),/No fresh/);
  const newLease=share.start();assert.notEqual(newLease.captureToken,start.captureToken);
});

test("new frame arrives at responsive capture interval, stale frames never reused",()=>{
  let now=100000;
  const share=new ScreenShare({now:()=>now});
  const started=share.start();
  share.publish(started.captureToken,frame);
  now+=179;
  assert.throws(()=>share.publish(started.captureToken,frame),/capture rate/);
  now+=2;
  assert.equal(share.publish(started.captureToken,frame).frameSequence,2);
  assert.equal(share.frameSince(2),null);
  now+=4001;
  assert.throws(()=>share.frameSince(2),/No fresh/);
});


test("capture source type is validated for direct single-monitor screen touch",()=>{
  const sharing=new ScreenShare({now:()=>200000});
  assert.throws(()=>sharing.start({displaySurface:"secret_window"}),
    /Invalid selected/);
  assert.throws(()=>sharing.start({displaySurface:"monitor",sourceWidth:20000}),
    /Invalid selected/);
  const session=sharing.start({
    displaySurface:"monitor",sourceWidth:1920,sourceHeight:1080,
  });
  assert.equal(session.displaySurface,"monitor");
  assert.equal(session.sourceWidth,1920);
  assert.equal(session.sourceHeight,1080);
  sharing.stop();
  assert.equal(sharing.start().displaySurface,"unknown");
});

test("owner-selected long viewing duration is bounded and never renewed by frames",()=>{
  let now=100000;const share=new ScreenShare({now:()=>now});
  for(const durationMinutes of [0,31,481,"480",Infinity]){
    assert.throws(()=>share.start({durationMinutes}),/duration/);
  }
  const started=share.start({durationMinutes:480});
  assert.equal(started.durationMinutes,480);
  assert.equal(started.reason,"waiting_for_first_frame");
  now+=31*60*1000;
  share.publish(started.captureToken,frame);
  assert.equal(share.status().reason,"live");
  assert.equal(share.status().expiresAt,started.expiresAt);
  now+=4001;
  assert.equal(share.status().reason,"stale_frame");
  assert.throws(()=>share.frame(),/No fresh/);
  share.publish(started.captureToken,frame);
  assert.equal(share.status().fresh,true);
  now=Date.parse(started.expiresAt);
  assert.equal(share.status().reason,"expired");
  assert.throws(()=>share.publish(started.captureToken,frame),/No active/);
});
test("long sharing can be explicitly stopped before expiry",()=>{
  const share=new ScreenShare({now:()=>100000});
  const started=share.start({durationMinutes:240});
  share.publish(started.captureToken,frame);
  assert.equal(share.stop().reason,"stopped");
  assert.throws(()=>share.frame(),/No fresh/);
  assert.throws(()=>share.publish(started.captureToken,frame),/No active/);
});

test("a new capture cannot reuse an old viewer's equal sequence",()=>{
  let now=100000;
  const share=new ScreenShare({now:()=>now});
  const first=share.start();share.publish(first.captureToken,frame);
  share.stop();now+=1000;
  const second=share.start();share.publish(second.captureToken,frame);
  assert.notEqual(first.captureId,second.captureId);
  assert.notEqual(second.captureId,second.captureToken);
  assert.equal(share.frameSince(1,second.captureId),null);
  assert.equal(share.frameSince(1,first.captureId).captureId,second.captureId);
});
