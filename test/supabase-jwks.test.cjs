const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { generateKeyPairSync } = require('node:crypto');
const jwt = require('jsonwebtoken');

test('internal JWKS verifies tokens against the public issuer', async (t) => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'lab-key', use: 'sig', alg: 'ES256' };
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  process.env.SUPABASE_JWT_ISSUER = 'https://example.test/auth/v1';
  process.env.SUPABASE_JWKS_URI = `http://127.0.0.1:${server.address().port}/keys`;
  const { SupabaseAuthGuard } = require('../dist/src/auth/supabase-auth.guard');
  const guard = new SupabaseAuthGuard({ log() {}, error() {} });
  const context = (token) => ({
    switchToHttp: () => ({ getRequest: () => ({ headers: { authorization: `Bearer ${token}` }, url: '/' }) }),
  });
  const sign = (issuer, keyid = 'lab-key') => jwt.sign({ sub: 'user' }, privateKey, {
    algorithm: 'ES256', keyid, issuer, audience: 'authenticated',
  });
  assert.equal(await guard.canActivate(context(sign(process.env.SUPABASE_JWT_ISSUER))), true);
  await assert.rejects(guard.canActivate(context(sign('https://wrong.test/auth/v1'))));
  await assert.rejects(guard.canActivate(context(sign(process.env.SUPABASE_JWT_ISSUER, 'unknown'))));
});
