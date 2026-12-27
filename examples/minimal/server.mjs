import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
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
  const page = await readFile(new URL("./index.html", import.meta.url), "utf8");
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

  const migrations = await getMigrations(auth.options);
  await migrations.runMigrations();

  const handle = async (request) => {
    const url = new URL(request.url);

    if (url.origin !== origin) {
      return new Response(null, { status: 400 });
    }

    if (url.pathname.startsWith("/api/auth/")) {
      return auth.handler(request);
    }

    if (url.pathname !== "/") {
      return bridge.handle(request);
    }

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
