function publicUrl(value: string) {
  const url = new URL(value);

  const localHttp =
    url.protocol === "http:" &&
    ["localhost", "127.0.0.1"].includes(url.hostname);

  if (
    (!localHttp && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    // URL.search and URL.hash hide empty query and fragment delimiters.
    url.href.includes("?") ||
    url.href.includes("#")
  ) {
    throw new Error(
      "Expected an HTTPS URL without credentials, query or fragment (HTTP allowed on loopback)",
    );
  }

  return url;
}

/** Validates callback URLs while preserving their exact spelling for comparison. */
export function redirectAllowlist(
  uris: readonly string[],
): ReadonlySet<string> {
  const allowed = new Set(uris);

  if (!allowed.size) {
    throw new Error("At least one callback URI is required");
  }

  for (const uri of allowed) {
    publicUrl(uri);
  }

  return allowed;
}

/**
 * Builds and matches the bridge routes for a single mount.
 *
 * @param baseUrl The public bridge URL, optionally including a path.
 */
export function bridgeRoutes(baseUrl: string) {
  const { origin, pathname } = publicUrl(baseUrl);
  const mount = pathname.replace(/\/+$/, "");
  const authorize = mount + "/authorize";
  const callback = mount + "/callback";
  const token = mount + "/token";

  return {
    authorizationUrl: origin + authorize,
    callbackUrl: origin + callback,
    tokenUrl: origin + token,

    match(url: URL, method: string) {
      if (url.origin !== origin) {
        return;
      }

      if (method === "GET" && url.pathname === authorize) {
        return "authorize";
      }

      if (method === "GET" && url.pathname === callback) {
        return "callback";
      }

      if (method === "POST" && url.pathname === token) {
        return "token";
      }
    },
  };
}
