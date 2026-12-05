import test from "node:test";
import assert from "node:assert/strict";
import {providerExecutionEvidence} from "../src/session-directory.mjs";
test("provider evidence is scoped to the exact worker and provider and never infers login",()=>{
  const rows=[
    {device_id:"a",kind:"claude_agent_turn",status:"failed",updated_at:"2026-12-05T10:00:00Z"},
    {device_id:"b",kind:"claude_agent_turn",status:"completed",updated_at:"2026-12-05T09:00:00Z"},
    {device_id:"a",kind:"claude_agent_turn",status:"completed",updated_at:"2026-12-04T10:00:00Z"},
    {device_id:"a",kind:"copilot_sdk_turn",status:"completed",updated_at:"2026-12-05T09:30:00Z"},
  ];
  assert.deepEqual(providerExecutionEvidence(rows,"a","claude_agent_turn"),{
    lastSuccessfulRunAt:"2026-12-04T10:00:00Z",lastReportedStatus:"failed"});
  assert.equal(providerExecutionEvidence(rows,"b","copilot_sdk_turn").lastSuccessfulRunAt,null);
});
