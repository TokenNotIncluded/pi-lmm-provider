import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LmmHttp } from '../src/http.ts';
import { setTimeout as sleep } from 'node:timers/promises';

const jsonTypes = [
  'application/json',
  'Application/JSON; charset=utf-8',
  'APPLICATION/JSON ; charset=UTF-8',
];

for (const contentType of jsonTypes) {
  test(`HTTP accepts case-insensitive JSON media type: ${contentType}`, async () => {
    const http = new LmmHttp({ fetch: async () => new Response('{"ok":true}', {
      headers: { 'content-type': contentType },
    }) });
    assert.deepEqual(await http.request('/fixture'), { ok: true });
  });

  test(`HTTP preserves IP-policy precedence for JSON media type: ${contentType}`, async () => {
    const http = new LmmHttp({ fetch: async () => new Response(JSON.stringify({
      error: { code: 'IP_ACCESS_ROUTE_REJECTED', message: 'private-upstream-details' },
    }), { status: 403, headers: { 'content-type': contentType } }) });
    await assert.rejects(http.request('/fixture'), (error: unknown) => {
      assert.ok(error instanceof Error && 'code' in error);
      assert.equal(error.code, 'ip_policy');
      assert.doesNotMatch(error.message, /private-upstream-details/);
      return true;
    });
  });
}

for (const contentType of ['text/plain', 'application/jsonp', 'application/problem+json']) {
  test(`HTTP rejects and cancels an unsupported successful response: ${contentType}`, async () => {
    let cancelled = false;
    const http = new LmmHttp({ fetch: async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode('{"ok":true}')); },
      cancel() { cancelled = true; },
    }), { headers: { 'content-type': contentType } }) });
    await assert.rejects(http.request('/fixture'), (error: unknown) =>
      error instanceof Error && 'code' in error && error.code === 'invalid_response');
    assert.equal(cancelled, true, 'rejecting the media type must release the upstream body');
  });
}

test('HTTP cancels a stalled successful JSON body when the caller aborts', async () => {
  let startReading = () => {};
  const reading = new Promise<void>((resolve) => { startReading = resolve; });
  const abort = new AbortController();
  let bodyController: ReadableStreamDefaultController<Uint8Array> | undefined;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) { bodyController = controller; },
    pull() { startReading(); },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 });
  const http = new LmmHttp({ fetch: async () => new Response(body, {
    headers: { 'content-type': 'application/json' },
  }) });
  const settled = http.request('/fixture', { signal: abort.signal }).then(
    () => 'fulfilled',
    (error: unknown) => error,
  );
  await reading;
  abort.abort();
  try {
    const result = await Promise.race([settled, sleep(500).then(() => 'still waiting')]);
    assert.ok(result instanceof Error && 'code' in result, 'cancellation must settle the in-progress body read');
    assert.equal(result.code, 'aborted');
    assert.equal(cancelled, true, 'cancellation must release the upstream body');
  } finally {
    if (!cancelled) bodyController?.close();
    await settled;
  }
});

test('HTTP bounds successful JSON body reads by the request timeout', async () => {
  let bodyController: ReadableStreamDefaultController<Uint8Array> | undefined;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) { bodyController = controller; },
    cancel() { cancelled = true; },
  });
  const http = new LmmHttp({ timeoutMs: 20, fetch: async () => new Response(body, {
    headers: { 'content-type': 'application/json' },
  }) });
  const settled = http.request('/fixture').then(() => 'fulfilled', (error: unknown) => error);
  try {
    const result = await Promise.race([settled, sleep(500).then(() => 'still waiting')]);
    assert.ok(result instanceof Error && 'code' in result, 'the request timeout must settle stalled successful bodies');
    assert.equal(result.code, 'aborted');
    assert.equal(cancelled, true);
  } finally {
    if (!cancelled) bodyController?.close();
    await settled;
  }
});

