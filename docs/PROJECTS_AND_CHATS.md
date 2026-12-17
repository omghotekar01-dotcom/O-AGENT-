# Projects & chats

Open **Agents → Projects & chats** or use the shortcut under **Sessions**.
Select a provider and a project. Search the title or folder, then open a
conversation to search its message text. The archive never connects to a
screen, reads browser cookies or requests a provider password.

## Signed worker

Update both the server and worker before using a new mobile build. Start
`START-O-AGENT.cmd --providers`, select only the providers you use and choose
whether to share session metadata. The next prompt separately asks for text.
Only consent if you trust your private server with message contents. Prompts
and replies can contain sensitive material. Data is stored in PostgreSQL and
may also be present in database backups.

- Codex uses the existing enrolled-project snapshots, up to 10 threads and 20
  recent messages per thread per worker. A title can exist without readable text.
- Claude Code uses getSessionMessages in the verified project directory.
  Copilot uses the SDK's persisted-event reader without opening or resuming a
  session. Unsupported or inaccessible history remains empty. The worker
  selects user and assistant text, excluding tool payloads and reasoning.
- Discovery runs at most once per 90 seconds while the worker is idle. Up to
  40 SDK sessions per worker are shared, split evenly when both are enabled.
  Each includes up to 80 recent messages, 8,000 characters per message and
  about 42 KB total. Copilot considers the latest 250 events. Text can be partial.
- Only the workspace owner can retrieve the new SDK text. After five minutes
  without a fresh snapshot the server stops serving it. Restarting the updated
  worker clears its prior SDK snapshot before resync. Revoking a device deletes
  its SDK snapshot. Completed O-AGENT runs are independent history.
- Use **Sessions** to send follow-ups on verified, online coding sessions.

## Personal exports

Choose **Import ZIP or JSON** on a signed-in owner phone. Review the source
and count before saving. Parsing happens locally. Only selected text, titles,
provider, source IDs, project labels and dates go to the private server.
Use a trusted export under 64 MiB for both the archive and extracted JSON.
The importer reads conversations.json, numbered conversation files, optional
projects.json, and supported MyActivity.json entries. No other files are saved.

- ChatGPT reads the selected conversation branch when present. Exported
  project names or IDs are used if available. Hidden messages, images,
  attachments, and unsupported content types are excluded.
- Claude reads chat_messages and project associations when supplied.
- Gemini supports English "Prompted " activity entries with a Gemini header
  and timestamp. These are prompt records only. No reply is inferred.

Imports are read-only snapshots. Refresh the source export to pick up changes.
Matching provider and conversation IDs merge within the same owner workspace.
Older dated records are skipped. An import can finish partially across batches.
Retrying is safe for matching IDs. Entries larger than 3.9 MB are skipped.
A missing item in a newer export does not remove an old copy. Use the trash
button inside a chat to remove the server copy without changing the original.
MCP workspace tools and separate API chats do not grant consumer account access.

## Share selected messages over MCP or HTTPS

Update the private server and app together. Sign in as the workspace owner.
In **Agents → Projects & chats → Connect MCP**, copy the server URL.
Use a compatible Streamable HTTP client with network access to that URL and
an authorized OAuth client on your O-AGENT issuer. Grant the O-AGENT API
audience and both `oagent-read` and `oagent-operate` only to a trusted client.
These permissions also allow other workspace tools including run requests.
A hosted client may be unable to reach a private tailnet address.

Call `oagent_share_messages` with the following example after reviewing the
exact payload. An authorized integration can instead POST the same JSON to
`/v1/original-chats/share` with its OIDC bearer token and JSON content type.
For a non-default workspace pass workspaceId in MCP or X-OAgent-Workspace
on HTTPS. Never put tokens in messages or prompts.

```json
{
  "provider": "ChatGPT",
  "conversationKey": "notes-72a",
  "eventId": "turn-1",
  "project": "Notes",
  "title": "Design review",
  "messages": [
    {"role": "user", "text": "Which screen should we review?"},
    {"role": "assistant", "text": "Start with the agent directory."}
  ]
}
```

Check for a receipt with saved equal to 2. Pull down to refresh, or wait
30 seconds with the page active. Open Notes and check the Shared via MCP/API
label. The client supplies the provider label and text. O-AGENT cannot verify
their provenance, backfill the provider account or send replies to that thread.
Review the payload, as a model may paraphrase selected text.

Send batches sequentially, keeping the provider, conversationKey, title and
project stable. Use a fresh eventId per batch and reuse it for an exact retry.
A duplicate returns saved equal to 0. A conflicting retry fails. Each batch
allows 1–20 visible messages, 24,000 characters each and 128,000 bytes total.
Start a new thread before 12,000 messages or 3.9 MB including metadata.
Deleting a copy removes its duplicate tracking. Stop sending before removal.
