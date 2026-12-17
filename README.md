> **Hosted deployment staging:** [one-command Docker deployment and customer onboarding](deploy/saas/HOSTED_STAGING.md). The secure hosted build can preconfigure its official HTTPS service origin; private-pilot builds remain separate. Commercial launch still requires real infrastructure, signed releases and acceptance tests.

**Hosted AI for public users** — [Configure one sign-in for web and mobile](deploy/saas/CLOUD_CHAT.md). Included cloud chat works without customer SDK installation.

> **O-AGENT product direction (iOS + Android):** Agents and real existing AI sessions are the main user experience. The same Flutter application uses Cupertino-style controls on both platforms. Real Codex and recorded SDK sessions are capability-gated; ChatGPT/Claude consumer tabs are not falsely advertised as remotely controllable. See [agent-first implementation and acceptance plan](docs/O_AGENT_PRODUCT_ALIGNMENT.md).

> **Windows private-pilot one-click launcher:** Double-click **[START-O-AGENT.cmd](START-O-AGENT.cmd)** from the complete `feat/saas-secure-control-plane-20261114` branch. It starts and checks the private server, verifies native OAuth, shows the phone address, and starts the trusted worker after one-time project selection. See **[native phone first login](docs/NATIVE_PHONE_FIRST_LOGIN.md)**. Do not use separate setup scripts during normal startup. The owner must still sign in and explicitly verify first-time pairing.

### First launch and optional AI accounts

Use an existing checkout when updating. In PowerShell from its root, run the following commands in order. Stop if Git reports a conflict or a failed update.

```powershell
git fetch origin
git switch feat/saas-secure-control-plane-20261114
git pull --ff-only origin feat/saas-secure-control-plane-20261114
.\START-O-AGENT.cmd
```

1. Install Node.js 22.12+, Docker Desktop with Compose and Tailscale. Connect both devices to your private tailnet with MagicDNS and HTTPS enabled. Keep the laptop awake. The launcher checks local prerequisites before starting services.
2. Choose a trusted folder, review the Codex sync prompt, sign in at the displayed private address and match the device fingerprint. See [first login](docs/NATIVE_PHONE_FIRST_LOGIN.md) for the initial account and MFA steps.
3. For Claude or Copilot, configure authorized SDKs with `CONFIGURE-PROJECTS.cmd`, install them with `INSTALL-NATIVE-AGENT-SDKS.cmd` and sign in through each provider. Stop the previous worker before running `.\START-O-AGENT.cmd --providers`. Select Y or N separately for each provider and for project session metadata. These choices apply only to this launch. Loaded packages do not prove account access. Check a supervised read-only turn before relying on a connection.
4. Existing remote gateway users can open `/screen-capture` on the laptop at the displayed gateway address. Choose a duration and display explicitly. After an interruption, verify Tailscale, gateway health and the laptop sharing indicator. If expired, choose the display again. [Remote acceptance checks](docs/REMOTE_CONTROL_ACCEPTANCE.md) cover physical-device verification.

### Historical release notes

The following entries describe earlier versions. See the [current operations contract](docs/UNIVERSAL_AI_OPERATIONS_CONTRACT.md) for provider limitations.

## v0.4.0 — Remote Codex mission-control staging build

O-AGENT's primary owner workflow is **Remote → Remote agent mission control**,
not a separate chatbot. With explicit local Codex CLI sync enabled on the
Windows laptop, the Android owner can see real session metadata, submit an
approval-gated turn through official Codex app-server, watch agent output,
and review exact tool permission requests.

See docs/REMOTE_MISSION_CONTROL.md for Windows opt-in, Tailscale setup,
provider capability limits and honest test/production gates.

**Not yet implemented:** live laptop/browser screen streaming, takeover of
existing ChatGPT/Claude consumer website tabs, independent Claude Code/Copilot/
Cursor/VS Code session adapters or true always-on cloud agent runtimes.
Do not present these as connected without explicit real provider verification.
Personal API-key chat remains separately available under My AI accounts.

## Mobile user accounts and low-cost batched APK builds

