import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type {
  OneTimeStore,
  PendingAuthorization,
  PendingExchange,
} from "./index.js";

type Pending = PendingAuthorization | PendingExchange;

const MAX_TTL_MS = 10 * 60 * 1000;
const storeError = { error: "store_unavailable" } as const;

function storageKey(kind: Pending["kind"], id: string) {
  return kind + ":" + id;
}

export function safeEqual(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createAuthorization(store: OneTimeStore, ttlMs = MAX_TTL_MS) {
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > MAX_TTL_MS)
    throw new Error("ttlMs must be between 1 and 600000");

  // Only the store sees the stage prefix. Each new record gets a full lifetime.
  async function save(record: Pending) {
    const id = randomBytes(32).toString("base64url");
    await store.put(storageKey(record.kind, id), record, Date.now() + ttlMs);
    return id;
  }

  async function beginAuthorization(input: Omit<PendingAuthorization, "kind">) {
    try {
      const bridgeState = await save({ kind: "authorization", ...input });
      return { bridgeState };
    } catch {
      return storeError;
    }
  }

  async function issueCode(bridgeState: string, lastfmToken: string) {
    try {
      const key = storageKey("authorization", bridgeState);
      const pending = await store.take(key);
      if (pending?.kind !== "authorization")
        return { error: "invalid_state" } as const;

      const { redirectUri, challenge, clientState } = pending;
      // If saving fails, the consumed state stays spent.
      const code = await save({
        kind: "exchange",
        redirectUri,
        challenge,
        lastfmToken,
      });
      return { code, redirectUri, clientState };
    } catch {
      return storeError;
    }
  }

  async function redeemCode(
    code: string,
    redirectUri: string,
    verifier: string | null,
  ) {
    // Malformed requests can be corrected. A binding mismatch spends the code.
    if (!verifier || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier))
      return { error: "malformed_verifier" } as const;

    let pending;
    try {
      pending = await store.take(storageKey("exchange", code));
    } catch {
      return storeError;
    }
    if (
      pending?.kind !== "exchange" ||
      pending.redirectUri !== redirectUri ||
      !safeEqual(
        pending.challenge,
        createHash("sha256").update(verifier).digest("base64url"),
      )
    )
      return { error: "invalid_grant" } as const;
    return { lastfmToken: pending.lastfmToken };
  }

  return { beginAuthorization, issueCode, redeemCode };
}
