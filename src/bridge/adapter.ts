import { createAuthorization } from "../authorization/lifecycle.js";
import type { LastfmAdapterOptions } from "../types/config.js";
import { authorize } from "./authorize.js";
import { callback } from "./callback.js";
import { textResponse } from "./http.js";
import { bridgeRoutes, redirectAllowlist } from "./routes.js";
import { token } from "./token.js";

/** Creates the HTTP handler for the three Last.fm bridge routes. */
export function createLastfmAdapter(options: LastfmAdapterOptions) {
  const routes = bridgeRoutes(options.baseUrl);
  const allowedRedirectUris = redirectAllowlist(options.allowedRedirectUris);

  const { apiKey, apiSecret, clientSecret, fetch } = options;

  if (!apiKey || !apiSecret || !clientSecret) {
    throw new Error("apiKey, apiSecret, and clientSecret are required");
  }

  const authorization = createAuthorization(options.store, options.ttlMs);
  const authorizeOptions = {
    apiKey,
    callbackUrl: routes.callbackUrl,
    allowedRedirectUris,
  };

  const tokenOptions = { apiKey, apiSecret, clientSecret, fetch };

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);

    switch (routes.match(url, request.method)) {
      case "authorize":
        return authorize(url, authorizeOptions, authorization);
      case "callback":
        return callback(url, authorization);
      case "token":
        return token(request, tokenOptions, authorization);
      default:
        return textResponse("Not found.", 404);
    }
  }

  return { handle };
}
