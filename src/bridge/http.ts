export const STORE_FAILURE = "Authorization storage failed. Restart sign-in.";

export function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

export function tokenError(error: string, description?: string, status = 400) {
  return json({ error, error_description: description }, status);
}

export function textResponse(message: string, status = 400) {
  return new Response(message, {
    status,
    headers: { "cache-control": "no-store" },
  });
}

/** Enforces the byte limit even when the request has no Content-Length. */
export async function readBodyLimited(request: Request, maxBytes: number) {
  const contentLength = Number(request.headers.get("content-length"));

  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return null;
  }

  if (!request.body) {
    return "";
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let byteLength = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();

      if (done) {
        break;
      }

      byteLength += value.byteLength;

      if (byteLength > maxBytes) {
        await reader.cancel();

        return null;
      }

      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(byteLength);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return new TextDecoder().decode(bytes);
}

export function redirectTo(location: string) {
  return new Response(null, {
    status: 302,
    headers: {
      location,
      "referrer-policy": "no-referrer",
      "cache-control": "no-store",
    },
  });
}
