import assert from 'node:assert/strict';
import { test } from 'node:test';
import manifest from '../agent-adapter-v2.json' with { type: 'json' };

test('every turn plan takes native images on both carriers', () => {
  // The Host refuses an image block for a plan whose carrier does not declare image input.
  const turns = manifest.adapters
    .flatMap((adapter) => adapter.launchPlan.map((plan) => ({ adapter: adapter.id, ...plan })))
    .filter(({ action }) => action === 'startTurn');
  assert.deepEqual(
    turns.map(({ adapter, id, carrier, executable }) => [`${adapter}/${id}`, carrier, executable.nativeInput.messageImages]),
    [
      ['agy/native-acp-turn', 'acp', true],
      ['agy/native-acp-turn-read-only', 'acp', true],
      ['agy/native-cli-turn', 'cli', true],
      ['agy/native-cli-read-only', 'cli', true],
    ],
  );
});
