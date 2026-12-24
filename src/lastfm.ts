import { createHash } from "node:crypto";

const AUTHORIZE_URL = "https://www.last.fm/api/auth/";
const API_URL = "https://ws.audioscrobbler.com/2.0/";

type Result<T> =
  | { data: T }
  | { error: "rejected" | "invalid_response" | "unavailable" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function apiSignature(params: Record<string, string>, apiSecret: string) {
  // Sign the sorted, unencoded parameters before adding api_sig and format.
  const signed = Object.entries(params)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, value]) => name + value)
    .join("");
  return createHash("md5").update(signed + apiSecret, "utf8").digest("hex");
}

export function createLastfmClient(apiKey: string, fetchImpl?: typeof fetch) {
  function consentUrl(callback: URL) {
    const url = new URL(AUTHORIZE_URL);
    url.searchParams.set("api_key", apiKey);
    url.searchParams.set("cb", callback.toString());
    return url.toString();
  }

  async function request(
    params: Record<string, string>,
    timeoutMs: number,
  ): Promise<Result<Record<string, unknown>>> {
    const url = new URL(API_URL);
    url.search = new URLSearchParams({ ...params, format: "json" }).toString();
    try {
      const send = fetchImpl ?? fetch;
      const response = await send(url, {
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) return { error: "rejected" };
      const body: unknown = await response.json();
      if (body === null) return { error: "unavailable" };
      if (!isRecord(body) || body.error) return { error: "invalid_response" };
      return { data: body };
    } catch {
      return { error: "unavailable" };
    }
  }

  async function getSession(
    token: string,
    apiSecret: string,
  ): Promise<Result<{ key: string; name: string }>> {
    const params = { method: "auth.getSession", api_key: apiKey, token };
    const result = await request(
      { ...params, api_sig: apiSignature(params, apiSecret) },
      10_000,
    );
    if ("error" in result) return result;
    const { session } = result.data;
    if (
      !isRecord(session) ||
      typeof session.key !== "string" ||
      !session.key.trim() ||
      typeof session.name !== "string" ||
      !session.name.trim()
    )
      return { error: "invalid_response" };
    return { data: { key: session.key, name: session.name } };
  }

  // Look up the authenticated username without sending the session key.
  async function getProfile(username: string) {
    const result = await request(
      { method: "user.getInfo", api_key: apiKey, user: username },
      8_000,
    );
    if ("error" in result) return null;
    const { user } = result.data;
    if (
      !isRecord(user) ||
      typeof user.name !== "string" ||
      user.name.toLowerCase() !== username.toLowerCase() ||
      !isRecord(user.registered)
    )
      return null;
    const registered = user.registered.unixtime;
    if (
      (typeof registered !== "string" && typeof registered !== "number") ||
      !/^[1-9]\d{8,10}$/.test(String(registered))
    )
      return null;
    const image = Array.isArray(user.image)
      ? user.image[2]?.["#text"]
      : undefined;
    let profileUrl: string;
    try {
      profileUrl = "https://www.last.fm/user/" + encodeURIComponent(username);
    } catch {
      return null;
    }
    return {
      registered: String(registered),
      name:
        (typeof user.realname === "string" && user.realname.trim()) || username,
      image:
        typeof image === "string" && image.startsWith("https://")
          ? image
          : undefined,
      profileUrl,
    };
  }

  return { consentUrl, getSession, getProfile };
}