The owner can now tap **Settings → My AI accounts & invitations** to connect individual **OpenAI, Claude or Gemini API keys inside the phone**, test a provider, keep separate personal chats, and invite someone with a short-lived one-time code. Invited members receive their own identity and never inherit machine, project, approval or worker access. Windows securely generates an AES-256-GCM vault key encrypted with DPAPI on first updated launch; secrets are not committed or bundled into the APK.

**Batched build policy:** Flutter analysis and tests run on ordinary PR commits, **but Android/iOS packages are skipped**. One consolidated **[mobile-release]** commit on main triggers **one Android build**; the iOS simulator build is manual only. This prevents repeated paid/limited native app generation. See [complete setup and security notes](docs/MOBILE_ACCOUNTS_AND_RELEASES.md).

This is a private invitation-based development host, not public OAuth/SaaS. A member needs a trusted HTTPS/Tailscale route to the running laptop; fully hosted always-on access is not deployed.

## Codex CLI 0.167 compatibility fix + O-AGENT command-center refresh

The Android error `readOnly.access is no longer supported; use permissionProfile` was caused by an obsolete Codex app-server `turn/start` sandbox shape. This release removes the rejected legacy fields, maintains a read-only default with network disabled, and preserves separately approved workspace-write turns. **Read-only prevents writes; it is not a read restriction on every other file your account can access.** A failed historical task stays failed. Use **Reuse prompt for new attempt** to prepare a fresh request, then approve it again.

The mobile Projects view now prioritizes the **real project list** with connection indicators, readable session previews and an improved Codex activity console. O-AGENT-owned agent chat can use separately funded **OpenAI API, Claude/Anthropic API or Google Gemini API**, with keys stored only on the Windows backend. Select a new AI provider without resetting your mobile tokens via **CONFIGURE-AI-PROVIDER.cmd**.

[Provider-by-provider honest connection guide](docs/MULTI_PROVIDER_CONTROL.md). Browser mirroring, arbitrary ChatGPT/Claude/Gemini web-session takeover, remote VS Code/Cursor tabs, file uploads and always-on hosted deployment remain separate, uncompleted integrations.

## Supervised live Codex CLI control from Android (new)

O-AGENT now has a real **session-control workflow**, not just a read-only project card. With the existing signed-in Windows Codex CLI and the opted-in local connector, open Android **Projects → Codex CLI / IDE → project → saved session → Open Codex control and live activity**.

Enter a prompt, choose **Read-only** (default) or **Project edits**, explicitly approve the exact session/folder/mode/prompt, and watch real Codex app-server model/tool events update approximately every 3 seconds. When Codex requests command/file permissions in Project edits mode, O-AGENT presents them for a separate operator decision, deny-by-default. No arbitrary shell forwarding; this uses documented Codex thread/resume and turn/start calls.

The same CLI login can be used; no extra OpenAI API key is necessary to invoke Codex CLI itself. Provider/model allowance and an available Codex session still matter. This is not remote control of existing ChatGPT.com Projects/Work pages or their managed cloud browsers. Mobile file uploads, other provider SDK runtimes, always-on cloud hosting and screen viewing remain separate work.

- [Deep provider research, capability boundaries and roadmap](docs/UNIVERSAL_REMOTE_AGENT_CONTROL.md)
- [Real Codex CLI project setup](docs/CODEX_LOCAL_WORKSPACES.md)

## Your Codex CLI / IDE coding projects — newly supported

**O-AGENT can now display the actual coding projects you work on via the signed-in Codex CLI and IDE.** Its opted-in laptop connector queries the official `codex app-server` `thread/list` API, groups your saved sessions by real working directory, and displays the session titles/last updates under **Projects → Codex CLI / IDE** on Android. This works even when `codex cloud list` returns `{"tasks":[]}`. It is not the same as GitHub repository configuration.

One-time setup: [Connect local Codex CLI / IDE workspaces](docs/CODEX_LOCAL_WORKSPACES.md). After updating: stop O-AGENT, open `CONFIGURE-PROJECTS.cmd`, explicitly enable local session sync, then restart the launcher. Existing Tailscale no-USB access stays intact.

**Privacy:** This shares only session IDs, short previews, folder paths and timestamps with your own backend. Full transcripts, files, account credentials and live screen capture are not accessed. Read-only session history does not yet support phone-driven resuming/command injection into independent terminal sessions.

