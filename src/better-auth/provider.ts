import type { GenericOAuthConfig } from "better-auth/plugins/generic-oauth";
import { bridgeRoutes } from "../bridge/routes.js";
import { getProfile } from "../lastfm/user.js";
import type { LastfmProviderOptions } from "../types/config.js";
import { accountSubject, mapProfileToUser, toUserInfo } from "./profile.js";

/** Configures Last.fm sign-in for Better Auth's Generic OAuth plugin. */
export function lastfmProvider(
  config: LastfmProviderOptions,
): GenericOAuthConfig {
  const routes = bridgeRoutes(config.adapterUrl);
  const lastfm = { apiKey: config.apiKey, fetch: config.fetch };

  return {
    providerId: config.providerId ?? "lastfm",
    clientId: config.apiKey,
    clientSecret: config.adapterClientSecret,
    tokenEndpointAuth: { method: "client_secret_post" },
    authorizationUrl: routes.authorizationUrl,
    tokenUrl: routes.tokenUrl,
    pkce: true,
    scopes: [],
    accountSubject: ({ profile }) => accountSubject(profile),
    mapProfileToUser,
    getUserInfo: async (tokens) => {
      const username = tokens.raw?.lastfm_username;

      if (typeof username !== "string" || !username) {
        return null;
      }

      const profile = await getProfile(username, lastfm);

      return profile ? toUserInfo(username, profile) : null;
    },
  };
}
