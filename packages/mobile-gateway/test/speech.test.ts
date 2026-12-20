import assert from 'node:assert/strict';
import test from 'node:test';
import { request } from 'node:https';
import { DeviceRegistry } from '../src/pairing/devices.ts';
import { boot, state } from './integration-world.ts';
import { call } from './https-client.ts';

test('paired speech: only listen progress can be saved', async () => {
  const fake = state();
  fake.todoRoute = ({ path, body }) => {
    if (path === '/api/tts/listen/document') return { status: 200, body: { position: body.position, replacesDigest: body.replacesDigest } };
    return undefined;
  };
  const g = await boot(fake);
  try {
    const { code } = await new DeviceRegistry(g.storage).createPairCode();
    const paired = await call(g.port, 'POST', '/v1/pair', { body: { code, deviceName: 'Sample', platform: 'ios' } });
    const key = paired.body.deviceKey as string;
    const post = (path: string, body = {}) => call(g.port, 'POST', '/v1/speech/' + path, { key, body });
    assert.equal((await call(g.port, 'PUT', '/v1/speech/document', { body: {} })).status, 401);
    const position = { anchor: 'a', offsetSeconds: 1.2 };
    const saved = await call(g.port, 'PUT', '/v1/speech/document', { key, body: { progressOnly: true, position } });
    assert.deepEqual(saved.body, { position });
    const change = await call(g.port, 'PUT', '/v1/speech/document', {
      key, body: { progressOnly: true, position, anchorOrder: ['a'], replacesDigest: 'old-version' },
    });
    assert.deepEqual(change.body, { position, replacesDigest: 'old-version' });
    assert.equal((await call(g.port, 'PUT', '/v1/speech/document', { key, body: { retention: '7d' } })).status, 400);
    assert.ok(g.upstream.todoCalls.filter(c => c.method !== 'GET').every(c => c.csrf && c.origin));
    assert.equal((await post('stream', { text: '' })).status, 400);
  } finally { await g.close(); }
});

test('read-aloud crosses HTTPS immediately and uses only the selected cat and the owner session', { timeout: 12_000 }, async () => {
  const fake = state();
  let finish: (() => void) | undefined;
  let observed: unknown;
  let authenticated = false;
  fake.speechStream = (body, req, res) => {
    observed = body;
    authenticated = Boolean(req.headers['x-csrf-token'] && req.headers.origin && req.headers['x-mobile-device-id']);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: {"type":"chunk","chunkIndex":0,"audioBase64":"YWJj"}\n\n');
    // Disallow any implementation that buffers the response until the full audio is ready.
    finish = () => res.end('data: {"type":"asset","pcmChunkCount":1}\n\n');
  };
  const g = await boot(fake);
  try {
    const { code } = await new DeviceRegistry(g.storage).createPairCode();
    const paired = await call(g.port, 'POST', '/v1/pair', { body: { code, deviceName: 'Sample', platform: 'ios' } });
    const payload = JSON.stringify({ catId: 'sample', text: 'first', voice: 'ignored' });
    const data = await new Promise<string>((resolve, reject) => {
      const req = request({
        host: '127.0.0.1', port: g.port, rejectUnauthorized: false, agent: false, method: 'POST',
        path: '/v1/speech/stream', headers: {
          authorization: 'Bearer ' + paired.body.deviceKey,
          'content-type': 'application/json', 'content-length': Buffer.byteLength(payload),
        },
      }, res => {
        let value = '';
        res.on('data', chunk => {
          value += chunk.toString();
          if (value.includes('"chunk"')) { finish?.(); finish = undefined; }
        });
        res.on('end', () => resolve(value));
        res.on('error', reject);
      });
      req.setTimeout(4000, () => req.destroy(new Error('No early packet')));
      req.on('error', reject);
      req.end(payload);
    });
    assert.match(data, /"chunk".*"asset"/s);
    assert.equal(authenticated, true);
    assert.deepEqual(observed, { catId: 'sample', text: 'first', purpose: 'read-aloud', streamPcm: true });
  } finally {
    finish?.();
    await g.close();
  }
});
