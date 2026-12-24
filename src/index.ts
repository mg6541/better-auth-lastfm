import type { GenericOAuthConfig } from "better-auth/plugins/generic-oauth";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

const LASTFM_AUTHORIZE_URL = "https://www.last.fm/api/auth/";
const LASTFM_API_URL = "https://ws.audioscrobbler.com/2.0/";
const DEFAULT_TTL_MS = 10 * 60 * 1000;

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

function randomId() {
  return randomBytes(32).toString("base64url");
}

function md5(value: string) {
  return createHash("md5").update(value, "utf8").digest("hex");
}

function apiSignature(params: Record<string, string>, apiSecret: string) {
  // Last.fm sorts request parameters by name and excludes format/api_sig.
  const signedParams = Object.entries(params)
    .filter(([name]) => name !== "format" && name !== "api_sig")
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, value]) => `${name}${value}`)
    .join("");
  return md5(`${signedParams}${apiSecret}`);
}

function safeEqual(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function badRequest(message: string, status = 400) {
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

function publicUrl(value: string) {
  const url = new URL(value);
  const localHttp =
    url.protocol === "http:" &&
    ["localhost", "127.0.0.1"].includes(url.hostname);
  if (
    (!localHttp && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      "Expected an HTTPS URL without credentials, query or fragment (HTTP allowed on loopback)",
    );
  }
  return url;
}

export function createLastfmAdapter(options: LastfmAdapterOptions) {
  const baseUrl = publicUrl(options.baseUrl);
  const bridgePath = baseUrl.pathname.replace(/\/+$/, "");
  const allowedRedirectUris = new Set(options.allowedRedirectUris);
  if (!allowedRedirectUris.size)
    throw new Error("At least one callback URI is required");
  for (const uri of allowedRedirectUris) publicUrl(uri);
  if (!options.apiKey || !options.apiSecret || !options.clientSecret) {
    throw new Error("apiKey, apiSecret, and clientSecret are required");
  }
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > DEFAULT_TTL_MS)
    throw new Error("ttlMs must be between 1 and 600000");
  const fetchImpl = options.fetch ?? fetch;

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (
      url.origin !== baseUrl.origin ||
      !url.pathname.startsWith(bridgePath + "/")
    )
      return badRequest("Not found.", 404);
    const route = url.pathname.slice(bridgePath.length + 1);

    if (route === "authorize" && request.method === "GET") {
      const redirectUri = url.searchParams.get("redirect_uri");
      const clientState = url.searchParams.get("state");
      const clientId = url.searchParams.get("client_id");
      if (clientId !== options.apiKey) return badRequest("Invalid client_id.");
      if (!redirectUri || !allowedRedirectUris.has(redirectUri))
        return badRequest("Invalid redirect_uri.");
      if (!clientState || clientState.length > 512)
        return badRequest("Missing or invalid state.");

      const challenge = url.searchParams.get("code_challenge");
      if (
        url.searchParams.get("response_type") !== "code" ||
        url.searchParams.get("code_challenge_method") !== "S256" ||
        !challenge ||
        !/^[A-Za-z0-9_-]{43}$/.test(challenge)
      )
        return badRequest("Authorization code with S256 PKCE required.");
      const bridgeState = randomId();
      await options.store.put(
        bridgeState,
        { kind: "authorization", redirectUri, clientState, challenge },
        Date.now() + ttlMs,
      );
      const callback = new URL(baseUrl);
      callback.pathname = bridgePath + "/callback";
      callback.searchParams.set("state", bridgeState);
      const lastfmUrl = new URL(LASTFM_AUTHORIZE_URL);
      lastfmUrl.searchParams.set("api_key", options.apiKey);
      lastfmUrl.searchParams.set("cb", callback.toString());
      return new Response(null, {
        status: 302,
        headers: {
          location: lastfmUrl.toString(),
          "referrer-policy": "no-referrer",
          "cache-control": "no-store",
        },
      });
    }

    if (route === "callback" && request.method === "GET") {
      const bridgeState = url.searchParams.get("state");
      const lastfmToken = url.searchParams.get("token");
      if (!bridgeState || !/^[A-Za-z0-9_-]{43}$/.test(bridgeState))
        return badRequest("Missing or invalid state.");
      if (!lastfmToken || lastfmToken.length > 1024)
        return badRequest("Missing or invalid Last.fm token.");
      const pending = await options.store.take(bridgeState);
      if (!pending || pending.kind !== "authorization")
        return badRequest("Invalid or expired authorization state.");

      const code = randomId();
      await options.store.put(
        code,
        {
          kind: "exchange",
          redirectUri: pending.redirectUri,
          challenge: pending.challenge,
          lastfmToken,
        },
        Date.now() + ttlMs,
      );
      const redirect = setQuery(pending.redirectUri, {
        code,
        state: pending.clientState,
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

    if (route === "token" && request.method === "POST") {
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
      const verifier = params.get("code_verifier");
      if (!verifier || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier))
        return json({ error: "invalid_grant" }, 400);
      const pending = await options.store.take(code);
      if (
        !pending ||
        pending.kind !== "exchange" ||
        pending.redirectUri !== redirectUri ||
        !safeEqual(
          pending.challenge,
          createHash("sha256").update(verifier).digest("base64url"),
        )
      ) {
        return json(
          {
            error: "invalid_grant",
            error_description:
              "Invalid, expired, or reused authorization code.",
          },
          400,
        );
      }

      const tokenUrl = new URL(LASTFM_API_URL);
      const tokenParams = {
        method: "auth.getSession",
        api_key: options.apiKey,
        token: pending.lastfmToken,
      };
      const signature = apiSignature(tokenParams, options.apiSecret);
      tokenUrl.search = new URLSearchParams({
        ...tokenParams,
        api_sig: signature,
        format: "json",
      }).toString();
      try {
        const response = await fetchImpl(tokenUrl, {
          redirect: "error",
          cache: "no-store",
          signal: AbortSignal.timeout(10000),
        });
        if (!response.ok)
          return json(
            {
              error: "invalid_grant",
              error_description: "Last.fm session exchange failed.",
            },
            400,
          );
        const body = (await response.json()) as {
          error?: number;
          message?: string;
          session?: { key?: string; name?: string };
        };
        if (
          body.error ||
          typeof body.session?.key !== "string" ||
          !body.session.key.trim() ||
          typeof body.session.name !== "string" ||
          !body.session.name.trim()
        )
          return json(
            {
              error: "invalid_grant",
              error_description: "Last.fm returned an invalid session.",
            },
            400,
          );
        return json({
          access_token: body.session.key,
          token_type: "Bearer",
          lastfm_username: body.session.name,
        });
      } catch {
        return json(
          {
            error: "server_error",
            error_description: "Could not reach Last.fm.",
          },
          502,
        );
      }
    }

    return badRequest("Not found.", 404);
  }

  return { handle };
}

/** Config entry for Better Auth's Generic OAuth plugin. */
export function lastfmProvider(config: {
  adapterUrl: string;
  apiKey: string;
  adapterClientSecret: string;
  providerId?: string;
}): GenericOAuthConfig {
  const base = publicUrl(config.adapterUrl).href.replace(/\/$/, "");
  return {
    providerId: config.providerId ?? "lastfm",
    clientId: config.apiKey,
    clientSecret: config.adapterClientSecret,
    tokenEndpointAuth: { method: "client_secret_post" as const },
    authorizationUrl: `${base}/authorize`,
    tokenUrl: `${base}/token`,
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
      // A username can be reassigned. Keep the subject independent of optional
      // fields such as user.id, and require a matching registration record.
      const profileRequest = new URL(LASTFM_API_URL);
      profileRequest.search = new URLSearchParams({
        method: "user.getInfo",
        api_key: config.apiKey,
        user: username,
        format: "json",
      }).toString();
      try {
        const response = await fetch(profileRequest, {
          redirect: "error",
          cache: "no-store",
          signal: AbortSignal.timeout(8000),
        });
        if (!response.ok) return null;
        const body = (await response.json()) as {
          error?: number;
          user?: {
            name?: string;
            realname?: string;
            registered?: { unixtime?: string | number };
            image?: Array<{ "#text"?: string }>;
          };
        };
        const user = body.user;
        const registered = user?.registered?.unixtime;
        if (
          body.error ||
          typeof user?.name !== "string" ||
          user.name.toLowerCase() !== username.toLowerCase() ||
          (typeof registered !== "string" && typeof registered !== "number") ||
          !/^[1-9]\d{8,10}$/.test(String(registered))
        )
          return null;
        const image = user.image?.[2]?.["#text"];
        return {
          id: `${username.toLowerCase()}:${registered}`,
          username,
          name:
            (typeof user.realname === "string" && user.realname.trim()) ||
            username,
          image:
            typeof image === "string" && image.startsWith("https://")
              ? image
              : undefined,
          emailVerified: false,
          profileUrl: `https://www.last.fm/user/${encodeURIComponent(username)}`,
        };
      } catch {
        return null;
      }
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
