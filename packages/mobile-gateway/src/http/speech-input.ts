import type { IncomingMessage, ServerResponse } from 'node:http';
import type { DeviceRecord } from '../pairing/devices.js';
import { UpstreamError } from '../upstream/http.js';
import { HttpError, readJson, sendJson, str, upstreamFailure } from './io.js';
import type { RouteServices } from './routes.js';

/**
 * Phone dictation through the Mac's speech recognizer.
 *
 * Three narrow operations: read whether the recognizer is on, turn it on with the same switch as the
 * desktop Settings page, and transcribe one short window. The phone never names a service, a port or
 * a URL; nothing here can stop a service or reach any other one. A transcript only ever returns to the
 * phone's draft — this route sends no message.
 */
const SERVICE_ID = 'whisper-stt';
/** Base64 of one ≤ 6.5 s, 16 kHz mono WAV window, with room for the header. */
const MAX_AUDIO_CHARS = 280_000;

interface ServiceRow {
  id?: string;
  status?: string;
  installed?: boolean;
}

export async function serveSpeechInput(
  s: RouteServices,
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  device: DeviceRecord,
  check: () => void,
): Promise<void> {
  if (device.platform !== 'ios') throw new HttpError(403, 'phone_required', 'Phone only');
  const method = req.method ?? 'GET';
  const writeHeaders = { origin: new URL(s.webBase).origin };
  try {
    if (path === '/v1/speech/input') {
      if (method !== 'GET') throw new HttpError(405, 'method_not_allowed', 'Method not allowed');
      const data = await s.upstream.json<{ services?: ServiceRow[] }>('GET', '/api/services');
      const row = Array.isArray(data.services) ? data.services.find((service) => service?.id === SERVICE_ID) : undefined;
      return sendJson(res, 200, {
        installed: row?.installed === true,
        ready: row?.status === 'healthy',
        starting: row?.status === 'starting',
      });
    }
    if (path === '/v1/speech/input/start') {
      if (method !== 'POST') throw new HttpError(405, 'method_not_allowed', 'Method not allowed');
      await readJson(req, 1_024);
      check();
      const result = await s.upstream.json<{ ok?: boolean }>('POST', `/api/services/${SERVICE_ID}/start`, {}, writeHeaders);
      return sendJson(res, 200, { ok: result.ok === true });
    }
    if (path === '/v1/speech/input/transcribe') {
      if (method !== 'POST') throw new HttpError(405, 'method_not_allowed', 'Method not allowed');
      const body = await readJson(req, MAX_AUDIO_CHARS + 1_024);
      const audio = str(body.audio, MAX_AUDIO_CHARS);
      if (!audio) throw new HttpError(400, 'bad_request', 'Missing recording');
      check();
      // The phone gives up on a window when dictation stops, the app leaves, or its own timeout passes.
      // Cancel the request to the Mac then, so its recognizer stops this window too, and answer nothing.
      const abort = new AbortController();
      const onClose = () => {
        if (!res.writableEnded) abort.abort();
      };
      res.on('close', onClose);
      try {
        const result = await s.upstream.json<{ text?: unknown }>('POST', '/api/voice-input/transcribe', { audio }, writeHeaders, abort.signal);
        if (abort.signal.aborted) return;
        return sendJson(res, 200, { text: typeof result.text === 'string' ? result.text : '' });
      } catch (error) {
        if (abort.signal.aborted) return;
        throw error;
      } finally {
        res.off('close', onClose);
      }
    }
    throw new HttpError(404, 'not_found', 'Unknown speech input operation');
  } catch (error) {
    if (error instanceof HttpError) throw error;
    // The Mac answered but its recognizer is off or still loading: the phone re-reads the status.
    if (error instanceof UpstreamError && error.status === 503) {
      throw new HttpError(503, 'speech_unavailable', 'Speech recognition on the Mac is not available');
    }
    if (error instanceof UpstreamError && error.status === 400) {
      throw new HttpError(400, 'bad_request', 'The Mac could not read this recording');
    }
    throw upstreamFailure(error, false);
  }
}
