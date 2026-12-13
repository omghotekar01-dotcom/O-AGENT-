> Current native chat sync and owner imports are described in [Projects & chats](PROJECTS_AND_CHATS.md). Earlier milestones below describe previous builds.

# O-AGENT universal AI operations — product direction (2026-12-05)

This extends the existing agent-first product contract; it is not a statement of completed functionality.

## Goal
One native phone application that manages owned AI work, authorized computers, project sessions, prompts, approvals and independently executed AI tasks. Preserve existing secure pilot and legacy gateway until migration is verified.

## Implemented in this increment
- MCP discovery of enrolled devices and real supported sessions; readiness based on reported capabilities, heartbeat and Codex snapshot freshness.
- MCP incremental run-event retrieval. No new provider credentials, approval bypass or transcript import.
- Existing request_run returns the originating run/approval IDs and retains separate owner review.
- Session-discovery regression test excludes revoked devices and transcript fields.

## Acceptance requirements still open
1. Real provider account connectors: ChatGPT-compatible custom app/MCP setup, Claude official interfaces, Codex, Copilot, Cursor and VS Code. An MCP server exposes O-AGENT tools to a host; it cannot enumerate the host's arbitrary private chats without a separate authorized API. Explicitly report unavailable provider capabilities.
2. A unified project/session registry with provider, account, device, project and conversation identifiers, exact routing, prompt/result and event history. No inferred or fake sessions.
3. Full-screen desktop control: trusted locally enrolled visible desktop host, monitor selection, low-latency encrypted streaming, pointer/touch/scroll/keyboard/drag, reconnect and stop. Keep host consent, device revocation and session limits. Screen access is not a provider API.
4. First-class O-AGENT AI command centre: real model provider, durable task scheduler, constrained tools, independent planning, progress, cancellation, recovery and artifact delivery. Provider secrets remain server-side.
5. Unified approval routing: source provider/account/session/run/request identifiers, exact action hash, expiration, decisions/receipts, notification, retries and duplicate suppression. External decisions are delivered only via supported provider interfaces. Mandatory host confirmations remain at the host; do not synthesize clicks or impersonate a user.
6. Optional bounded owner-created automation rules for O-AGENT-managed low-risk operations: explicit device/project/tool scope, short expiry, maximum actions, audit trail and kill switch; never blanket auto-approval of unknown operations, external mandatory consent, payments, credential access, destructive or privilege-changing actions. Rule evaluation must be server-side and deny by default.
7. Real Android/Windows acceptance, signed release, private HTTPS and continuous hosting with backups. A successful debug build is not production readiness.

## Release policy
Backend-only MCP updates do not require a new APK. Verify CI and actual authenticated provider connectivity before labeling these integrations usable. Do not expose private pilot over unauthenticated public networking.

## Local AI execution increment
The signed worker now supports opt-in `local_ai_turn` tasks through a locally installed Ollama GGUF model. They use existing durable runs, explicit owner approval, signed worker leases, progress and bounded results. No tool calls, file access, session continuation, planning loop or automatic model downloads are provided. The browser and MCP can request this operation; mobile-native selection and real-model acceptance remain open.

On the same machine as the worker, install Ollama and a compatible local GGUF model, enable Ollama local-only mode (`OLLAMA_NO_CLOUD=1` on the **daemon**, restart and check its logs), and keep the service bound to loopback. Set `OAGENT_ENABLE_LOCAL_AI=1`, `OLLAMA_NO_CLOUD=1` and `OAGENT_LOCAL_MODEL=llama3.2:3b` in the worker environment (use the exact installed tag). The worker cannot independently attest the daemon's cloud configuration; its own loopback restriction and installed-model check complement, not replace, the operator's offline configuration. Restart the enrolled worker. No new model credentials or paid API are required. Prompts and bounded results are still persisted by the existing private control plane. Do not enable on an untrusted or public machine. See https://docs.ollama.com/faq and https://docs.ollama.com/api/generate.

