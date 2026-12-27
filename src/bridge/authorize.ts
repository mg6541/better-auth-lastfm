import { isBase64Url32 } from "../authorization/validation.js";
import { consentUrl } from "../lastfm/auth.js";
import type { Authorization, AuthorizeOptions } from "../types/bridge.js";
import { redirectTo, STORE_FAILURE, textResponse } from "./http.js";

export async function authorize(
  url: URL,
  options: AuthorizeOptions,
  authorization: Authorization,
) {
  const redirectUri = url.searchParams.get("redirect_uri");
  const clientState = url.searchParams.get("state");
  const clientId = url.searchParams.get("client_id");

  if (clientId !== options.apiKey) {
    return textResponse("Invalid client_id.");
  }

  if (!redirectUri || !options.allowedRedirectUris.has(redirectUri)) {
    return textResponse("Invalid redirect_uri.");
  }

  if (!clientState || clientState.length > 512) {
    return textResponse("Missing or invalid state.");
  }

  const challenge = url.searchParams.get("code_challenge");

  if (
    url.searchParams.get("response_type") !== "code" ||
    url.searchParams.get("code_challenge_method") !== "S256" ||
    !isBase64Url32(challenge)
  ) {
    return textResponse("Authorization code with S256 PKCE required.");
  }

  const started = await authorization.beginAuthorization({
    redirectUri,
    clientState,
    challenge,
  });

  if ("error" in started) {
    return textResponse(STORE_FAILURE, 500);
  }

  const callbackUrl = new URL(options.callbackUrl);
  callbackUrl.searchParams.set("state", started.bridgeState);

  return redirectTo(consentUrl(options.apiKey, callbackUrl));
}