test('HTTP rejects a response when cancellation races the final successful read', async () => {
  const abort = new AbortController();
  let sent = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!sent) {
        sent = true;
        controller.enqueue(new TextEncoder().encode('{"ok":true}'));
      } else {
        controller.close();
        abort.abort();
      }
    },
  }, { highWaterMark: 0 });
  const http = new LmmHttp({ fetch: async () => new Response(body, {
    headers: { 'content-type': 'application/json' },
  }) });
  await assert.rejects(http.request('/fixture', { signal: abort.signal }), (error: unknown) =>
    error instanceof Error && 'code' in error && error.code === 'aborted');
});


test('large catalogs have a bounded 32 MiB budget without widening balance or OAuth responses', async () => {
  const data = { padding: 'x'.repeat(2_100_000), models: [] };
  const http = new LmmHttp({ fetch: async () => Response.json(data) });
  assert.equal((await http.bearer('/api/oauth2/catalog', 'fixture')).padding, data.padding);
  await assert.rejects(http.bearer('/api/oauth2/balance', 'fixture'), /size limit/);
});

test('custom issuers accept HTTPS origins and reject insecure URLs, paths and embedded credentials', () => {
  assert.equal(new LmmHttp({ issuer: 'https://fixture.invalid:8443' }).issuer, 'https://fixture.invalid:8443');
  for (const issuer of ['http://127.0.0.1:7777', 'https://fixture.invalid/path', 'https://user:secret@fixture.invalid', 'https://fixture.invalid?query=1']) {
    assert.throws(() => new LmmHttp({ issuer }));
  }
});

for (const [status, expected] of [[401, 'unauthorized'], [403, 'unauthorized'], [429, 'rate_limited'], [500, 'upstream_unavailable']] as const) {
  test(`HTTP bounds chunked JSON errors and preserves status ${status}`, async () => {
    let bytes = 0;
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (bytes >= 96_000) return controller.close();
        controller.enqueue(new Uint8Array(8_000));
        bytes += 8_000;
      },
      cancel() { cancelled = true; },
    }, { highWaterMark: 0 });
    const http = new LmmHttp({ fetch: async () => new Response(stream, {
      status, headers: { 'content-type': 'application/json', 'content-length': '2' },
    }) });
    await assert.rejects(http.form('/fixture', {}), { code: expected });
    assert.equal(bytes, 72_000);
    assert.equal(cancelled, true);
    assert.equal(stream.locked, false);
  });
}

test('HTTP honors both the error budget and a tighter caller limit', async () => {
  const value = JSON.stringify({ code: 'IP_ACCESS_ROUTE_REJECTED' });
  for (const [length, limit, code] of [[64_000, 64_000, 'ip_policy'], [64_001, 64_000, 'unauthorized'],
    [128, 127, 'unauthorized'], [128, 128, 'ip_policy']] as const) {
    const http = new LmmHttp({ fetch: async () => new Response(value.padEnd(length), {
      status: 403, headers: { 'content-type': 'application/json' },
    }) });
    await assert.rejects(http.request('/fixture', {}, limit), { code });
  }
});

test('HTTP malformed JSON retains only the safe status classification', async () => {
  const http = new LmmHttp({ fetch: async () => new Response('private upstream details', {
    status: 500, headers: { 'content-type': 'application/json' },
  }) });
  await assert.rejects(http.request('/fixture'), { code: 'upstream_unavailable', message: /HTTP 500/ });
});

for (const mode of ['cancel', 'timeout']) {
  test(`HTTP ${mode} during a stalled error read does not report revoked authorization`, async () => {
    const abort = new AbortController();
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull() { if (mode === 'cancel') abort.abort(); },
      cancel() { cancelled = true; },
    }, { highWaterMark: 0 });
    const http = new LmmHttp({ timeoutMs: 50, fetch: async () => new Response(stream, {
      status: 401, headers: { 'content-type': 'application/json' },
    }) });
    const timer = setTimeout(() => abort.abort(), 1_000);
    try {
      await assert.rejects(http.request('/fixture', { signal: abort.signal }), { code: 'aborted' });
      assert.equal(abort.signal.aborted, mode === 'cancel');
      assert.equal(cancelled, true);
      assert.equal(stream.locked, false);
    } finally { clearTimeout(timer); }
  });
}