## Private conversation directory increment
The authenticated web dashboard and REST API expose a single verified Codex/Claude SDK/Copilot SDK session directory and worker-reported provider capability status. The dashboard can populate the exact device, project and provider session into the existing supervised request form. An owner can also manually save a private existing consumer conversation URL for ChatGPT, Claude, Gemini, Grok, Perplexity, DeepSeek, Microsoft Copilot and Cursor using supported URL patterns. These bookmarks are scoped to the owner-selected workspace, exported and deletable, never exposed in MCP, and never fetched by the server. URL-pattern acceptance is not evidence of a working provider login. No consumer transcripts, sessions or credentials are fetched or sent; use the original provider account or consented live desktop to continue them. Native application integration and physical provider acceptance remain open. MCP 0.6.0 exposes worker connection metadata without marking provider authentication verified. Mobile releases are on explicit user hold.

## Native assistant increment
The signed-in mobile shell has a movable in-app floating assistant, with explicit provider/device/session destinations, real recent runs, project/session and approval inbox navigation, and read-only approved request routing to existing local Ollama/SDK/Codex workers. Optional context is limited to workspace counts. Native owner-only private conversation links use existing RLS-backed endpoints with client-side URL validation and original provider launch. Local AI is selectable in the standard native task form. This is not a general tool-calling autonomous planner, device-wide overlay, consumer chat history API, or verified external account authentication. No APK release is requested in this commit.

## Conversational assistant increment
Native assistant presents a conversational timeline, gradient orb, actual workspace status, polling for submitted runs, verified response text, approval/recovery state, review-before-dispatch and explicit voice drafts. Workspace snapshots are direct observations; project analysis uses supervised providers. Timeline is bounded in memory (40 messages), not durable agent memory. Multi-provider autonomous planning, arbitrary attachments and device-wide background execution remain outstanding. No release build requested.

## Explicit persistent memory and text attachments
Owner-authored notes persist in PostgreSQL under tenant AND verified issuer/subject FORCE-RLS, with bounded storage, export and deletion. The mobile assistant lets the owner review, delete and select notes for one prompt. No automatic provider or model access to notes. Small UTF-8 attachments are read on-device and sent only as part of the exact reviewed 4000-character prompt. This is not PDF/image reasoning or arbitrary file upload. Database migration 007 is additive. APK generation remains on hold.

## Reviewed multi-agent plans and background failure monitoring
The owner can submit two or three distinct read-only destinations in one atomic tenant transaction; each step retains its own exact approval. A bounded request ID prevents duplicate steps when replaying the same API request. This is reviewed fan-out, not autonomous dependency scheduling or model-directed execution. Tenant failure-alert opt-in uses existing subscribed browser push for signed failed-run completion reports while the backend is available. No prompt or file details on the notification. This does not yet cover arbitrary external GitHub/provider jobs, worker-offline detection or native push delivery.

## Connection evidence and restoring runs
The conversation directory shows historical successful signed executions by exact worker/provider; it does not claim current third-party authentication. Enabled local Ollama is periodically rechecked and its capability is withdrawn on failed probes. The native assistant can explicitly restore a recent authorized workspace run and attach its reviewed result excerpt to a new request. This is user-reviewed cross-agent context transfer, not autonomous chaining or full transcript memory.

## 0.21.0 consolidated Android test candidate
Owner requested a new APK on 2026-12-05. This is an installable CI debug candidate, not production completion or physical acceptance. Latest pre-release CI passed. Includes 25 MB bounded desktop image transfer, microphone drafts, native floating conversational assistant, verified run status, explicit memory, text excerpts, reviewed multi-agent fan-out, failed-run browser alerts, and provider evidence. General autonomous planning, arbitrary external consumer chat API access, native background notifications, multimodal document reasoning, and live third-party account acceptance remain open. Prior approval safeguards and private hosting remain mandatory. No paid provider provisioning. Only this explicit batched release is authorized; future automated development should not independently trigger mobile releases.

