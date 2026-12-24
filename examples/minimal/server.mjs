import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { toNodeHandler } from "better-auth/node";
import { genericOAuth } from "better-auth/plugins";
import {
  createLastfmAdapter,
  lastfmProvider,
  MemoryOneTimeStore,
} from "better-auth-lastfm";

export async function createDemo(apiKey, apiSecret) {
  const origin = "http://127.0.0.1:43127";
  const clientSecret = randomBytes(32).toString("base64url");
  const bridge = createLastfmAdapter({
    baseUrl: origin,
    apiKey,
    apiSecret,
    clientSecret,
    allowedRedirectUris: [origin + "/api/auth/callback/lastfm"],
    store: new MemoryOneTimeStore(),
  });
  const db = new DatabaseSync(":memory:");
  const auth = betterAuth({
    baseURL: origin,
    secret: randomBytes(32).toString("base64url"),
    database: db,
    account: { encryptOAuthTokens: true, accountLinking: { enabled: false } },
    plugins: [
      genericOAuth({
        config: [
          lastfmProvider({
            adapterUrl: origin,
            apiKey,
            adapterClientSecret: clientSecret,
          }),
        ],
      }),
    ],
  });
  await (await getMigrations(auth.options)).runMigrations();
  const handle = async (request) => {
    const url = new URL(request.url);
    if (url.origin !== origin) return new Response(null, { status: 400 });
    if (url.pathname.startsWith("/api/auth/")) return auth.handler(request);
    if (url.pathname !== "/") return bridge.handle(request);
    return new Response(page, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    });
  };
  return { origin, handle, close: () => db.close() };
}

const page = `<!doctype html>
<html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Last.fm sign-in · Better Auth</title>
<style>
body{font:17px/1.5 system-ui;color:#27201f;background:#faf8f5;max-width:32rem;margin:18vh auto;padding:1.5rem}
h1{letter-spacing:-.04em;margin:0}
button{font:inherit;background:#ae1631;color:white;border:0;border-radius:.5rem;padding:.7rem 1rem;cursor:pointer}
button:disabled{opacity:.55}
</style>
<main><h1>Last.fm sign-in</h1>
<p role="status">Checking your session…</p>
<button disabled>Sign in with Last.fm</button></main>
<script type="module">
const status = document.querySelector("p"), button = document.querySelector("button");
try {
  const result = await fetch("/api/auth/get-session");
  if (!result.ok) throw new Error();
  const session = await result.json();
  const signedIn = Boolean(session?.user);
  status.textContent = signedIn ? "Signed in as " + session.user.name + "."
    : location.search.includes("error=") ? "Sign-in failed. Check your Last.fm profile and try again."
    : "Connect your Last.fm account to start a Better Auth session.";
  if (signedIn) button.textContent = "Sign out";
  button.disabled = false;
  button.onclick = async () => {
    button.disabled = true;
    try {
      const response = await fetch("/api/auth/" + (signedIn ? "sign-out" : "sign-in/social"), {
        method:"POST", headers:{"Content-Type":"application/json"},
        body: JSON.stringify(signedIn ? {} : {provider:"lastfm",callbackURL:location.origin+"/",errorCallbackURL:location.origin+"/"})
      });
      if (!response.ok) throw new Error();
      location.assign(signedIn ? "/" : (await response.json()).url);
    } catch {
      status.textContent = "Request failed. Try again.";
      button.disabled = false;
    }
  };
} catch { status.textContent = "Could not check the session. Reload to retry."; }
</script></html>`;

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const demo = await createDemo(
    process.env.LASTFM_API_KEY,
    process.env.LASTFM_API_SECRET ?? process.env.LASTFM_SECRET,
  );
  const server = createServer(toNodeHandler(demo.handle));
  server.once("close", demo.close);
  server.listen(43127, "127.0.0.1", () => console.log("Open " + demo.origin));
}
