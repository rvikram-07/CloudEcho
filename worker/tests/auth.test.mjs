import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { authorizeIngestion, timingSafeSecretEqual } from '../src/auth.js';

describe('auth.js', () => {
  it('compares secrets securely via timingSafeSecretEqual', async () => {
    assert.equal(await timingSafeSecretEqual('my-secret-key', 'my-secret-key'), true);
    assert.equal(await timingSafeSecretEqual('my-secret-keX', 'my-secret-key'), false);
    assert.equal(await timingSafeSecretEqual('short', 'much-longer-secret'), false);
    assert.equal(await timingSafeSecretEqual('', 'secret'), false);
  });

  it('authorizes valid X-API-Key and rejects invalid key', async () => {
    const env = {
      INGEST_API_KEY: 'super-secret-value',
      ALLOW_DEMO_INGEST: 'true',
      ALLOWED_ORIGINS: 'http://localhost:8788',
    };

    const goodReq = new Request('https://cloudecho-api.example/api/events', {
      method: 'POST',
      headers: { 'X-API-Key': 'super-secret-value' },
    });
    const good = await authorizeIngestion(goodReq, env);
    assert.equal(good.authorized, true);
    assert.equal(good.mode, 'api_key');
    assert.equal(good.isDemoMode, false);

    const badReq = new Request('https://cloudecho-api.example/api/events', {
      method: 'POST',
      headers: { 'X-API-Key': 'wrong-value' },
    });
    const bad = await authorizeIngestion(badReq, env);
    assert.equal(bad.authorized, false);
    assert.equal(bad.status, 401);
  });

  it('enforces origin allowlist in browser demo mode', async () => {
    const env = {
      ALLOW_DEMO_INGEST: 'true',
      ALLOWED_ORIGINS: 'http://localhost:8788',
    };

    const allowedReq = new Request('https://cloudecho-api.example/api/events', {
      method: 'POST',
      headers: { Origin: 'http://localhost:8788' },
    });
    const ok = await authorizeIngestion(allowedReq, env);
    assert.equal(ok.authorized, true);
    assert.equal(ok.mode, 'demo');
    assert.equal(ok.isDemoMode, true);

    const evilReq = new Request('https://cloudecho-api.example/api/events', {
      method: 'POST',
      headers: { Origin: 'https://evil.example' },
    });
    const blocked = await authorizeIngestion(evilReq, env);
    assert.equal(blocked.authorized, false);
    assert.equal(blocked.status, 403);
  });

  it('rejects unauthenticated requests when demo mode is disabled', async () => {
    const env = {
      ALLOW_DEMO_INGEST: 'false',
      ALLOWED_ORIGINS: 'http://localhost:8788',
    };

    const req = new Request('https://cloudecho-api.example/api/events', {
      method: 'POST',
      headers: { Origin: 'http://localhost:8788' },
    });
    const res = await authorizeIngestion(req, env);
    assert.equal(res.authorized, false);
    assert.equal(res.status, 401);
  });
});
