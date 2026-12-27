import type { LastfmClientOptions, LastfmProfile } from "../types/lastfm.js";
import { isRecord, request } from "./request.js";

// Look up the authenticated username without sending the session key.
export async function getProfile(
  username: string,
  { apiKey, fetch }: LastfmClientOptions,
): Promise<LastfmProfile | null> {
  const result = await request(
    { method: "user.getInfo", api_key: apiKey, user: username },
    8_000,
    fetch,
  );

  if ("error" in result) {
    return null;
  }

  const { user } = result.data;

  if (
    !isRecord(user) ||
    typeof user.name !== "string" ||
    user.name.toLowerCase() !== username.toLowerCase() ||
    !isRecord(user.registered)
  ) {
    return null;
  }

  const registered = user.registered.unixtime;

  if (
    (typeof registered !== "string" && typeof registered !== "number") ||
    !/^[1-9]\d{8,10}$/.test(String(registered))
  ) {
    return null;
  }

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