## Unified projects and private remote access (new)

O-AGENT now prioritizes **existing provider projects and work** rather than a generic chatbot dashboard. The mobile **Projects** tab shows actual GitHub Actions runs and pull requests, opt-in Codex Cloud tasks from your authenticated laptop Codex CLI, and O-AGENT-owned projects/conversations. It never fabricates external sessions or claims access to the managed ChatGPT Work browser.

**New supervised action:** request a **NEW Codex Cloud task** from the mobile app, optionally improve the prompt with your configured AI model, then approve the exact destination and prompt in Approvals. This uses the official Codex CLI and only works with an installed/signed-in CLI and explicitly enabled worker. It does not write into a pre-existing Codex/ChatGPT Work conversation.

**No USB needed:** [private HTTPS with Tailscale Serve](docs/REMOTE_ACCESS.md). The laptop must stay online for the current local backend. A fully hosted cloud backend, production login, live browser streaming, arbitrary provider session control and attachments are not yet implemented.

- [Master capability and roadmap document](docs/UNIFIED_AI_WORKSPACES.md)
- [Private remote access setup](docs/REMOTE_ACCESS.md)
- [Connect project sources on Windows](docs/PROJECT_CONNECTORS.md)
- [AI provider setup](docs/AI_SETUP.md)

## One-click Windows startup (recommended)

If you use Windows, **[follow the 1-time setup guide](docs/ONE_CLICK_WINDOWS.md)** and double-click `O-AGENT.cmd` in this repository. The launcher stores tokens under your Windows account using DPAPI, starts the real Node backend and laptop gateway, checks that your machine is online, establishes the USB ADB bridge when available and opens the local dashboard. Subsequent runs require just one double-click. To stop, use `STOP-O-AGENT.cmd`.

The latest Flutter APK also offers **opt-in “Remember this device”**, protecting the operator token with Android Keystore/iOS Keychain to reconnect without re-entering it. Model-provider keys remain on the backend only. No credentials are stored in GitHub.

## O-AGENT Studio — AI agents + Flutter mobile (November 2026)

**[Start here: real AI provider setup and testing](docs/AI_SETUP.md).** The development backend now includes an authenticated model integration with OpenAI Responses API or Anthropic Messages API (choose one and provide your own server-side API key). Conversation threads are persisted locally; the model can use an allowlisted tool set to inspect real registered machines and tasks, request system health, and request a human-approved workspace inventory. No provider keys are shipped in APKs.

**Flutter Android/iOS** now opens a purpose-designed, editorial agent studio with **Home, Agents, Chat, Activity and Approvals**. Chat messages are sent to the real provider from the laptop backend. Agent profiles are scoped prompts, not fake autonomous cloud agents. Tool execution stays bounded and user-controlled.

A successful Flutter APK build or a configured-key flag is not proof that your external provider key works: perform the [real-device acceptance checks](docs/AI_SETUP.md) on your Windows laptop and Android phone. Chat requires an API key with active provider access and may incur charges.


# OMIO AGENT HQ

**A native Android-first command centre for a real, observable AI workforce.**

OMIO AGENT HQ manages three distinct execution modes:

1. **OMIO-managed agents** — agents whose tools, permissions, workflows and execution are operated by OMIO.
2. **Provider-managed sessions** — sessions created through supported APIs/SDKs from OpenAI, Anthropic, GitHub, Google and other providers.
3. **Workspace workers** — registered Windows or isolated cloud workers that operate explicitly authorised terminals, browsers, IDEs and files.

## Non-negotiable engineering rules

- No fake provider connections, fake agent activity, fabricated live screens, placeholder run results or simulated completion states in production.
- A visible action must call a real backend operation or be disabled with a clear explanation.
- A connection is `connected` only after real authentication and a provider health/capability check.
- A provider capability is not assumed. Every adapter must publish what it actually supports.
- Persist state and events before announcing success to a client.
- The backend is the source of truth. Android and web are control surfaces, not agent execution hosts.
- Local Windows work requires an online, enrolled worker in the logged-in interactive user session.
- Cloud work can continue without the phone or laptop only when the required workspace, files, tools and credentials exist in the cloud.
- Secrets never enter source control, client builds, prompts, logs, screenshots or telemetry.
- Production claims require automated tests and observable evidence. No claim of perfect security, unlimited compute or 100% uptime.

