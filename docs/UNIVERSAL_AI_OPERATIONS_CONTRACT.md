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
