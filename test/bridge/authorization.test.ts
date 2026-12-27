import { createHash } from "node:crypto";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createLastfmAdapter, MemoryOneTimeStore } from "../../src/index.js";

const baseUrl = "https://bridge.example.test";
const redirectUri = "https://app.example.test/api/auth/callback/lastfm";
const verifier = "v".repeat(64);
const ttlMs = 1_000;

afterEach(() => vi.restoreAllMocks());

function setup() {
  const store = new MemoryOneTimeStore();

  const exchange = vi.fn(async () =>
    Response.json({ session: { key: "session", name: "Listener" } }),
  );

  const { handle } = createLastfmAdapter({
    baseUrl,
    apiKey: "api-key",
    apiSecret: "api-secret",
    clientSecret: "client-secret",
    allowedRedirectUris: [redirectUri],
    store,
    ttlMs,
    fetch: exchange,
  });

  function authorize() {
    const params = new URLSearchParams({
      client_id: "api-key",
      redirect_uri: redirectUri,
      state: "better-auth-state",
      response_type: "code",
      code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    });

    return handle(new Request(baseUrl + "/authorize?" + params));
  }

  async function begin() {
    const response = await authorize();

    expect(response.status).toBe(302);

    const consent = new URL(response.headers.get("location")!);

    return new URL(consent.searchParams.get("cb")!).searchParams.get("state")!;
  }

  function callback(state: string, token = "one-time-token") {
    const params = new URLSearchParams({ state, token });

    return handle(new Request(baseUrl + "/callback?" + params));
  }

  async function issueCode(state: string) {
    const response = await callback(state);

    expect(response.status).toBe(302);

    return new URL(response.headers.get("location")!).searchParams.get("code")!;
  }

  function redeem(code: string, overrides: Record<string, string> = {}) {
    return handle(
      new Request(baseUrl + "/token", {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: "api-key",
          client_secret: "client-secret",
          redirect_uri: redirectUri,
          code_verifier: verifier,
          code,
          ...overrides,
        }),
      }),
    );
  }

  return { store, exchange, authorize, begin, callback, issueCode, redeem };
}

