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
  const requests: URL[] = [];
  const adapter = createLastfmAdapter({
    baseUrl,
    apiKey: "test-api-key",
    apiSecret: secret,
    clientSecret: secret,
    allowedRedirectUris: [redirectUri],
    store: new MemoryOneTimeStore(),
    fetch: async (input) => {
      const url = new URL(input.toString());
      requests.push(url);
      if (url.searchParams.get("method") === "auth.getSession") {
        return Response.json({
          session: { key: "lastfm-session-key", name: "radioheadfan" },
        });
      }
      throw new Error("Unexpected method");
    },
  });
  return { adapter, requests };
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
    const { adapter, requests } = setup();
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
    const exchange = requests[0]!;
    const expectedSig = createHash("md5")
      .update(
        `api_keytest-api-keymethodauth.getSessiontokenlastfm-one-time-token${secret}`,
      )
      .digest("hex");
    expect(exchange.searchParams.get("api_sig")).toBe(expectedSig);

    const provider = lastfmProvider({
      adapterUrl: "https://bridge.example.test",
      apiKey: "test-api-key",
      adapterClientSecret: secret,
    });
    const profileFetch = vi.fn(async (_input: URL) =>
      Response.json({
        user: {
          registered: { unixtime: "1260054213" },
          name: "radioheadfan",
          realname: "Radiohead Fan",
          url: "https://www.last.fm/user/radioheadfan",
          image: [
            { "#text": "" },
            { "#text": "small.png" },
            { "#text": "https://example.test/medium.png" },
          ],
        },
      }),
    );
    vi.stubGlobal("fetch", profileFetch);
    try {
      const profile = await provider.getUserInfo!({
        accessToken: "lastfm-session-key",
        raw: { lastfm_username: "radioheadfan" },
      });
      expect(profile).toEqual({
        id: "radioheadfan:1260054213",
        username: "radioheadfan",
        name: "Radiohead Fan",
        image: "https://example.test/medium.png",
        emailVerified: false,
        profileUrl: "https://www.last.fm/user/radioheadfan",
      });
      expect(profileFetch).toHaveBeenCalledOnce();
      const profileUrl = profileFetch.mock.calls[0]![0];
      expect(profileUrl.searchParams.get("user")).toBe("radioheadfan");
      expect(profileUrl.searchParams.has("sk")).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { error: 17, message: "Login required" },
          { status: 401 },
        ),
      ),
    );
    try {
      const rejectedProfile = await provider.getUserInfo!({
        accessToken: "lastfm-session-key",
        raw: { lastfm_username: "radioheadfan" },
      });
      expect(rejectedProfile).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
    expect(requests).toHaveLength(1);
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

  it("requires a matching client secret and only accepts a code once", async () => {
    const { adapter } = setup();
    const authorize = await request(
      adapter,
      `/authorize?${new URLSearchParams({ ...pkce, redirect_uri: callbackUrl, state: "state", client_id: "test-api-key" })}`,
    );
    const bridgeState = new URL(
      new URL(authorize.headers.get("location")!).searchParams.get("cb")!,
    ).searchParams.get("state")!;
    const callback = await request(
      adapter,
      `/callback?${new URLSearchParams({ state: bridgeState, token: "one-time" })}`,
    );
    const code = new URL(callback.headers.get("location")!).searchParams.get(
      "code",
    )!;
    const form = (clientSecret: string) =>
      new URLSearchParams({
        grant_type: "authorization_code",
        code_verifier: verifier,
        code,
        redirect_uri: callbackUrl,
        client_id: "test-api-key",
        client_secret: clientSecret,
      });
    const invalid = await request(adapter, "/token", {
      method: "POST",
      body: form("wrong"),
    });
    expect(invalid.status).toBe(400);
    const valid = await request(adapter, "/token", {
      method: "POST",
      body: form(secret),
    });
    expect(valid.status).toBe(200);
    const replay = await request(adapter, "/token", {
      method: "POST",
      body: form(secret),
    });
    expect(replay.status).toBe(400);
  });
});

it("refuses a missing or mismatched registration record", async () => {
  const provider = lastfmProvider({
    adapterUrl: "https://bridge.example.test",
    apiKey: "test-api-key",
    adapterClientSecret: secret,
  });
  const tokens = { accessToken: "test", raw: { lastfm_username: "Listener" } };
  try {
    for (const user of [
      { name: "Listener" },
      { name: "Another", registered: { unixtime: "1260054213" } },
    ]) {
      vi.stubGlobal("fetch", async () => Response.json({ user }));
      expect(await provider.getUserInfo!(tokens)).toBeNull();
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

it("burns a code after a wrong PKCE verifier", async () => {
  const { adapter, requests } = setup();
  const params = new URLSearchParams({
    ...pkce,
    redirect_uri: callbackUrl,
    state: "state",
    client_id: "test-api-key",
  });
  const first = await request(adapter, "/authorize?" + params);
  const cb = new URL(
    new URL(first.headers.get("location")!).searchParams.get("cb")!,
  );
  cb.searchParams.set("token", "one-time");
  const back = await adapter.handle(new Request(cb));
  const code = new URL(back.headers.get("location")!).searchParams.get("code")!;
  for (const code_verifier of ["x".repeat(64), verifier]) {
    const res = await request(adapter, "/token", {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        code_verifier,
        redirect_uri: callbackUrl,
        client_id: "test-api-key",
        client_secret: secret,
      }),
    });
    expect(res.status).toBe(400);
  }
  expect(requests).toHaveLength(0);
});
