import type { GenericOAuthConfig } from "better-auth/plugins/generic-oauth";
import { createHash } from "node:crypto";
import { createAuthorization, safeEqual } from "./authorization.js";
import { bridgeRoutes, redirectAllowlist } from "./bridge-routes.js";
import { createLastfmClient } from "./lastfm.js";

const STORE_FAILURE = "Authorization storage failed. Restart sign-in.";

export type PendingAuthorization = {
  kind: "authorization";
  redirectUri: string;
  challenge: string;
  clientState: string;
};

export type PendingExchange = {
  kind: "exchange";
  redirectUri: string;
  challenge: string;
  lastfmToken: string;
};

/**
 * Implement this with an atomic, shared, expiring key-value store in production.
 * `take` must delete and return a value atomically to prevent code replay.
 */
export interface OneTimeStore {
  put(
    key: string,
    value: PendingAuthorization | PendingExchange,
    expiresAt: number,
  ): Promise<void>;
  take(
    key: string,
  ): Promise<PendingAuthorization | PendingExchange | undefined>;
}

export class MemoryOneTimeStore implements OneTimeStore {
  private readonly maxEntries = 10_000;
  private readonly values = new Map<
    string,
    { value: PendingAuthorization | PendingExchange; expiresAt: number }
  >();

  async put(
    key: string,
    value: PendingAuthorization | PendingExchange,
    expiresAt: number,
  ) {
    if (this.values.size >= this.maxEntries) {
      const now = Date.now();
      for (const [storedKey, entry] of this.values) {
        if (entry.expiresAt <= now) this.values.delete(storedKey);
      }
    }
    if (this.values.size >= this.maxEntries) {
      throw new Error(
        "MemoryOneTimeStore capacity reached; configure a shared store",
      );
    }
    this.values.set(key, { value, expiresAt });
  }

  async take(key: string) {
    const entry = this.values.get(key);
    this.values.delete(key);
    if (!entry || entry.expiresAt <= Date.now()) return undefined;
    return entry.value;
  }
}

