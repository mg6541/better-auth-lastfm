# Last.fm sign-in for Better Auth

A community provider for [Better Auth Generic OAuth](https://better-auth.com/docs/plugins/generic-oauth). Run three routes in your Node app to sign people in with Last.fm. The bridge uses a short-lived transaction store and works with Better Auth's standard account and session tables.

**Pre-release** · Tested with Better Auth 1.7.32 and Node 23.11. Use Node 22.13+ with built-in SQLite for the example.

## Try the example

[Create a Last.fm API account](https://www.last.fm/api/account/create) and use `http://127.0.0.1:43127/callback` for the local callback. From the repository root, run

```sh
pnpm install --frozen-lockfile
cp -n .env.example .env
```

Fill in `LASTFM_API_KEY` and `LASTFM_API_SECRET` in `.env`, then run `pnpm example`. Open [the local app](http://127.0.0.1:43127), sign in, approve access, and check that you see your name. Sign out and sign back in. The [example server](examples/minimal/server.mjs) serves the [sign-in page](examples/minimal/index.html) and creates its own secrets and an in-memory SQLite database. Restarting clears all local accounts and sessions.

For a narrower live check, stop the example and run `pnpm smoke:lastfm`. It uses the same port and checks only Last.fm consent and session exchange. The example also exercises the profile lookup, Better Auth callback, and session cookie.

## Why the bridge exists

[Last.fm web authentication](https://www.last.fm/api/webauth) sends a temporary `token` to a `cb` URL. Better Auth expects a `code` and its original `state` at the OAuth callback. A custom token function alone runs too late to translate the incoming callback.

1. Better Auth sends the browser to the bridge's `GET /authorize`. The bridge checks the exact redirect URI, client ID, and S256 PKCE challenge. It stores the challenge, redirect URI, and state under a random handle. Last.fm receives the API key and a callback URL containing that handle.
2. Last.fm sends the browser to `GET /callback`. The bridge consumes the handle and binds the Last.fm token and PKCE challenge to a new single-use code. It returns the browser to Better Auth with that code and the original state.
3. Better Auth checks the browser state, then calls `POST /token` using `client_secret_post`. The bridge authenticates the client, consumes the code, checks the verifier and redirect URI, and signs [auth.getSession](https://www.last.fm/api/show/auth.getSession) using Last.fm's required MD5 signature. PKCE applies between Better Auth and the bridge. Last.fm uses its own signing protocol. There are no OAuth scopes or refresh tokens.
4. The bridge returns the Last.fm session key as `access_token` and the authenticated username as `lastfm_username`. The helper uses that name to fetch [user.getInfo](https://www.last.fm/api/show/user.getInfo) without sharing the session key. Better Auth creates the local session.

## Account identity

[Last.fm usernames can change and be reused](https://www.last.fm/pro/benefits). The helper combines the lowercased session username with the matching profile's registration time in seconds. It ignores the optional numeric profile ID so a missing field cannot silently create a second account. A missing, mismatched or unavailable registration record stops sign-in. Retry after the profile is available.

This composite identifier has limits. Renaming a Last.fm account changes the subject, and registration timestamps alone are not unique. For applications that require continuity across renames, provide a separate verified recovery method. Existing installations using username-only or numeric IDs need an explicit migration before switching.

Better Auth requires email. The helper uses a SHA-256 digest of the subject at `lastfm.invalid` and sets `emailVerified: false`. Skip email delivery to this domain and keep Last.fm out of trusted email linking.

## Add it to an app

Build a local package with `pnpm build` and `npm pack`. Install the resulting tarball alongside Better Auth 1.7.32. Configure these values on the server. The two random secrets should be independent of Last.fm's API secret.

```ts
import { betterAuth } from "better-auth";
import { genericOAuth } from "better-auth/plugins";
import {
  createLastfmAdapter,
  lastfmProvider,
  MemoryOneTimeStore,
} from "better-auth-lastfm";

const origin = "https://app.example.com";
const adapterUrl = origin + "/api/lastfm-bridge";
const apiKey = process.env.LASTFM_API_KEY!;
const clientSecret = process.env.LASTFM_BRIDGE_CLIENT_SECRET!;

export const bridge = createLastfmAdapter({
  baseUrl: adapterUrl,
  apiKey,
  apiSecret: process.env.LASTFM_API_SECRET!,
  clientSecret,
  allowedRedirectUris: [origin + "/api/auth/callback/lastfm"],
  store: new MemoryOneTimeStore(), // local development
});

export const auth = betterAuth({
  baseURL: origin,
  secret: process.env.BETTER_AUTH_SECRET!,
  database: yourDatabase,
  account: { encryptOAuthTokens: true },
  plugins: [
    genericOAuth({
      config: [
        lastfmProvider({
          adapterUrl,
          apiKey,
          adapterClientSecret: clientSecret,
        }),
      ],
    }),
  ],
});
```

Serve `auth.handler(request)` at `/api/auth/*` and `bridge.handle(request)` at `/api/lastfm-bridge/*`. Register `https://app.example.com/api/lastfm-bridge/callback` with Last.fm. The Better Auth callback belongs in the bridge allowlist. From a Better Auth client, call

```ts
await authClient.signIn.social({ provider: "lastfm", callbackURL: "/" });
```

Set `baseUrl` and `adapterUrl` to the same public bridge address. Both ignore trailing slashes, so `/api/lastfm///` and `/api/lastfm` both generate `/api/lastfm/authorize`. Incoming routes and allowlisted Better Auth callback URLs must match exactly. Configured URLs cannot contain credentials, a query or a fragment, even a bare `?` or `#`.

Use HTTPS outside loopback. Keep callback queries, outbound Last.fm request URLs, and token responses out of logs. Protect the long-lived session key in Better Auth account storage. Rate-limit public routes.

Both `createLastfmAdapter` and `lastfmProvider` accept an optional `fetch` function. The adapter uses it for the signed session exchange and the provider uses it for public profile lookup. Both default to the runtime’s `fetch`. For tests, pass a mock to each without replacing the global function.

## One-time authorization

Bridge state and authorization codes each expire independently. The code gets a fresh lifetime when the bridge accepts the Last.fm callback. Set `ttlMs` to an integer from 1 to 600,000 milliseconds. The default is ten minutes per stage.

- The HTTP handler checks client credentials before redemption. Invalid credentials, a missing redirect URI or a malformed PKCE verifier leave the code available for a corrected request.
- A well-formed but incorrect verifier or a mismatched redirect URI consumes the code. Once the bridge contacts Last.fm, the code stays consumed even if the exchange fails.
- A storage failure returns HTTP 500. Restart sign-in. If the bridge already consumed state or a code, it never restores it.

For multiple workers, implement `OneTimeStore` using shared storage. Preserve each key exactly, enforce the absolute expiry in milliseconds passed to `put`, and atomically read and remove an unexpired record in `take`. For example, set an expiry on write and use Redis `GETDEL`.

**Upgrading an existing deployment** — Storage keys now use separate `authorization:` and `exchange:` prefixes. Sending a credential to the wrong route can no longer consume it. Workers using the new keys cannot read pending sign-ins created with the previous format. Deploy all workers together or drain pending sign-ins before upgrading.

## Development

```sh
pnpm format:check
pnpm typecheck
pnpm test
pnpm build
npm pack --dry-run
```

Run `pnpm format` to apply Prettier to the source, tests, scripts and example.

### Source layout

The [package entry point](src/index.ts) lists the public exports. To follow a sign-in, start with [the bridge router](src/bridge/adapter.ts).

| Directory | Responsibility |
| --- | --- |
| [src/bridge](src/bridge) | Route matching, HTTP helpers and one handler each for `/authorize`, `/callback` and `/token` |
| [src/authorization](src/authorization) | Bridge state, single-use codes, PKCE verification and the in-memory store |
| [src/lastfm](src/lastfm) | Consent URL, signed session exchange, public profile lookup and shared request handling |
| [src/better-auth](src/better-auth) | Generic OAuth configuration and mapping Last.fm profiles to Better Auth accounts |
| [src/types](src/types) | Configuration, bridge, authorization and Last.fm types |

[Bridge tests](test/bridge) cover routing, signing, redirects, expiry, replay, PKCE, concurrent requests and storage failures. [Better Auth tests](test/better-auth) cover profile validation and sign-in with SQLite, including returning users and missing state cookies. Both suites simulate Last.fm responses and run without credentials.

Maintained by [@mg6541](https://github.com/mg6541) · [MIT](LICENSE)
