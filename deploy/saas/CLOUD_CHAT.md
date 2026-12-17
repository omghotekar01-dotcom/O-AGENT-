# Public O-AGENT onboarding

## What a customer does

1. Open your HTTPS site or your branded mobile build. Choose **Continue securely** on mobile or **Sign in securely** on the web. Register or sign in through your identity provider and verify your email.
2. Open **Agents → Start a cloud chat** on mobile or **Overview → Start a conversation** on the web. Choose an included model and send a message. No computer, local SDK, server URL or personal API key is required for included models.
3. Return to **Projects & chats** on mobile or **Recent chats** on the web. O-AGENT saves the conversation in the owner's workspace. The same account and workspace are required on each device.

If personal keys are enabled, **Connect personal API key** verifies model lookup and saves a provider API key on the server. This is optional for included services. A personal key takes precedence, and the billing label changes. Disconnecting removes that stored credential. Revoke it at the provider for full invalidation. In-flight requests can finish and backups follow your retention policy. Never enter a provider account password or browser session.

Cloud chat sends text to a model. It does not run commands or inherit consumer subscriptions, web history, IDE sessions or files. [Projects & chats](../../docs/PROJECTS_AND_CHATS.md) covers supported history sharing. Access to local projects still requires a separately approved worker. Each verified identity receives an owner workspace on first use. Invited operators and viewers use their own workspace for cloud chat.

## One-time operator setup

Use the [staging infrastructure guide](README.md) for hosting, PostgreSQL, TLS and secret handling. The mobile build requires a same-origin identity deployment. Replace the identity examples in api.env.example with this profile for a shared mobile and web service. Replace app.example.org with your actual host.

```dotenv
OAGENT_SAAS_ORIGIN=https://app.example.org
OAGENT_OIDC_ISSUER=https://app.example.org/auth/realms/oagent
OAGENT_OIDC_JWKS_URL=https://app.example.org/auth/realms/oagent/protocol/openid-connect/certs
OAGENT_OIDC_AUDIENCE=oagent-api
OAGENT_OIDC_CLIENT_IDS=oagent-web,oagent-mobile
OAGENT_OIDC_WEB_CLIENT_ID=oagent-web
OAGENT_OIDC_AUTHORIZE_URL=https://app.example.org/auth/realms/oagent/protocol/openid-connect/auth
OAGENT_OIDC_TOKEN_URL=https://app.example.org/auth/realms/oagent/protocol/openid-connect/token
OAGENT_AI_DAILY_LIMIT=25
```

Route /auth/ to your identity service and the remaining paths to the SaaS API with the original Host. Register two public authorization-code clients with PKCE S256. Use the exact web redirect https://app.example.org/ and the mobile redirect com.omiiii.oagent:/oauth2redirect. Configure verified registration or invitations and the oagent-api audience, email_verified claim, openid, oagent-read and oagent-operate scopes. Leave OAGENT_LOCAL_PILOT unset.

### Provider settings

Choose at least one model ID your provider account can use. Supply real values through the API runtime secret manager. Restart all API replicas with the same configuration.

| Provider | Model variable | Optional operator key |
|---|---|---|
| OpenAI | OAGENT_AI_OPENAI_MODEL | OAGENT_AI_OPENAI_KEY |
| Anthropic | OAGENT_AI_ANTHROPIC_MODEL | OAGENT_AI_ANTHROPIC_KEY |
| Gemini | OAGENT_AI_GEMINI_MODEL | OAGENT_AI_GEMINI_KEY |

- For immediate use after login, set both model and operator key. You pay for those calls. No SDK installation is required on customer devices.
- To allow personal API keys, provision OAGENT_AI_ENCRYPTION_KEY with 32 random bytes encoded as 64 hex characters. Generate it once in the secret manager. Retain it across restarts and replicas. Replacing it requires reconnecting existing keys unless you migrate ciphertext. With only a model and encryption key configured, customers must supply their own provider API key.
- Leaving both settings for a provider unset hides it. Remove stored credentials before retiring a provider. Keep secrets out of mobile builds, GitHub variables, telemetry, proxies and request logs.

### Bring the service online

Run from the repository root using Node 22.12 or newer. Supply the migration connection only in the isolated migration job. Grant the runtime role access to the new tables with the existing default grants.

```sh
npm --prefix apps/saas install --omit=dev --ignore-scripts
npm --prefix apps/saas run migrate
```

In the API runtime environment without the migration credential, run the following commands.

```sh
npm --prefix apps/saas run check:cloud
npm --prefix apps/saas start
```

The check verifies database isolation, identity discovery and managed model lookup. Some restricted API keys need model-read permission. This check sends no inference prompt. Run a small live conversation to confirm generation and billing access.

Set the GitHub Actions repository variable **OAGENT_SAAS_ORIGIN** to the same public HTTPS origin before a mobile build. The mobile workflow embeds that address and hides private setup. An empty variable preserves private mode. The existing workflow creates test packages. Public store distribution still requires your signing process and release build.

### Before opening registration

- Set provider spending controls and infrastructure rate limits. The included daily quota is per owner workspace, resets at UTC midnight and counts provider attempts including failed calls and key checks. It is not a global spending cap. Start with restricted registration.
- Text prompts have a 4,000-character limit. Calls send the last 12 messages truncated to 4,000 characters each plus the new prompt, with a 1,024-token output budget. Start a new chat after 50 exchanges. A timeout may still incur a charge. Check history before retrying.
- Verify sign-in with two independent accounts. Send and continue a chat across web and phone. Confirm the second account cannot read it. Check personal key removal, connection failures, quota errors and deletion from Projects & chats. Review retention, abuse prevention and the [production checklist](READINESS.md) before opening access.