## Current repository status

This branch is the **foundation baseline**: researched architecture decisions, security requirements, realtime/event rules and typed provider/run contracts. It is not yet a deployed product. Live integrations must be implemented and verified in subsequent phases; no mock data should be added to conceal that status.

## Architecture at a glance

- Android: Kotlin, Jetpack Compose, Material 3, Android Keystore, BiometricPrompt, Room, WorkManager, FCM.
- Web administration: Next.js + TypeScript.
- API: typed TypeScript service with OpenAPI contracts.
- Identity/data: Supabase Auth + Postgres + Storage with tenant-aware RLS.
- Durable orchestration: Temporal workflows and separately deployed workers.
- Realtime: durable event log + transactional outbox; private Supabase Broadcast for app updates; authenticated worker relay using Cloudflare Durable Objects or an equivalent stateful relay.
- Screen/control: WebRTC (DTLS-SRTP) with authenticated signaling and explicit session authorization.
- Local execution: signed Windows worker running in the interactive logged-in user session.
- Observability: OpenTelemetry plus durable domain events and append-only audit records.

See [Architecture decisions](docs/ARCHITECTURE_DECISIONS.md), [Security baseline](docs/SECURITY_BASELINE.md), [Realtime and audit contract](docs/REALTIME_AND_AUDIT.md), [provider capability matrix](docs/PROVIDER_CAPABILITY_MATRIX.md), [provider contracts](packages/contracts/src/provider-capabilities.ts), and the full [implementation roadmap](docs/IMPLEMENTATION_ROADMAP.md).

## First release gates

A feature is not done because a screen renders. It is done when the real backend operation is implemented, permission-checked, durably recorded, testable, recoverable and accurately represented in the UI. Cross-tenant access, credential leakage, approval mismatch, duplicate side effects, worker disconnect/reconnect and recovery tests are release blockers.

## Working development MVP (new)

The foundation branch now also includes a **real, local-development vertical slice**:

- [Control-plane API](apps/control-plane/src/server.mjs): authenticated operator and worker endpoints, persistent JSON state, an ordered event feed and task approvals.
- [Outbound laptop gateway](apps/gateway/src/worker.mjs): reports actual system data and an approval-protected top-level workspace inventory; **no arbitrary commands**.
- [Web dashboard](apps/control-plane/public/index.html): connected machines, actual task records, task submission and approval decisions.
- [Android Compose client](apps/android): native UI for machines, task submission, and approvals using actual backend endpoints.
- [Automated control-plane tests](tests/control-plane.test.mjs) and CI workflows.

**How to run:** [MVP runbook](docs/MVP_RUNBOOK.md). **Current state and boundaries:** [Project context](docs/PROJECT_CONTEXT.md).

This is **not the complete O-AGENT product**. Production identity/device enrollment, Supabase-backed orchestration, live remote desktop, cloud workers, provider SDK adapters, MCP connections, and background push notifications remain future work. A reference design or UI screenshot is not evidence that those capabilities are implemented.


## Flutter mobile application (Android + iOS)

The preferred cross-platform mobile client is now in **[apps/flutter](apps/flutter/README.md)**. It connects to the real O-AGENT development control plane and supports machine status, system-information tasks, approval-protected workspace inventories, execution history, and task decisions.

- [Flutter app source](apps/flutter/)
- [Setup instructions and compatibility notes](apps/flutter/README.md)
- [GitHub Actions builds and downloads](.github/workflows/flutter-mobile.yml): Flutter tests, Android debug APK, and unsigned iOS Simulator package.

To generate the native platform scaffolds locally, run `flutter create --platforms=android,ios --org com.omiiii --project-name o_agent_mobile .` in `apps/flutter`, then `dart run tool/prepare_platforms.dart`. Use Flutter's official build tools to run the application.

**Scope:** This is a functioning *development* client for the backend capabilities that currently exist. It is not a finished AI-agent cloud platform; it does not claim to provide production authentication, AI chat, desktop screen streaming, arbitrary remote shell access, or live cloud orchestration. The earlier native Kotlin prototype remains in `apps/android` for continuity.

