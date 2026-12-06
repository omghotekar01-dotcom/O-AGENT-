import test from "node:test";
import assert from "node:assert/strict";
import {validateSdkSnapshot} from "../src/sdk-session-snapshots.mjs";
const kind="claude_agent_turn",row={kind,sessionId:"existing-sdk-session-123",cwd:"/work/project",title:"Existing task",modifiedAt:null};
test("signed snapshot accepts only enabled SDK metadata inside the enrolled project",()=>{
  const valid=validateSdkSnapshot({kinds:[kind],sessions:[{...row,transcript:"private"}]},"/work",[kind]);
  assert.equal(valid.sessions[0].sessionId,row.sessionId);
  assert.equal("transcript" in valid.sessions[0],false);
  for(const item of [{...row,cwd:"/Work/project"},{...row,cwd:"/work/../private"},{...row,kind:"copilot_sdk_turn"},{...row,sessionId:"bad"}])
    assert.throws(()=>validateSdkSnapshot({kinds:[kind],sessions:[item]},"/work",[kind]),/Invalid SDK/);
  assert.throws(()=>validateSdkSnapshot({kinds:[kind],sessions:[row,row]},"/work",[kind]),/Duplicate/);
  assert.throws(()=>validateSdkSnapshot({kinds:[kind],sessions:[row]},"/work",[]),/Invalid SDK/);
});
