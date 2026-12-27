import { isBase64Url32 } from "../authorization/validation.js";
import type { Authorization } from "../types/bridge.js";
import { redirectTo, STORE_FAILURE, textResponse } from "./http.js";

export async function callback(url: URL, authorization: Authorization) {
  const bridgeState = url.searchParams.get("state");
  const lastfmToken = url.searchParams.get("token");

  if (!isBase64Url32(bridgeState)) {
    return textResponse("Missing or invalid state.");
  }

  if (!lastfmToken || lastfmToken.length > 1024) {
    return textResponse("Missing or invalid Last.fm token.");
  }

  const issued = await authorization.issueCode(bridgeState, lastfmToken);

  if ("error" in issued) {
    if (issued.error === "store_unavailable") {
      return textResponse(STORE_FAILURE, 500);
    }

    return textResponse("Invalid or expired authorization state.");
  }

  const redirect = new URL(issued.redirectUri);
  redirect.searchParams.set("code", issued.code);
  redirect.searchParams.set("state", issued.clientState);

  return redirectTo(redirect.toString());
}