## Durable reviewed plans
Migration 009 stores owner-scoped plan envelopes (FORCE RLS, tenant and issuer/subject) linked to actual run IDs. Exact replay returns the existing plan instead of creating new approvals, and changed requests with the same key fail. Mobile saved plans restore real run details without replaying work. Export/account deletion includes plan metadata. This is durable human-reviewed multi-agent execution, not autonomous dependency planning. No mobile release requested.

## Model-proposed multi-agent plans
Native assistant can request a genuine approved local Ollama planning turn using a bounded numbered catalog of enrolled destinations. It validates strict JSON, rejects invalid/duplicate slots and additional fields, permits owner edits, revalidates exact destinations, and submits a durable plan with an immutable key derived from the planning run. Each execution step retains independent approval. This is model-assisted orchestration, not an unattended autonomous dependency scheduler. Draft catalog lives in the current assistant view; persisted plans restore through the durable plan directory. Requires an installed functioning local model and real compatible workers. No release requested.

## Local PDF attachment extraction
Native assistant accepts local PDFs up to 10 MiB through the pinned MIT-licensed pdfrx/PDFium wrapper. The owner chooses a starting page, reads at most three selectable-text pages, and edits a labeled excerpt of at most 2500 characters. Only this excerpt can be included in the existing explicitly reviewed read-only prompt; original PDF bytes are never sent to the backend. Empty/scanned, protected or unreadable files fail with an explicit error. This is not visual PDF interpretation or OCR. Native packaging and real-device extraction require acceptance testing. No mobile release requested.

## Server-side health monitoring
Opt-in migration 010 extends the existing monitor with separate worker-health preferences. The server checks enrolled, previously seen workers for stale heartbeats, moves expired active run leases to needs_recovery without replay, and records a durable deduplicated attention fingerprint and counts. Checks use bounded batches and per-tenant FORCE-RLS transactions. Browser push is best-effort, generic and requires an existing subscription. The assistant displays the last check and counts. This is proactive monitoring of O-AGENT's enrolled workspace, not arbitrary third-party task or GitHub activity. No mobile release requested.

## Signed existing SDK session discovery
The SaaS worker may explicitly opt in via OAGENT_ENABLE_SDK_DISCOVERY=1 with the separately enabled official Claude Agent SDK and/or GitHub Copilot SDK. When idle, it publishes bounded metadata snapshots of existing local SDK sessions inside the enrolled canonical project root. The server binds resume to exact signed device/provider/session/cwd and five-minute freshness; completed O-AGENT runs remain available. Native, web and MCP directories consume the same verified records. No provider credentials or existing transcripts are copied; only O-AGENT run history is visible. Existing consumer ChatGPT/Claude browser chats remain original signed-in links or visible remote desktop. SDK listing is not proof of current authentication or free inference. No release requested.

## Ordered background plans

The owner API accepts an optional top-level `"execution": "sequential"` in
`POST /v1/assistant/plan`. Use a new request ID when changing execution mode.
Omitting this field preserves independent scheduling for existing clients.
The Android 0.22.0 plan form uses the existing default. Ordered scheduling
is available through the API. Check `GET /v1/assistant/plans` for execution
mode and each run's predecessor ID.

Each of the two or three read-only steps still requires individual approval.
After approval, a worker can claim a dependent run only after the prior run
completes successfully. Failure, denial and cancellation cancel dependent work.
Interrupted work requires owner recovery. The scheduler does not forward model
output to another account or change the approved prompt. Keep the private
services and enrolled workers online. The phone may be closed after approval.

## Copilot runtime upgrade

Update the Windows checkout and run `INSTALL-NATIVE-AGENT-SDKS.cmd` again for
enabled providers. Copilot now uses `@microsoft/copilot-sdk@2.0.12`. Use the
official CLI sign-in on the trusted PC. The worker checks authentication before
listing sessions and before a turn. A loaded SDK alone does not verify a login.