describe("One-time authorization", () => {
  test("expires bridge state at the exact deadline", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(0);
    const flow = setup();
    const state = await flow.begin();

    clock.mockReturnValue(ttlMs);

    expect((await flow.callback(state)).status).toBe(400);
    expect(flow.exchange).not.toHaveBeenCalled();
  });

  test.each([
    [ttlMs - 1, 200],
    [ttlMs, 400],
  ])("checks a code at age %i ms", async (age, status) => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(0);
    const flow = setup();
    const state = await flow.begin();

    clock.mockReturnValue(ttlMs - 1);

    const code = await flow.issueCode(state);

    clock.mockReturnValue(ttlMs - 1 + age);

    expect((await flow.redeem(code)).status).toBe(status);
    expect(flow.exchange).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
  });

  test("rejects a state at the token route without consuming it", async () => {
    const flow = setup();
    const state = await flow.begin();

    expect((await flow.redeem(state)).status).toBe(400);

    await flow.issueCode(state);

    expect(flow.exchange).not.toHaveBeenCalled();
  });

  test("rejects a code at the callback without consuming it", async () => {
    const flow = setup();
    const code = await flow.issueCode(await flow.begin());

    expect((await flow.callback(code)).status).toBe(400);
    expect((await flow.redeem(code)).status).toBe(200);
  });

  test("keeps state available when the Last.fm token is missing", async () => {
    const flow = setup();
    const state = await flow.begin();

    expect((await flow.callback(state, "")).status).toBe(400);

    await flow.issueCode(state);
  });

  test("allows only one concurrent callback and one redemption", async () => {
    const flow = setup();
    const state = await flow.begin();

    const callbacks = await Promise.all([
      flow.callback(state),
      flow.callback(state),
    ]);

    expect(callbacks.map((r) => r.status).sort()).toEqual([302, 400]);

    const winner = callbacks.find((r) => r.status === 302)!;
    const redirect = new URL(winner.headers.get("location")!);
    const code = redirect.searchParams.get("code")!;
    const results = await Promise.all([flow.redeem(code), flow.redeem(code)]);

    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
    expect((await flow.redeem(code)).status).toBe(400);
    expect(flow.exchange).toHaveBeenCalledOnce();
  });

  test.each([
    ["client_secret", "wrong"],
    ["client_id", "wrong"],
    ["code_verifier", "too-short"],
    ["redirect_uri", ""],
  ])("allows a corrected %s before consumption", async (field, value) => {
    const flow = setup();
    const code = await flow.issueCode(await flow.begin());
    const rejected = await flow.redeem(code, { [field]: value });

    expect(rejected.status).toBe(400);
    expect(flow.exchange).not.toHaveBeenCalled();
    expect((await flow.redeem(code)).status).toBe(200);
    expect((await flow.redeem(code)).status).toBe(400);
    expect(flow.exchange).toHaveBeenCalledOnce();
  });

  test.each([
    ["code_verifier", "x".repeat(64)],
    ["redirect_uri", redirectUri + "/"],
  ])("consumes the code on a mismatched %s", async (field, value) => {
    const flow = setup();
    const code = await flow.issueCode(await flow.begin());

    expect((await flow.redeem(code, { [field]: value })).status).toBe(400);
    expect((await flow.redeem(code)).status).toBe(400);
    expect(flow.exchange).not.toHaveBeenCalled();
  });

  test.each([
    {
      scenario: "HTTP rejection",
      respond: async () => new Response("private details", { status: 401 }),
      status: 400,
      description: "Last.fm session exchange failed.",
    },
    {
      scenario: "Last.fm error in a successful HTTP response",
      respond: async () =>
        Response.json({
          error: 14,
          message: "private details",
          session: { key: "session", name: "Listener" },
        }),
      status: 400,
      description: "Last.fm returned an invalid session.",
    },
    {
      scenario: "malformed JSON",
      respond: async () => new Response("private details"),
      status: 502,
      description: "Could not reach Last.fm.",
    },
    {
      scenario: "null response",
      respond: async () => Response.json(null),
      status: 502,
      description: "Could not reach Last.fm.",
    },
    {
      scenario: "network failure",
      respond: async () => {
        throw new Error("private details");
      },
      status: 502,
      description: "Could not reach Last.fm.",
    },
  ])(
    "consumes the code on $scenario",
    async ({ respond, status, description }) => {
      const flow = setup();
      const code = await flow.issueCode(await flow.begin());

      flow.exchange.mockImplementationOnce(respond);

      const response = await flow.redeem(code);

      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({
        error: status === 400 ? "invalid_grant" : "server_error",
        error_description: description,
      });
      expect((await flow.redeem(code)).status).toBe(400);
      expect(flow.exchange).toHaveBeenCalledOnce();
    },
  );

  test.each([
    { key: "  ", name: "Listener" },
    { key: "session", name: "" },
    { key: 42, name: "Listener" },
    { key: "session" },
  ])("rejects an invalid session %j", async (session) => {
    const flow = setup();
    const code = await flow.issueCode(await flow.begin());

    flow.exchange.mockResolvedValueOnce(Response.json({ session }));

    const response = await flow.redeem(code);

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "invalid_grant",
      error_description: "Last.fm returned an invalid session.",
    });
  });
});

describe("One-time store failures", () => {
  const failure = new Error("private storage details");

  async function expectFailure(response: Response) {
    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.has("location")).toBe(false);
    expect(await response.text()).not.toContain(failure.message);
  }

  test("does not redirect if saving the initial state fails", async () => {
    const flow = setup();

    vi.spyOn(flow.store, "put").mockRejectedValueOnce(failure);
    await expectFailure(await flow.authorize());
  });

  test("handles a failed state lookup without issuing a code", async () => {
    const flow = setup();
    const state = await flow.begin();

    vi.spyOn(flow.store, "take").mockRejectedValueOnce(failure);
    await expectFailure(await flow.callback(state));

    expect(flow.exchange).not.toHaveBeenCalled();
  });

  test("requires a fresh sign-in if saving the code fails", async () => {
    const flow = setup();
    const state = await flow.begin();

    vi.spyOn(flow.store, "put").mockRejectedValueOnce(failure);
    await expectFailure(await flow.callback(state));

    expect((await flow.callback(state)).status).toBe(400);

    const fresh = await flow.issueCode(await flow.begin());

    expect((await flow.redeem(fresh)).status).toBe(200);
  });

  test("skips Last.fm if taking the code fails", async () => {
    const flow = setup();
    const code = await flow.issueCode(await flow.begin());

    vi.spyOn(flow.store, "take").mockRejectedValueOnce(failure);

    const response = await flow.redeem(code);

    await expectFailure(response.clone());

    expect(await response.json()).toMatchObject({ error: "server_error" });
    expect(flow.exchange).not.toHaveBeenCalled();
  });
});
