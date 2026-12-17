# Hosted O-AGENT staging: deployment and first user journey

This is a deployable **staging candidate**, not a public production certification.
The existing free private pilot and its launcher remain separate and unchanged.

## Service operator: configure once

- Provision one Linux/Docker host, a public DNS name pointing to it, and an externally managed PostgreSQL 16 database with a TLS certificate trusted by the runtime. Provision PostgreSQL runtime and migration roles as specified in the SaaS deployment README; retain the existing forced-RLS design.
- Provision a Keycloak instance at a separate HTTPS upstream address, configure its public hostname to the final O-AGENT origin with `/auth` relative path, and trust proxy headers only from this reverse proxy. Register the `oagent` realm, `oagent-api` audience, `oagent-web` and `oagent-mobile` public clients, PKCE S256, and required `oagent-read` and `oagent-operate` scopes. Register only the exact HTTPS web callback and native `com.omiiii.oagent:/oauth2redirect` callback. Verify real email addresses, MFA, account recovery and abuse protections. Enable self-registration only after these acceptance checks. Use a separately restricted identity administration surface; the hosted gateway deliberately does not proxy /auth/admin.
- Copy `hosted.runtime.example`, `hosted.migration.example`, and `hosted.edge.example` to `.env.hosted.runtime`, `.env.hosted.migration`, and `.env.hosted.edge`. Replace examples on the host, not in Git or chat. Keep permissions restricted. The migration credential is never added to the API runtime service. Do not use the legacy control-plane's global tokens.
- Make DNS and firewall ports 80/443 ready for the managed TLS edge. Do not publish PostgreSQL or API ports. Back up and test restore before migrations of an existing database.

From the repository root:

```sh
node deploy/saas/hosted-launch.mjs check
# Explicit opt-in: this runs migrations and publishes the HTTPS gateway
node deploy/saas/hosted-launch.mjs up
# Once DNS and TLS are live, verify identity, DB isolation and model lookup
node deploy/saas/hosted-launch.mjs verify
```

The first command validates local configuration, rejects example settings, confirms isolated migration credentials and uses Compose's quiet validation. The second builds/runs a one-off migration, then starts the API and Caddy gateway with persistent TLS storage. The verify step runs the existing cloud preflight inside the API container; it checks provider model access without sending an inference prompt. Neither command buys a domain, creates database or identity accounts, or certifies actually issued TLS certificates. Never remove the certificate volumes casually. If a migration fails, do not start the public gateway; investigate and restore as appropriate.

## Normal customer: no Docker, CLI or backend URL

1. Open the operator's official O-AGENT website. Use **Sign in securely**; create an account in Keycloak if self-registration has been enabled, verify email and optionally enroll MFA according to service policy.
2. Use the web app immediately, or choose a published Android/iPhone download when available. The site only displays configured HTTPS links. Native download fields are unset until an authentic release has been published.
3. Use included cloud chat without a device or SDK when the operator has configured managed provider access. See [cloud chat setup](CLOUD_CHAT.md) for models, quotas, and optional personal API keys. The hosted Flutter package is built with the public service origin embedded (not a credential); the welcome view shows sign-in directly and requests neither a server address nor operator token. All login and restored sessions remain pinned to this origin. A private pilot build, with no define, continues to request the private HTTPS origin.
4. To use real local coding sessions, install the authorized computer companion (currently the repository-based worker, not a signed installer). Choose a specific existing folder and approve only the fingerprint matching the device. Existing provider logins remain vendor-controlled. Never copy a provider's cookies/passwords or enable an unsupported integration.
5. Supported SDKs/CLIs must be installed and legitimately signed in on the enrolled worker; session history and write operations stay capability- and approval-gated. Hosted account sign-in does not authorize third-party AI accounts. API keys may require separate billing, and consumer websites do not automatically expose chat/session APIs.

## Build once per release, not on every edit

Use the existing Flutter manual release workflow with `saas_origin` set to the exact public HTTPS origin, or set the repository variable `OAGENT_SAAS_ORIGIN` for the batched release. Alternatively build a debug APK locally:
```sh
cd apps/flutter
flutter create --platforms=android,ios --org com.omiiii --project-name o_agent_mobile .
dart run tool/prepare_platforms.dart
flutter pub get
flutter build apk --debug --dart-define=OAGENT_SAAS_ORIGIN=https://YOUR-HOST
```
A debug APK is only a staging test package. Public Android distribution needs release signing and verified download integrity; iOS needs Apple signing/TestFlight or store publication. Do not publish a debug or simulator package as a production release. Set `OAGENT_ANDROID_DOWNLOAD_URL` / `OAGENT_IOS_DOWNLOAD_URL` in the runtime environment only after checking actual published artifacts, then restart the API.

## Release gate — test as a completely new customer

- From a second network, verify DNS, trusted TLS, database readiness and the live OIDC sign-in / verification / recovery / log-out sequence.
- Open the web app with no saved credentials; sign in and confirm an empty tenant instead of someone else's machines or chats.
- Install the single consolidated signed build. Verify that no backend URL, owner token or SDK setup is asked for to create an account. Exercise Android and physical iPhone separately.
- Enroll a disposable laptop, match its displayed fingerprint, select a project; verify read-only inventory, genuine saved session discovery, controlled write approval, revoke and reconnect/lease failure. Test from the new tenant and a second unrelated tenant.
- Confirm the available provider accounts actually authenticate with documented scopes, and test refusal, quota exhaustion, loss of network and denial. Unsupported consumer session APIs must remain explicitly unavailable.
- Verify backup/restore, database migrations, privacy/deletion, session isolation, rate/abuse protection, logs without secrets, dependency audit, signing, and real external security review. Do not open commercial registration until these gates pass.

No live hosting credentials or DNS changes are required just to review source or run unit tests. The private pilot is still appropriate for your current no-hosting-subscription demo.
