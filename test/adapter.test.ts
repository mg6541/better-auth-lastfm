import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  createLastfmAdapter,
  lastfmProvider,
  MemoryOneTimeStore,
} from "../src/index.js";

const bridgeUrl = "https://bridge.example.test";
const callbackUrl = "https://app.example.test/api/auth/callback/lastfm";
const secret = "test-lastfm-secret";

const verifier = "v".repeat(64);
const pkce = {
  response_type: "code",
  code_challenge_method: "S256",
  code_challenge: createHash("sha256").update(verifier).digest("base64url"),
};

function setup(baseUrl = bridgeUrl, redirectUri = callbackUrl) {
  const exchange = vi.fn<typeof fetch>(async () =>
    Response.json({
      session: { key: "lastfm-session-key", name: "radioheadfan" },
    }),
  );
  const adapter = createLastfmAdapter({
    baseUrl,
    apiKey: "test-api-key",
    apiSecret: secret,
    clientSecret: secret,
    allowedRedirectUris: [redirectUri],
    store: new MemoryOneTimeStore(),
    fetch: exchange,
  });
  return { adapter, exchange };
}

async function request(
  adapter: ReturnType<typeof createLastfmAdapter>,
  path: string,
  init?: RequestInit,
) {
  return adapter.handle(new Request(bridgeUrl + path, init));
}

describe("Last.fm Better Auth bridge", () => {
  it("completes the Last.fm authorization and session exchange", async () => {
    const { adapter, exchange } = setup();
    const authorize = await request(
      adapter,
      `/authorize?${new URLSearchParams({ ...pkce, redirect_uri: callbackUrl, state: "better-auth-state", client_id: "test-api-key" })}`,
    );
    expect(authorize.status).toBe(302);
    const lastfmUrl = new URL(authorize.headers.get("location")!);
    expect(lastfmUrl.origin + lastfmUrl.pathname).toBe(
      "https://www.last.fm/api/auth/",
    );
    expect(lastfmUrl.searchParams.get("api_key")).toBe("test-api-key");
    const bridgeState = new URL(
      lastfmUrl.searchParams.get("cb")!,
    ).searchParams.get("state");

    const callback = await request(
      adapter,
      `/callback?${new URLSearchParams({ state: bridgeState!, token: "lastfm-one-time-token" })}`,
    );
    expect(callback.status).toBe(302);
    const betterAuthCallback = new URL(callback.headers.get("location")!);
    expect(betterAuthCallback.origin + betterAuthCallback.pathname).toBe(
      "https://app.example.test/api/auth/callback/lastfm",
    );
    expect(betterAuthCallback.searchParams.get("state")).toBe(
      "better-auth-state",
    );
    const code = betterAuthCallback.searchParams.get("code")!;

    const token = await request(adapter, "/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code_verifier: verifier,
        code,
        redirect_uri: callbackUrl,
        client_id: "test-api-key",
        client_secret: secret,
      }),
    });
    expect(token.status).toBe(200);
    expect(await token.json()).toEqual({
      access_token: "lastfm-session-key",
      token_type: "Bearer",
      lastfm_username: "radioheadfan",
    });
    expect(exchange).toHaveBeenCalledOnce();
    const [input, init] = exchange.mock.calls[0]!;
    const url = new URL(input.toString());
    expect(url.origin + url.pathname).toBe("https://ws.audioscrobbler.com/2.0/");
    expect(init).toMatchObject({
      cache: "no-store",
      redirect: "error",
      signal: expect.any(AbortSignal),
    });
    const expectedSig = createHash("md5")
      .update(
        `api_keytest-api-keymethodauth.getSessiontokenlastfm-one-time-token${secret}`,
      )
      .digest("hex");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      method: "auth.getSession",
      api_key: "test-api-key",
      token: "lastfm-one-time-token",
      api_sig: expectedSig,
      format: "json",
    });
  });

  it.each(["?", "#", "?q=1", "#fragment"])(
    "rejects configured URLs ending in %s during initialization",
    (suffix) => {
      const baseUrl = bridgeUrl + "/api/lastfm" + suffix;
      expect(() => setup(baseUrl)).toThrow(/query or fragment/);
      expect(() => setup(bridgeUrl, callbackUrl + suffix)).toThrow(
        /query or fragment/,
      );
      expect(() =>
        lastfmProvider({
          adapterUrl: baseUrl,
          apiKey: "test-api-key",
          adapterClientSecret: secret,
        }),
      ).toThrow(/query or fragment/);
    },
  );

  it("matches incoming origins, paths and methods exactly", async () => {
    const { adapter } = setup(bridgeUrl + "/bridge///");
    for (const [method, url] of [
      ["GET", bridgeUrl + "/bridge//authorize"],
      ["GET", bridgeUrl + "/bridge/callback/"],
      ["POST", bridgeUrl + "/bridge//token"],
      ["GET", bridgeUrl + "/bridge/token"],
      ["GET", "https://other.example.test/bridge/authorize"],
    ]) {
      const response = await adapter.handle(new Request(url, { method }));
      expect(response.status).toBe(404);
    }
  });

  it("keeps the exact Better Auth callback allowlist", async () => {
    const { adapter } = setup();
    const params = new URLSearchParams({
      ...pkce,
      redirect_uri: callbackUrl + "/",
      state: "state",
      client_id: "test-api-key",
    });
    const response = await request(adapter, "/authorize?" + params);
    expect(response.status).toBe(400);
    expect(await response.text()).toBe("Invalid redirect_uri.");
  });

  it("rejects unregistered redirect URIs, mismatched state, and replayed callbacks", async () => {
    const { adapter } = setup();
    const openRedirect = await request(
      adapter,
      `/authorize?${new URLSearchParams({ ...pkce, redirect_uri: "https://attacker.test/steal", state: "state", client_id: "test-api-key" })}`,
    );
    expect(openRedirect.status).toBe(400);

    const authorize = await request(
      adapter,
      `/authorize?${new URLSearchParams({ ...pkce, redirect_uri: callbackUrl, state: "state", client_id: "test-api-key" })}`,
    );
    const bridgeState = new URL(
      new URL(authorize.headers.get("location")!).searchParams.get("cb")!,
    ).searchParams.get("state")!;
    const badState = await request(
      adapter,
      `/callback?${new URLSearchParams({ state: "wrong-state", token: "one-time" })}`,
    );
    expect(badState.status).toBe(400);
    const callback = await request(
      adapter,
      `/callback?${new URLSearchParams({ state: bridgeState, token: "one-time" })}`,
    );
    expect(callback.status).toBe(302);
    const replay = await request(
      adapter,
      `/callback?${new URLSearchParams({ state: bridgeState, token: "replay" })}`,
    );
    expect(replay.status).toBe(400);
  });
});