export type LastfmAdapterOptions = {
  /** Public bridge URL; it may include a mount path, e.g. https://example.com/api/lastfm-bridge. */
  baseUrl: string;
  /** Last.fm API key. */
  apiKey: string;
  /** Last.fm API shared secret. Keep this server-side. */
  apiSecret: string;
  /** Exact Better Auth callback URLs accepted by /authorize. */
  allowedRedirectUris: readonly string[];
  /** Shared secret configured as Better Auth's clientSecret (client_secret_post). */
  clientSecret: string;
  store: OneTimeStore;
  ttlMs?: number;
  fetch?: typeof fetch;
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function textResponse(message: string, status = 400) {
  return new Response(message, {
    status,
    headers: { "cache-control": "no-store" },
  });
}

async function readBodyLimited(request: Request, maxBytes: number) {
  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) return null;
  if (!request.body) return "";

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function setQuery(urlString: string, values: Record<string, string>) {
  const url = new URL(urlString);
  for (const [key, value] of Object.entries(values))
    url.searchParams.set(key, value);
  return url;
}

export function createLastfmAdapter(options: LastfmAdapterOptions) {
  const routes = bridgeRoutes(options.baseUrl);
  const allowedRedirectUris = redirectAllowlist(options.allowedRedirectUris);
  if (!options.apiKey || !options.apiSecret || !options.clientSecret) {
    throw new Error("apiKey, apiSecret, and clientSecret are required");
  }
  const authorization = createAuthorization(options.store, options.ttlMs);
  const lastfm = createLastfmClient(options.apiKey, options.fetch);

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const route = routes.match(url, request.method);

    if (route === "authorize") {
      const redirectUri = url.searchParams.get("redirect_uri");
      const clientState = url.searchParams.get("state");
      const clientId = url.searchParams.get("client_id");
      if (clientId !== options.apiKey)
        return textResponse("Invalid client_id.");
      if (!redirectUri || !allowedRedirectUris.has(redirectUri))
        return textResponse("Invalid redirect_uri.");
      if (!clientState || clientState.length > 512)
        return textResponse("Missing or invalid state.");

      const challenge = url.searchParams.get("code_challenge");
      if (
        url.searchParams.get("response_type") !== "code" ||
        url.searchParams.get("code_challenge_method") !== "S256" ||
        !challenge ||
        !/^[A-Za-z0-9_-]{43}$/.test(challenge)
      )
        return textResponse("Authorization code with S256 PKCE required.");
      const started = await authorization.beginAuthorization({
        redirectUri,
        clientState,
        challenge,
      });
      if ("error" in started) return textResponse(STORE_FAILURE, 500);
      const callback = setQuery(routes.callbackUrl, {
        state: started.bridgeState,
      });
      return new Response(null, {
        status: 302,
        headers: {
          location: lastfm.consentUrl(callback),
          "referrer-policy": "no-referrer",
          "cache-control": "no-store",
        },
      });
    }

    if (route === "callback") {
      const bridgeState = url.searchParams.get("state");
      const lastfmToken = url.searchParams.get("token");
      if (!bridgeState || !/^[A-Za-z0-9_-]{43}$/.test(bridgeState))
        return textResponse("Missing or invalid state.");
      if (!lastfmToken || lastfmToken.length > 1024)
        return textResponse("Missing or invalid Last.fm token.");
      const issued = await authorization.issueCode(bridgeState, lastfmToken);
      if ("error" in issued) {
        if (issued.error === "store_unavailable")
          return textResponse(STORE_FAILURE, 500);
        return textResponse("Invalid or expired authorization state.");
      }
      const redirect = setQuery(issued.redirectUri, {
        code: issued.code,
        state: issued.clientState,
      });
      return new Response(null, {
        status: 302,
        headers: {
          location: redirect.toString(),
          "referrer-policy": "no-referrer",
          "cache-control": "no-store",
        },
      });
    }

    if (route === "token") {
      const body = await readBodyLimited(request, 16_384);
      if (body === null)
        return json(
          {
            error: "invalid_request",
            error_description: "Request body is too large.",
          },
          413,
        );
      const params = new URLSearchParams(body);
      if (params.get("grant_type") !== "authorization_code")
        return json({ error: "unsupported_grant_type" }, 400);
      const code = params.get("code");
      const redirectUri = params.get("redirect_uri");
      const secret = params.get("client_secret");
      const clientId = params.get("client_id");
      if (
        !code ||
        !/^[A-Za-z0-9_-]{43}$/.test(code) ||
        !redirectUri ||
        clientId !== options.apiKey ||
        !secret ||
        !safeEqual(secret, options.clientSecret)
      ) {
        return json(
          {
            error: "invalid_grant",
            error_description: "Invalid code or client authentication.",
          },
          400,
        );
      }
      const redeemed = await authorization.redeemCode(
        code,
        redirectUri,
        params.get("code_verifier"),
      );
      if ("error" in redeemed) {
        if (redeemed.error === "store_unavailable")
          return json(
            { error: "server_error", error_description: STORE_FAILURE },
            500,
          );
        if (redeemed.error === "malformed_verifier")
          return json({ error: "invalid_grant" }, 400);
        return json(
          {
            error: "invalid_grant",
            error_description:
              "Invalid, expired, or reused authorization code.",
          },
          400,
        );
      }

      const session = await lastfm.getSession(
        redeemed.lastfmToken,
        options.apiSecret,
      );
      if ("error" in session) {
        if (session.error === "unavailable")
          return json(
            {
              error: "server_error",
              error_description: "Could not reach Last.fm.",
            },
            502,
          );
        return json(
          {
            error: "invalid_grant",
            error_description:
              session.error === "rejected"
                ? "Last.fm session exchange failed."
                : "Last.fm returned an invalid session.",
          },
          400,
        );
      }
      return json({
        access_token: session.data.key,
        token_type: "Bearer",
        lastfm_username: session.data.name,
      });
    }

    return textResponse("Not found.", 404);
  }

  return { handle };
}

/** Config entry for Better Auth's Generic OAuth plugin. */
export function lastfmProvider(config: {
  adapterUrl: string;
  apiKey: string;
  adapterClientSecret: string;
  providerId?: string;
  fetch?: typeof fetch;
}): GenericOAuthConfig {
  const routes = bridgeRoutes(config.adapterUrl);
  const lastfm = createLastfmClient(config.apiKey, config.fetch);
  return {
    providerId: config.providerId ?? "lastfm",
    clientId: config.apiKey,
    clientSecret: config.adapterClientSecret,
    tokenEndpointAuth: { method: "client_secret_post" as const },
    authorizationUrl: routes.authorizationUrl,
    tokenUrl: routes.tokenUrl,
    pkce: true,
    scopes: [],
    accountSubject: ({ profile }) => {
      if (profile.id == null)
        throw new Error("Last.fm profile did not include an id");
      return profile.id;
    },
    getUserInfo: async (tokens) => {
      const username = tokens.raw?.lastfm_username;
      if (typeof username !== "string" || !username) return null;
      const profile = await lastfm.getProfile(username);
      if (!profile) return null;
      // Reassigned usernames must not inherit a previous listener's account.
      return {
        id: `${username.toLowerCase()}:${profile.registered}`,
        username,
        name: profile.name,
        image: profile.image,
        emailVerified: false,
        profileUrl: profile.profileUrl,
      };
    },
    mapProfileToUser: (profile) => {
      if (profile.id == null)
        throw new Error("Last.fm profile did not include an id");
      const stableId = createHash("sha256")
        .update(String(profile.id))
        .digest("hex");
      return {
        email: `${stableId}@lastfm.invalid`,
        emailVerified: false,
        name: profile.name ?? String(profile.id),
        image: profile.image,
      };
    },
  };
}
