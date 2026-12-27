export type PendingAuthorization = {
  kind: "authorization";
  redirectUri: string;
  challenge: string;
  clientState: string;
};

export type PendingExchange = {
  kind: "exchange";
  redirectUri: string;
  challenge: string;
  lastfmToken: string;
};

export type PendingRecord = PendingAuthorization | PendingExchange;

export type StoredRecord = {
  value: PendingRecord;
  expiresAt: number;
};

/**
 * Implement this with an atomic, shared, expiring key-value store in production.
 * `take` must delete and return a value atomically to prevent code replay.
 */
export interface OneTimeStore {
  put(key: string, value: PendingRecord, expiresAt: number): Promise<void>;
  take(key: string): Promise<PendingRecord | undefined>;
}
