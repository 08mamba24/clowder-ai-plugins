import assert from 'node:assert/strict';
import test from 'node:test';
import { DeviceRegistry } from '../src/pairing/devices.ts';
import { boot, state } from './integration-world.ts';
import { call } from './https-client.ts';

test('phone dictation: reads and starts only the Mac recognizer, and a transcript only returns to the phone', async () => {
  const fake = state();
  let status = 'not_configured';
  let recognizerDown = false;
  fake.todoRoute = ({ path, body }) => {
    if (path === '/api/services') {
      return {
        status: 200,
        body: {
          services: [
            { id: 'whisper-stt', enabled: status !== 'not_configured', status, installed: true, endpoint: 'private' },
            { id: 'other', status: 'healthy', installed: true },
          ],
        },
      };
    }
    if (path === '/api/services/whisper-stt/start') {
      assert.deepEqual(body, {});
      status = 'healthy';
      return { status: 200, body: { ok: true, output: 'private log line' } };
    }
    if (path === '/api/voice-input/transcribe') {
      if (recognizerDown) return { status: 503, body: { error: 'Speech recognition unavailable' } };
      assert.equal(body.audio, 'UklGRg==');
      return { status: 200, body: { text: 'A draft', extra: 'private' } };
    }
    return undefined;
  };
  const g = await boot(fake);
  try {
    const { code } = await new DeviceRegistry(g.storage).createPairCode();
    const paired = await call(g.port, 'POST', '/v1/pair', { body: { code, deviceName: 'Sample', platform: 'ios' } });
    const key = paired.body.deviceKey as string;
    const input = (path = '', method = 'GET', body?: unknown) =>
      call(g.port, method, '/v1/speech/input' + path, { key, ...(body === undefined ? {} : { body }) });

    assert.equal((await call(g.port, 'GET', '/v1/speech/input')).status, 401);
    assert.deepEqual((await input()).body, { installed: true, ready: false, starting: false });

    status = 'starting';
    assert.deepEqual((await input()).body, { installed: true, ready: false, starting: true });
    status = 'not_configured';

    assert.equal((await input('/stop', 'POST', {})).status, 404);
    assert.equal((await input('/start', 'GET')).status, 405);
    assert.deepEqual((await input('/start', 'POST', {})).body, { ok: true });
    assert.deepEqual((await input()).body, { installed: true, ready: true, starting: false });

    assert.equal((await input('/transcribe', 'POST', {})).status, 400);
    assert.deepEqual((await input('/transcribe', 'POST', { audio: 'UklGRg==' })).body, { text: 'A draft' });

    recognizerDown = true;
    const down = await input('/transcribe', 'POST', { audio: 'UklGRg==' });
    assert.equal(down.status, 503);
    assert.equal(down.body.code, 'speech_unavailable');

    // Dictation writes only to the recognizer switch and the transcription route, as the owner session.
    const writes = g.upstream.todoCalls.filter((entry) => entry.method !== 'GET');
    assert.deepEqual([...new Set(writes.map((entry) => entry.path))].sort(), [
      '/api/services/whisper-stt/start',
      '/api/voice-input/transcribe',
    ]);
    assert.ok(writes.every((entry) => entry.csrf && entry.origin));
  } finally {
    await g.close();
  }
});
