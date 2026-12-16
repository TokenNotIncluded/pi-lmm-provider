import { LmmError, boundedSignal, object, requireValue } from "./protocol.ts";

/** Retry-After accepts delay seconds or an HTTP date; ignore malformed hints. */
export function retryAfterMs(value: string | null, now = Date.now()): number | undefined {
  if (!value?.trim()) return undefined;
  const raw = value.trim();
  const ms = /^\d+$/.test(raw) ? Number(raw) * 1_000 : Date.parse(raw) - now;
  return Number.isFinite(ms) && ms >= 0 ? Math.min(ms, 2_147_483_647) : undefined;
}

/** Bound actual bytes, including chunked responses with missing or inaccurate lengths. */
async function readJson(response: Response, signal: AbortSignal, maxBytes: number): Promise<Record<string, unknown>> {
  requireValue(response.body);
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      bytes += value.byteLength;
      requireValue(bytes <= maxBytes, 'LMM response exceeded its size limit.');
      chunks.push(value);
    }
    return object(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}

/** Upstream text must never become a user-facing message. */
export async function httpResponseError(response: Response, signal: AbortSignal, maxBytes = 64_000): Promise<LmmError> {
  let errorCode = '';
  if (response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json' && response.body) {
    try {
      const body = await readJson(response, signal, Math.min(maxBytes, 64_000));
      if (typeof body.error === 'object' && body.error !== null && !Array.isArray(body.error) && typeof (body.error as Record<string, unknown>).code === 'string') {
        errorCode = (body.error as Record<string, unknown>).code as string;
      } else if (typeof body.code === 'string') {
        errorCode = body.code;
      } else if (typeof body.error === 'string') {
        errorCode = body.error;
      }
    } catch {
      // Malformed or oversized diagnostics still allow safe status classification.
    }
  } else {
    void response.body?.cancel().catch(() => {});
  }
  signal.throwIfAborted();
  if (errorCode === 'IP_ACCESS_ROUTE_REJECTED') {
    return new LmmError('ip_policy', 'LMM request was blocked by the current IP access policy. Change network or ask the administrator to allow this IP.');
  }
  if ([400, 401, 403].includes(response.status) &&
      ['invalid_grant', 'invalid_scope', 'insufficient_scope'].includes(errorCode)) {
    const reason = errorCode === 'invalid_grant' ? 'The LMM grant expired or was rejected.' : 'The LMM grant lacks a required permission.';
    return new LmmError('reauthorize', reason + ' Check the browser account, then use /logout for LMM and /login again.');
  }
  if (response.status === 401 || response.status === 403) {
    return new LmmError('unauthorized', 'LMM authorization was rejected. Check the active account. Use /logout for LMM and /login again if the grant is stale.');
  }
  if (response.status === 429) {
    return new LmmError('rate_limited', 'LMM rate limit reached. Wait a moment and retry.', retryAfterMs(response.headers.get('retry-after')));
  }
  if (response.status >= 500) {
    return new LmmError('upstream_unavailable', `LMM service is temporarily unavailable (HTTP ${response.status}). Try again shortly.`);
  }
  return new LmmError('http_error', `LMM HTTP request failed (${response.status}).`);
}

export interface HttpOptions {
  issuer?: string;
  fetch?: typeof globalThis.fetch;
  /** Local mock servers only; never set by the extension or any environment flag. */
  allowLoopbackHttpForTests?: boolean;
  timeoutMs?: number;
}

export class LmmHttp {
  readonly issuer: string;
  readonly resource: string;
  readonly fetch: typeof globalThis.fetch;
  readonly timeoutMs: number;

  constructor(options: HttpOptions = {}) {
    const raw = options.issuer ?? "https://api.lmm.best";
    const url = new URL(raw);
    requireValue(
      !url.username &&
        !url.password &&
        !url.search &&
        !url.hash &&
        url.pathname === "/",
      "LMM issuer must be a trusted HTTPS origin without a path or credentials.",
    );
    requireValue(
      url.protocol === "https:" ||
        (options.allowLoopbackHttpForTests === true &&
          url.protocol === "http:" &&
          url.hostname === "127.0.0.1"),
      "LMM requires HTTPS (except explicit local test fixtures).",
    );
    this.issuer = url.origin;
    this.resource = `${this.issuer}/api/oauth2`;
    this.fetch = options.fetch ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  async request(
    path: string,
    init: RequestInit = {},
    maxBytes = 2_000_000,
  ): Promise<Record<string, unknown>> {
    const signal = boundedSignal(init.signal ?? undefined, this.timeoutMs);
    try {
      const response = await this.fetch(`${this.issuer}${path}`, {
        ...init,
        signal,
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
        headers: { accept: "application/json", ...init.headers },
      });
      if (!response.ok) {
        throw await httpResponseError(response, signal, maxBytes);
      }
      if (response.status === 204 || path === "/api/oauth2/revoke") {
        await response.body?.cancel();
        return {};
      }
      const isJson = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() === "application/json";
      if (!isJson) await response.body?.cancel().catch(() => {});
      requireValue(isJson);
      return await readJson(response, signal, maxBytes);
    } catch (error) {
      if (signal.aborted)
        throw new LmmError("aborted", "LMM request cancelled or timed out.");
      if (error instanceof LmmError) throw error;
      throw new LmmError(
        "transport_error",
        "LMM network request failed. Check your connection and retry.",
      );
    }
  }

  form(
    path: string,
    fields: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    return this.request(
      path,
      {
        method: "POST",
        signal,
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(fields),
      },
      64_000,
    );
  }

  bearer(
    path: string,
    access: string,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    return this.request(path, {
      headers: { authorization: `Bearer ${access}` },
      signal,
    }, path === '/api/oauth2/catalog' ? 32 * 1024 * 1024 : 2_000_000);
  }
}
