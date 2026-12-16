import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LmmHttp } from '../src/http.ts';
import { LmmOAuth } from '../src/oauth.ts';
import { LmmIntegration } from '../src/provider.ts';
import { LmmError } from '../src/protocol.ts';

const issuer = 'https://fixture.invalid';
const login = { type: 'oauth' as const, access: 'lmm_at_fixture', refresh: 'fixture',
  expires: Date.now() + 60_000, lmm_session: 'test', lmm_issuer: issuer,
  lmm_resource: issuer + '/api/oauth2', scope: 'catalog:read balance:read models:invoke' };

// Discovery has separate coverage. Exercise the actual loopback listener only.
class FixtureLogin extends LmmOAuth {
  override async discover() {}
}

test('cancel, browser expiry and verified refusal give distinct recovery steps', { timeout: 5000 }, async () => {
  for (const mode of ['cancel', 'wait', 'deny'] as const) {
    const controller = new AbortController();
    const oauth = new FixtureLogin(new LmmHttp({ issuer }), mode === 'wait' ? 150 : 2000);
    let notified = false;
    let callback: Promise<number> | undefined;
    const result = oauth.login({
      signal: controller.signal,
      async prompt() { throw new Error('unexpected prompt'); },
      notify(event) {
        if (event.type !== 'auth_url') return;
        notified = true;
        if (mode === 'cancel') controller.abort();
        if (mode === 'deny') {
          const url = new URL(event.url);
          const target = new URL(url.searchParams.get('redirect_uri')!);
          target.search = new URLSearchParams({ state: url.searchParams.get('state')!, iss: issuer,
            error: 'access_denied', error_description: 'private detail' }).toString();
          callback = fetch(target).then(response => response.status);
        }
      },
    });
    await assert.rejects(result, (err: unknown) => {
      assert.ok(err instanceof LmmError);
      assert.equal(err.code, mode === 'cancel' ? 'aborted' : mode === 'wait' ? 'login_timeout' : 'oauth_denied');
      assert.match(err.message, mode === 'cancel' ? /cancelled/ : mode === 'wait' ? /timed out/ : /denied/);
      assert.match(err.message, /\/login/);
      assert.doesNotMatch(err.message, /private detail/);
      return true;
    });
    assert.equal(notified, true);
    if (callback) assert.equal(await callback, 200);
  }
});

test('grant and scope errors provide recovery without echoing the response', async () => {
  for (const error of ['invalid_grant', 'invalid_scope', 'insufficient_scope']) {
    const http = new LmmHttp({ issuer, fetch: async () => Response.json(
      { error, error_description: 'private detail' }, { status: 400 }) });
    await assert.rejects(http.form('/api/oauth2/token', {}), (err: unknown) => {
      assert.ok(err instanceof LmmError);
      assert.equal(err.code, 'reauthorize');
      assert.match(err.message, /\/logout.*\/login/);
      assert.doesNotMatch(err.message, /private detail/);
      return true;
    });
  }
});

test('expired credentials are refused locally before authorization discovery', async () => {
  let calls = 0;
  const integration = new LmmIntegration({ issuer, fetch: async () => { calls++; throw new Error('offline'); } });
  try {
    await assert.rejects(integration.provider.auth.oauth!.toAuth({ ...login, expires: 1 }),
      { code: 'expired', message: /\/logout.*\/login/ });
    assert.equal(calls, 0);
  } finally { integration.dispose(); }
});

test('a rejected catalog cannot supply request headers for that login', async () => {
  const integration = new LmmIntegration({ issuer, fetch: async () => Response.json({}, { status: 401 }) });
  try {
    await assert.rejects(integration.provider.auth.oauth!.toAuth(login), { code: 'unauthorized' });
    assert.deepEqual(integration.provider.getModels(), []);
  } finally { integration.dispose(); }
});

test('new sign-in with missing permissions asks for authorization without changing historical grants', async () => {
  for (const scope of [undefined, 'catalog:read models:invoke']) {
    const http = new LmmHttp({ issuer, fetch: async () => Response.json({ scope, token_type: 'Bearer',
      access_token: 'lmm_at_fixture', refresh_token: 'fixture-refresh', expires_in: 300 }) });
    const oauth = new FixtureLogin(http, 3_000);
    let receipt: Promise<number> | undefined;
    await assert.rejects(oauth.login({
      signal: new AbortController().signal,
      async prompt() { throw new Error('unexpected prompt'); },
      notify(event) {
        if (event.type !== 'auth_url') return;
        const url = new URL(event.url);
        const target = new URL(url.searchParams.get('redirect_uri')!);
        target.search = new URLSearchParams({ state: url.searchParams.get('state')!, iss: issuer,
          code: 'fixture' }).toString();
        receipt = fetch(target).then(response => response.status);
      },
    }), { code: 'reauthorize', message: /\/login/ });
    assert.equal(await receipt, 200);
  }
});

test('a structured IP policy code takes precedence over a generic OAuth error', async () => {
  const http = new LmmHttp({ issuer, fetch: async () => Response.json(
    { error: 'invalid_grant', code: 'IP_ACCESS_ROUTE_REJECTED' }, { status: 403 }) });
  await assert.rejects(http.form('/api/oauth2/token', {}), { code: 'ip_policy' });
});
