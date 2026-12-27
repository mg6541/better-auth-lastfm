import type { LastfmResult } from "../types/lastfm.js";

const API_URL = "https://ws.audioscrobbler.com/2.0/";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function request(
  params: Record<string, string>,
  timeoutMs: number,
  fetchImpl?: typeof fetch,
): Promise<LastfmResult<Record<string, unknown>>> {
  const url = new URL(API_URL);

  url.search = new URLSearchParams({ ...params, format: "json" }).toString();

  try {
    const send = fetchImpl ?? fetch;

    const response = await send(url, {
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      return { error: "rejected" };
    }

    const body: unknown = await response.json();

    if (body === null) {
      return { error: "unavailable" };
    }

    if (!isRecord(body) || body.error) {
      return { error: "invalid_response" };
    }

    return { data: body };
  } catch {
    return { error: "unavailable" };
  }
}
