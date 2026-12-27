import type { GenericOAuthUserInfo } from "better-auth/plugins/generic-oauth";
import { createHash } from "node:crypto";
import type { LastfmProfile } from "../types/lastfm.js";

export function toUserInfo(username: string, profile: LastfmProfile) {
  // Reassigned usernames must not inherit a previous listener's account.
  return {
    id: `${username.toLowerCase()}:${profile.registered}`,
    username,
    name: profile.name,
    image: profile.image,
    emailVerified: false,
    profileUrl: profile.profileUrl,
  };
}

export function accountSubject(profile: GenericOAuthUserInfo) {
  if (profile.id == null) {
    throw new Error("Last.fm profile did not include an id");
  }

  return profile.id;
}

export function mapProfileToUser(profile: GenericOAuthUserInfo) {
  const id = accountSubject(profile);
  const stableId = createHash("sha256").update(String(id)).digest("hex");

  return {
    email: `${stableId}@lastfm.invalid`,
    emailVerified: false,
    name: profile.name ?? String(id),
    image: profile.image,
  };
}
