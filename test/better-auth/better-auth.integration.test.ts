import { getTestInstance } from "better-auth/test";
import { genericOAuth } from "better-auth/plugins";
import { afterEach, expect, test, vi } from "vitest";
import {
  createLastfmAdapter,
  lastfmProvider,
  MemoryOneTimeStore,
} from "../../src/index.js";

const origin = "http://localhost:3000";
const callback = origin + "/api/auth/callback/lastfm";
const apiKey = "lastfm-test-api-key";
const clientSecret = "test-bridge-secret";

afterEach(() => vi.unstubAllGlobals());

async function setup(mount = "/bridge", expectedMount = mount) {
  const adapterUrl = origin + mount;
  const expectedBase = origin + expectedMount;

  const exchange = vi.fn(async () =>
    Response.json({
      session: { key: "session-secret", name: "Listener" },
    }),
  );

  const bridge = createLastfmAdapter({
    baseUrl: adapterUrl,
    apiKey,
    apiSecret: "test-lastfm-secret",
    clientSecret,
    allowedRedirectUris: [callback],
    store: new MemoryOneTimeStore(),
    fetch: exchange,
  });

  let profile: object = {
    name: "Listener",
    id: "123",
    registered: { unixtime: "1260054213" },
  };

  const { auth, client, cookieSetter } = await getTestInstance({
    logger: { disabled: true },
    plugins: [
      genericOAuth({
        config: [
          lastfmProvider({
            adapterUrl,
            apiKey,
            adapterClientSecret: clientSecret,
            fetch: async () => Response.json({ user: profile }),
          }),
        ],
      }),
    ],
  });

  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);

      if (req.url === expectedBase + "/token") {
        return bridge.handle(req);
      }

      throw new Error("Unexpected outbound request");
    },
  );

  async function start() {
    const headers = new Headers();

    const result = await client.signIn.social({
      provider: "lastfm",
      callbackURL: origin + "/after-login",
      fetchOptions: { onSuccess: cookieSetter(headers) },
    });

    expect(result.data?.redirect).toBe(true);

    const url = new URL(result.data!.url!);

    expect(url.origin + url.pathname).toBe(expectedBase + "/authorize");
    expect(url.searchParams.get("client_id")).toBe(apiKey);
    expect(url.searchParams.get("redirect_uri")).toBe(callback);
    expect(url.searchParams.get("state")).toBeTruthy();

    const redirect = await bridge.handle(new Request(url));
    const consent = new URL(redirect.headers.get("location")!);

    expect(consent.origin).toBe("https://www.last.fm");

    const cb = new URL(consent.searchParams.get("cb")!);

    expect(cb.origin + cb.pathname).toBe(expectedBase + "/callback");

    cb.searchParams.set("token", "one-use-lastfm-token");

    const back = await bridge.handle(new Request(cb));
    const location = new URL(back.headers.get("location")!);

    expect(location.searchParams.get("state")).toBe(
      url.searchParams.get("state"),
    );
    expect(location.href).not.toContain("one-use-lastfm-token");

    return { location, headers };
  }

  async function login() {
    const { location, headers } = await start();
    const response = await auth.handler(new Request(location, { headers }));

    expect(response.headers.get("location")).toBe(origin + "/after-login");

    const cookie = response.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");

    const session = await auth.api.getSession({
      headers: new Headers({ cookie }),
    });

    expect(session?.user.emailVerified).toBe(false);
    expect(session?.user.email).toMatch(/@lastfm\.invalid$/);
    expect(JSON.stringify(session)).not.toContain("session-secret");

    const accounts = await auth.api.listUserAccounts({
      headers: new Headers({ cookie }),
    });

    expect(accounts).toHaveLength(1);
    expect(accounts[0].providerId).toBe("lastfm");

    return session!.user.id;
  }

  return {
    auth,
    start,
    login,
    exchange,
    setProfile(value: object) {
      profile = value;
    },
  };
}

test.each([
  ["/", ""],
  ["///", ""],
  ["/api/lastfm", "/api/lastfm"],
  ["/api/lastfm/", "/api/lastfm"],
  ["/api/lastfm///", "/api/lastfm"],
  ["/nested//bridge/", "/nested//bridge"],
])(
  "completes sign-in with the bridge mounted at %s",
  async (mount, expected) => {
    const flow = await setup(mount, expected);

    await flow.login();

    expect(flow.exchange).toHaveBeenCalledOnce();
  },
);

test("recognizes the same returning user when optional profile fields disappear", async () => {
  const flow = await setup();
  const first = await flow.login();

  flow.setProfile({ name: "Listener", registered: { unixtime: "1260054213" } });

  expect(await flow.login()).toBe(first);

  flow.setProfile({ name: "Listener", registered: { unixtime: "1550054213" } });

  expect(await flow.login()).not.toBe(first);
  expect(flow.exchange).toHaveBeenCalledTimes(3);
});

test("rejects a callback without the initiating browser cookie before exchange", async () => {
  const { start, auth, exchange } = await setup();
  const { location } = await start();
  const result = await auth.handler(new Request(location));

  expect(result.headers.get("location")).toContain("error=");
  expect(exchange).not.toHaveBeenCalled();
});
