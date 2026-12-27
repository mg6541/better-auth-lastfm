import { isBase64Url32, safeEqual } from "../authorization/validation.js";
import { getSession } from "../lastfm/auth.js";
import type { Authorization, TokenOptions } from "../types/bridge.js";
import { json, readBodyLimited, STORE_FAILURE, tokenError } from "./http.js";

export async function token(
  request: Request,
  options: TokenOptions,
  authorization: Authorization,
) {
  const body = await readBodyLimited(request, 16_384);

  if (body === null) {
    return tokenError("invalid_request", "Request body is too large.", 413);
  }

  const params = new URLSearchParams(body);

  if (params.get("grant_type") !== "authorization_code") {
    return tokenError("unsupported_grant_type");
  }

  const code = params.get("code");
  const redirectUri = params.get("redirect_uri");
  const secret = params.get("client_secret");
  const clientId = params.get("client_id");

  if (
    !isBase64Url32(code) ||
    !redirectUri ||
    clientId !== options.apiKey ||
    !secret ||
    !safeEqual(secret, options.clientSecret)
  ) {
    return tokenError(
      "invalid_grant",
      "Invalid code or client authentication.",
    );
  }

  const redeemed = await authorization.redeemCode(
    code,
    redirectUri,
    params.get("code_verifier"),
  );

  if ("error" in redeemed) {
    if (redeemed.error === "store_unavailable") {
      return tokenError("server_error", STORE_FAILURE, 500);
    }

    if (redeemed.error === "malformed_verifier") {
      return tokenError("invalid_grant");
    }

    return tokenError(
      "invalid_grant",
      "Invalid, expired, or reused authorization code.",
    );
  }

  const session = await getSession(redeemed.lastfmToken, options.apiSecret, {
    apiKey: options.apiKey,
    fetch: options.fetch,
  });

  if ("error" in session) {
    if (session.error === "unavailable") {
      return tokenError("server_error", "Could not reach Last.fm.", 502);
    }

    const message =
      session.error === "rejected"
        ? "Last.fm session exchange failed."
        : "Last.fm returned an invalid session.";

    return tokenError("invalid_grant", message);
  }

  return json({
    access_token: session.data.key,
    token_type: "Bearer",
    lastfm_username: session.data.name,
  });
}
