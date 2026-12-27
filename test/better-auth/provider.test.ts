import { describe, expect, test, vi } from "vitest";
import { lastfmProvider } from "../../src/index.js";

const tokens = {
  accessToken: "lastfm-session-key",
  raw: { lastfm_username: "Listener" },
};

const user = { name: "Listener", registered: { unixtime: "1260054213" } };

function setup() {
  const profileFetch = vi.fn<typeof fetch>();

  const provider = lastfmProvider({
    adapterUrl: "https://bridge.example.test",
    apiKey: "test-api-key",
    adapterClientSecret: "bridge-secret",
    fetch: profileFetch,
  });

  return { profileFetch, getUserInfo: provider.getUserInfo! };
}

describe("Last.fm profile lookup", () => {
  test("looks up the session username without sending the session key", async () => {
    const { profileFetch, getUserInfo } = setup();

    profileFetch.mockResolvedValueOnce(
      Response.json({
        user: {
          name: "listener",
          registered: { unixtime: "1260054213" },
          realname: "  Radiohead Fan ",
          image: [
            { "#text": "" },
            { "#text": "small.png" },
            { "#text": "https://example.test/medium.png" },
          ],
        },
      }),
    );

    expect(await getUserInfo(tokens)).toEqual({
      id: "listener:1260054213",
      username: "Listener",
      name: "Radiohead Fan",
      image: "https://example.test/medium.png",
      emailVerified: false,
      profileUrl: "https://www.last.fm/user/Listener",
    });
    expect(profileFetch).toHaveBeenCalledOnce();

    const [input, init] = profileFetch.mock.calls[0]!;
    const request = new Request(input, init);
    const url = new URL(request.url);

    expect(url.origin + url.pathname).toBe(
      "https://ws.audioscrobbler.com/2.0/",
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      method: "user.getInfo",
      api_key: "test-api-key",
      user: "Listener",
      format: "json",
    });
    expect(request.method).toBe("GET");
    expect(request.headers.has("authorization")).toBe(false);
    expect(init).toMatchObject({
      cache: "no-store",
      redirect: "error",
      signal: expect.any(AbortSignal),
    });
  });

  test("accepts numeric registration times and drops insecure images", async () => {
    const { profileFetch, getUserInfo } = setup();

    profileFetch.mockResolvedValueOnce(
      Response.json({
        user: {
          name: "Listener",
          registered: { unixtime: 1260054213 },
          image: [{}, {}, { "#text": "http://example.test/medium.png" }],
        },
      }),
    );

    expect(await getUserInfo(tokens)).toMatchObject({
      id: "listener:1260054213",
      name: "Listener",
      image: undefined,
    });
  });

  test("skips the request without an authenticated username", async () => {
    const { profileFetch, getUserInfo } = setup();

    expect(await getUserInfo({ accessToken: "test" })).toBeNull();
    expect(profileFetch).not.toHaveBeenCalled();
  });

  test.each([
    { name: "Listener" },
    { name: "Another", registered: { unixtime: "1260054213" } },
    { name: "Listener", registered: { unixtime: "invalid" } },
  ])("rejects an unmatched registration record %j", async (user) => {
    const { profileFetch, getUserInfo } = setup();

    profileFetch.mockResolvedValueOnce(Response.json({ user }));

    expect(await getUserInfo(tokens)).toBeNull();
    expect(profileFetch).toHaveBeenCalledOnce();
  });

  test.each([
    ["HTTP rejection", async () => Response.json({ user }, { status: 401 })],
    ["Last.fm error", async () => Response.json({ user, error: 17 })],
    ["invalid JSON", async () => new Response("invalid JSON")],
    ["network failure", async () => Promise.reject(new Error("offline"))],
  ] as const)("returns null on %s", async (_, respond) => {
    const { profileFetch, getUserInfo } = setup();

    profileFetch.mockImplementationOnce(respond);

    expect(await getUserInfo(tokens)).toBeNull();
    expect(profileFetch).toHaveBeenCalledOnce();
  });
});
