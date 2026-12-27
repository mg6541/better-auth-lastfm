import type { OneTimeStore } from "./authorization.js";

export type LastfmAdapterOptions = {
  /** Public bridge URL, including any mount path. */
  baseUrl: string;

  /** Last.fm API key. */
  apiKey: string;

  /** Last.fm API shared secret. Keep this server-side. */
  apiSecret: string;

  /** Exact Better Auth callback URLs. */
  allowedRedirectUris: readonly string[];

  /** Shared with Better Auth for client_secret_post. */
  clientSecret: string;

  store: OneTimeStore;

  /** Lifetime of each stage in milliseconds. Defaults to ten minutes. */
  ttlMs?: number;

  /** Used for the signed Last.fm session exchange. */
  fetch?: typeof fetch;
};

export type LastfmProviderOptions = {
  adapterUrl: string;
  apiKey: string;

  /** Must match the adapter’s clientSecret. */
  adapterClientSecret: string;
  providerId?: string;

  /** Used for public Last.fm profile requests. */
  fetch?: typeof fetch;
};
