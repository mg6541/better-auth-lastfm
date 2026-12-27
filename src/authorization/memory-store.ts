import type {
  OneTimeStore,
  PendingRecord,
  StoredRecord,
} from "../types/authorization.js";

/** Single-process store for local development and tests. */
export class MemoryOneTimeStore implements OneTimeStore {
  private readonly maxEntries = 10_000;
  private readonly values = new Map<string, StoredRecord>();

  async put(key: string, value: PendingRecord, expiresAt: number) {
    if (this.values.size >= this.maxEntries) {
      const now = Date.now();

      for (const [storedKey, entry] of this.values) {
        if (entry.expiresAt <= now) {
          this.values.delete(storedKey);
        }
      }
    }

    if (this.values.size >= this.maxEntries) {
      throw new Error(
        "MemoryOneTimeStore capacity reached; configure a shared store",
      );
    }

    this.values.set(key, { value, expiresAt });
  }

  async take(key: string) {
    const entry = this.values.get(key);

    this.values.delete(key);

    if (!entry || entry.expiresAt <= Date.now()) {
      return undefined;
    }

    return entry.value;
  }
}
