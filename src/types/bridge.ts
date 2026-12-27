import type { createAuthorization } from "../authorization/lifecycle.js";
import type { LastfmAdapterOptions } from "./config.js";

export type Authorization = ReturnType<typeof createAuthorization>;

export type AuthorizeOptions = {
  apiKey: string;
  callbackUrl: string;
  allowedRedirectUris: ReadonlySet<string>;
};

export type TokenOptions = Pick<
  LastfmAdapterOptions,
  "apiKey" | "apiSecret" | "clientSecret" | "fetch"
>;
