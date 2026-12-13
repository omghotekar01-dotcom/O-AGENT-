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
