import { createHash, randomBytes } from "node:crypto";
import type {
  OneTimeStore,
  PendingAuthorization,
  PendingRecord,
} from "../types/authorization.js";
import { safeEqual } from "./validation.js";

const MAX_TTL_MS = 10 * 60 * 1000;
const STORE_ERROR = { error: "store_unavailable" } as const;

function storageKey(kind: PendingRecord["kind"], id: string) {
  return kind + ":" + id;
}

/** Each stage gets a fresh lifetime and a separate storage key. */
export function createAuthorization(store: OneTimeStore, ttlMs = MAX_TTL_MS) {
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > MAX_TTL_MS) {
    throw new Error("ttlMs must be between 1 and 600000");
  }

  async function save(record: PendingRecord) {
    const id = randomBytes(32).toString("base64url");

    await store.put(storageKey(record.kind, id), record, Date.now() + ttlMs);

    return id;
  }

  async function beginAuthorization(input: Omit<PendingAuthorization, "kind">) {
    try {
      const bridgeState = await save({ kind: "authorization", ...input });

      return { bridgeState };
    } catch {
      return STORE_ERROR;
    }
  }

  async function issueCode(bridgeState: string, lastfmToken: string) {
    try {
      const key = storageKey("authorization", bridgeState);
      const pending = await store.take(key);

      if (pending?.kind !== "authorization") {
        return { error: "invalid_state" } as const;
      }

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
      return STORE_ERROR;
    }
  }

  async function redeemCode(
    code: string,
    redirectUri: string,
    verifier: string | null,
  ) {
    // Malformed requests can be corrected. A binding mismatch spends the code.
    if (!verifier || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) {
      return { error: "malformed_verifier" } as const;
    }

    let pending;

    try {
      pending = await store.take(storageKey("exchange", code));
    } catch {
      return STORE_ERROR;
    }

    if (
      pending?.kind !== "exchange" ||
      pending.redirectUri !== redirectUri ||
      !safeEqual(
        pending.challenge,
        createHash("sha256").update(verifier).digest("base64url"),
      )
    ) {
      return { error: "invalid_grant" } as const;
    }

    return { lastfmToken: pending.lastfmToken };
  }

  return { beginAuthorization, issueCode, redeemCode };
}
