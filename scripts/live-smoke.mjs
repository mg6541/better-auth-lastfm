import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { createLastfmAdapter, MemoryOneTimeStore } from "../dist/index.js";

const apiKey = process.env.LASTFM_API_KEY;
const apiSecret = process.env.LASTFM_API_SECRET ?? process.env.LASTFM_SECRET;

const clientSecret =
  process.env.LASTFM_BRIDGE_CLIENT_SECRET ??
  randomBytes(32).toString("base64url");

if (!apiKey || !apiSecret || !clientSecret) {
  throw new Error(
    "Set LASTFM_API_KEY and LASTFM_API_SECRET (or LASTFM_SECRET) first.",
  );
}

const port = Number(process.env.LASTFM_SMOKE_PORT ?? 43127);
const origin = `http://127.0.0.1:${port}`;
const callbackUrl = `${origin}/done`;
const expectedState = randomBytes(32).toString("base64url");
const verifier = randomBytes(32).toString("base64url");

const adapter = createLastfmAdapter({
  baseUrl: origin,
  apiKey,
  apiSecret,
  clientSecret,
  allowedRedirectUris: [callbackUrl],
  store: new MemoryOneTimeStore(),
});

let complete;
let rejectCompletion;

const callbackDone = new Promise((resolve, reject) => {
  complete = resolve;
  rejectCompletion = reject;
});

const server = createServer(async (incoming, outgoing) => {
  try {
    const url = new URL(incoming.url ?? "/", origin);

    if (url.pathname === "/done") {
      const state = url.searchParams.get("state");
      const code = url.searchParams.get("code");

      if (state !== expectedState || !code) {
        outgoing
          .writeHead(400)
          .end("OAuth callback was missing code or state.");

        return;
      }

      outgoing
        .writeHead(200, { "content-type": "text/plain" })
        .end("Last.fm callback received. Return to the terminal.");
      complete(code);

      return;
    }

    const headers = new Headers();

    for (const [key, value] of Object.entries(incoming.headers)) {
      if (Array.isArray(value)) {
        headers.set(key, value.join(", "));
      } else if (value) {
        headers.set(key, value);
      }
    }

    const chunks = [];

    for await (const chunk of incoming) {
      chunks.push(chunk);
    }

    const body = chunks.length ? Buffer.concat(chunks) : undefined;

    const request = new Request(url, {
      method: incoming.method,
      headers,
      body:
        incoming.method === "GET" || incoming.method === "HEAD"
          ? undefined
          : body,
      duplex: "half",
    });

    const response = await adapter.handle(request);

    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    outgoing.writeHead(500).end("Smoke test bridge error.");
    rejectCompletion(error);
  }
});

await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));

const params = new URLSearchParams({
  client_id: apiKey,
  redirect_uri: callbackUrl,
  state: expectedState,
  response_type: "code",
  code_challenge_method: "S256",
  code_challenge: createHash("sha256").update(verifier).digest("base64url"),
});

const start = await adapter.handle(
  new Request(origin + "/authorize?" + params),
);

if (start.status !== 302) {
  throw new Error("Could not start Last.fm authorization.");
}

console.log("Open this URL, sign in to Last.fm, and approve the app:");
console.log(start.headers.get("location"));
console.log("Waiting up to 3 minutes for the browser callback...");

let timeoutId;

const timeout = new Promise((_, reject) => {
  timeoutId = setTimeout(
    () => reject(new Error("Timed out waiting for Last.fm callback.")),
    180_000,
  );
});

try {
  const code = await Promise.race([callbackDone, timeout]);

  const tokenResponse = await adapter.handle(
    new Request(`${origin}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code_verifier: verifier,
        code,
        redirect_uri: callbackUrl,
        client_id: apiKey,
        client_secret: clientSecret,
      }),
    }),
  );

  const token = await tokenResponse.json();

  if (!tokenResponse.ok) {
    throw new Error(
      `Token exchange failed (${tokenResponse.status}): ${token.error_description ?? token.error}`,
    );
  }

  if (typeof token.lastfm_username !== "string" || !token.lastfm_username) {
    throw new Error("Last.fm session response did not include a username.");
  }

  console.log(
    `Live Last.fm session exchange passed for ${token.lastfm_username}.`,
  );
} finally {
  clearTimeout(timeoutId);
  server.close();
}
