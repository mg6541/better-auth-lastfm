import { createHash } from "node:crypto";
import type {
  LastfmClientOptions,
  LastfmResult,
  LastfmSession,
} from "../types/lastfm.js";
import { isRecord, request } from "./request.js";

const AUTHORIZE_URL = "https://www.last.fm/api/auth/";

function apiSignature(params: Record<string, string>, apiSecret: string) {
  // Sign the sorted, unencoded parameters before adding api_sig and format.
  const signed = Object.entries(params)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, value]) => name + value)
    .join("");

  return createHash("md5")
    .update(signed + apiSecret, "utf8")
    .digest("hex");
}

export function consentUrl(apiKey: string, callback: URL) {
  const url = new URL(AUTHORIZE_URL);

  url.searchParams.set("api_key", apiKey);
  url.searchParams.set("cb", callback.toString());

  return url.toString();
}

export async function getSession(
  token: string,
  apiSecret: string,
  { apiKey, fetch }: LastfmClientOptions,
): Promise<LastfmResult<LastfmSession>> {
  const params = { method: "auth.getSession", api_key: apiKey, token };

  const result = await request(
    { ...params, api_sig: apiSignature(params, apiSecret) },
    10_000,
    fetch,
  );

  if ("error" in result) {
    return result;
  }

  const { session } = result.data;

  if (
    !isRecord(session) ||
    typeof session.key !== "string" ||
    !session.key.trim() ||
    typeof session.name !== "string" ||
    !session.name.trim()
  ) {
    return { error: "invalid_response" };
  }

  return { data: { key: session.key, name: session.name } };
}
