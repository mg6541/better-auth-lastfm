import { timingSafeEqual } from "node:crypto";

// Bridge state, authorization codes and S256 challenges encode 32 bytes.
export function isBase64Url32(value: string | null): value is string {
  return value !== null && /^[A-Za-z0-9_-]{43}$/.test(value);
}

export function safeEqual(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);

  return a.length === b.length && timingSafeEqual(a, b);
}
