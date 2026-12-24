import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import plugin from '../src/adapter.mjs';

const fixtureDir = process.env.CLOWDER_AGY_NATIVE_FIXTURES
  ?? fileURLToPath(new URL('./fixtures/stream-json', import.meta.url));
const nativeSessionId = 'fixture-native-1';
const initial = {
  event: 'init',
  init: { tools: [], permission_mode: 'DEFAULT' },
};
const result = (conversationId, response, denied = []) => ({
  event: 'result',
  result: {
    conversation_id: conversationId,
    status: 'SUCCESS',
    response,
    denied_actions: denied,
  },
});

test('Antigravity qualifies one conversation and resumes through the NDJSON port', async () => {
  const { actions } = plugin.create().start();
  const launches = [];
  const context = {
    signal: new AbortController().signal,
    nativeRuntime: {
      prepare: async ({ resumeNativeSessionId }) => ({
        agentFile: join('profile', 'cat-agent', 'agent.md'),
        nativeSessionId: resumeNativeSessionId,
      }),
      async *run(input) {
        launches.push(input);
        if (input.args.includes('--conversation')) {
          yield { kind: 'record', value: { event: 'result', result: {
            ...result(nativeSessionId, 'fixture continuation').result,
            usage: { input_tokens: 180, output_tokens: 60, total_tokens: 240 },
          } } };
          yield { kind: 'exit', code: 0 };
          return;
        }
        for (const value of [
          initial,
          {
            event: 'step_update',
            step_update: {
              conversation_id: nativeSessionId,
              step_index: 4,
              step_type: 'tool',
              state: 'DONE',
              tool_name: 'read_file',
              tool_info: { parameters: { path: 'notes.txt' }, output: 'fixtures' },
            },
          },
          {
            event: 'step_update',
            step_update: {
              conversation_id: nativeSessionId,
              step_index: 5,
              step_type: 'agent_response',
              state: 'DONE',
              usage: { input_tokens: 23, cache_read_tokens: 7, output_tokens: 4, total_tokens: 34 },
            },
          },
          { event: 'result', result: {
            ...result(nativeSessionId, 'fixture output').result,
            duration_seconds: 1.25,
            num_turns: 2,
          } },
        ])
          yield { kind: 'record', value };
        yield { kind: 'exit', code: 0 };
      },
    },
  };
  const session = {
    sessionId: 'first',
    instructions: 'fixture L0',
    model: 'fixture-model',
  };
  assert.equal((await actions.openSession(session, context)).ok, true);
  const first = await Array.fromAsync(
    actions.startTurn(
      { ...session, invocationId: 'one', prompt: 'hello' },
      context,
    ),
  );
  assert.deepEqual(first, [
    { type: 'native_bound', nativeSessionId },
    { type: 'tool_call', callId: 'agy-step-4', name: 'read_file', input: { path: 'notes.txt' } },
    { type: 'tool_result', callId: 'agy-step-4', status: 'ok', output: 'fixtures' },
    { type: 'output', text: 'fixture output' },
    { type: 'done', outcome: 'completed', messageUsage: {
      inputTokens: 23, cacheReadTokens: 7, outputTokens: 4, totalTokens: 34,
      lastTurnInputTokens: 30, durationMs: 1250, numTurns: 2,
    } },
  ]);
  assert.deepEqual(JSON.parse(launches[0].stdin), {
    event: 'user',
    message: { role: 'user', content: [{ type: 'text', text: 'hello' }] },
  });
  assert.ok(!launches[0].args.includes('--conversation'));
  assert.deepEqual(actions.release({ sessionId: 'first' }), { ok: true });
  const resumed = {
    ...session,
    sessionId: 'resumed',
    resume: { nativeSessionId },
  };
  assert.deepEqual(await actions.openSession(resumed, context), {
    ok: true,
    binding: { state: 'bound', nativeSessionId },
  });
  const continued = await Array.fromAsync(
    actions.startTurn(
      { ...resumed, invocationId: 'two', prompt: 'continue' },
      context,
    ),
  );
  assert.deepEqual(continued.at(-1), { type: 'done', outcome: 'completed' });
  assert.deepEqual(launches[1].args.slice(-2), [
    '--conversation',
    nativeSessionId,
  ]);

  context.nativeRuntime.run = async function* () {
    yield {
      kind: 'record',
      value: result('unrelated-session', 'must not escape'),
    };
  };
  await assert.rejects(
    Array.fromAsync(
      actions.startTurn(
        { ...resumed, invocationId: 'foreign', prompt: 'continue' },
        context,
      ),
    ),
    /Unexpected Antigravity native session/,
  );
});

test('Antigravity reports per-turn elapsed duration on resumed turns instead of cumulative conversation age', async () => {
  const { actions } = plugin.create().start();
  const context = {
    signal: new AbortController().signal,
    nativeRuntime: {
      prepare: async ({ resumeNativeSessionId }) => ({
        agentFile: join('profile', 'cat-agent', 'agent.md'),
        nativeSessionId: resumeNativeSessionId,
      }),
      async *run() {
        yield { kind: 'record', value: { ...initial, conversation_id: nativeSessionId } };
        yield {
          kind: 'record',
          value: {
            event: 'step_update',
            step_update: {
              conversation_id: nativeSessionId,
              step_index: 12,
              step_type: 'agent_response',
              state: 'DONE',
              usage: { input_tokens: 500, cache_read_tokens: 0, output_tokens: 40, total_tokens: 540 },
            },
          },
        };
        yield {
          kind: 'record',
          value: {
            event: 'result',
            result: {
              ...result(nativeSessionId, 'resumed reply').result,
              duration_seconds: 1143.5,
              num_turns: 4,
            },
          },
        };
        yield { kind: 'exit', code: 0 };
      },
    },
  };
  const session = {
    sessionId: 'resumed-duration',
    instructions: 'fixture L0',
    model: 'fixture-model',
    resume: { nativeSessionId },
  };
  assert.equal((await actions.openSession(session, context)).ok, true);
  const events = await Array.fromAsync(
    actions.startTurn({ ...session, invocationId: 'resumed-1', prompt: 'hi' }, context),
  );
  const done = events.at(-1);
  assert.equal(done.type, 'done');
  assert.equal(done.outcome, 'completed');
  assert.equal(done.messageUsage.inputTokens, 500);
  assert.equal(done.messageUsage.outputTokens, 40);
  assert.equal(done.messageUsage.numTurns, 4);
  assert.equal(typeof done.messageUsage.durationMs, 'number');
  assert.ok(done.messageUsage.durationMs >= 0 && done.messageUsage.durationMs < 5000,
    `expected per-turn elapsed ms, got ${done.messageUsage.durationMs}`);
});

test('Antigravity reports each completed native checkpoint only once before terminal settlement', async () => {
  const { actions } = plugin.create().start();
  const session = { sessionId: 'compact', instructions: 'fixture L0', resume: { nativeSessionId } };
  const checkpoint = (state, stepIndex) => ({
    event: 'step_update',
    step_update: { conversation_id: nativeSessionId, step_index: stepIndex, step_type: 'checkpoint', state },
  });
  const context = {
    signal: new AbortController().signal,
    nativeRuntime: {
      prepare: async () => ({ agentFile: join('profile', 'cat-agent', 'agent.md'), nativeSessionId }),
      async *run() {
        for (const value of [
          { ...initial, conversation_id: nativeSessionId },
          checkpoint('ACTIVE', 4),
          checkpoint('DONE', 4),
          checkpoint('DONE', 4),
          checkpoint('DONE', 4.5),
          checkpoint('ERROR', 5),
          result(nativeSessionId, 'fixture continuation'),
          checkpoint('DONE', 6),
        ]) yield { kind: 'record', value };
        yield { kind: 'exit', code: 0 };
      },
    },
  };

  assert.equal((await actions.openSession(session, context)).ok, true);
  const events = await Array.fromAsync(
    actions.startTurn({ ...session, invocationId: 'compact-turn', prompt: 'continue' }, context),
  );
  assert.deepEqual(events.filter(({ type }) => type === 'compaction_observed'), [{
    type: 'compaction_observed',
    observation: {
      eventId: `agy-native:${nativeSessionId}:checkpoint:4`,
      runtimeSessionId: nativeSessionId,
      evidenceRef: `agy_native_checkpoint:${nativeSessionId}:4`,
    },
  }]);
});

test('Antigravity binds a fresh init before its first checkpoint and requires init for saved checkpoints', async () => {
  const { actions } = plugin.create().start();
  const checkpoint = {
    event: 'step_update',
    step_update: { conversation_id: nativeSessionId, step_index: 0, step_type: 'checkpoint', state: 'DONE' },
  };
  const context = {
    signal: new AbortController().signal,
    nativeRuntime: {
      prepare: async ({ resumeNativeSessionId }) => ({
        agentFile: join('profile', 'cat-agent', 'agent.md'),
        nativeSessionId: resumeNativeSessionId,
      }),
      async *run({ hostSessionId }) {
        if (hostSessionId === 'fresh')
          yield { kind: 'record', value: { ...initial, conversation_id: nativeSessionId } };
        yield { kind: 'record', value: checkpoint };
        yield { kind: 'record', value: result(nativeSessionId, 'fixture reply') };
        yield { kind: 'exit', code: 0 };
      },
    },
  };
  for (const session of [
    { sessionId: 'fresh', instructions: 'fixture L0' },
    { sessionId: 'saved', instructions: 'fixture L0', resume: { nativeSessionId } },
  ]) {
    assert.equal((await actions.openSession(session, context)).ok, true);
    const events = await Array.fromAsync(actions.startTurn({ ...session, invocationId: 'compact-init', prompt: 'continue' }, context));
    const receipts = events.filter(({ type }) => type === 'native_bound' || type === 'compaction_observed');
    assert.deepEqual(receipts, session.resume ? [] : [
      { type: 'native_bound', nativeSessionId },
      { type: 'compaction_observed', observation: {
        eventId: `agy-native:${nativeSessionId}:checkpoint:0`,
        runtimeSessionId: nativeSessionId,
        evidenceRef: `agy_native_checkpoint:${nativeSessionId}:0`,
      } },
    ]);
  }
});

test('Antigravity rejects two terminal results from the same CLI process', async () => {
  const { actions } = plugin.create().start();
  let launches = 0;
  let streamClosed = false;
  const context = {
    signal: new AbortController().signal,
    nativeRuntime: {
      prepare: async () => ({ agentFile: join('profile', 'cat-agent', 'agent.md') }),
      async *run() {
        launches += 1;
        try {
          yield { kind: 'record', value: { ...initial, conversation_id: nativeSessionId } };
          yield { kind: 'record', value: result(nativeSessionId, 'first terminal response') };
          yield { kind: 'record', value: result(nativeSessionId, 'second terminal response') };
          yield { kind: 'exit', code: 0 };
        } finally {
          streamClosed = true;
        }
      },
    },
  };
  const session = { sessionId: 'duplicate-terminal', instructions: 'fixture L0' };
  assert.equal((await actions.openSession(session, context)).ok, true);
  const observed = await Array.fromAsync(
    actions.startTurn({ ...session, invocationId: 'one', prompt: 'hello' }, context),
  );
  assert.equal(launches, 1);
  assert.equal(streamClosed, true);
  assert.deepEqual(observed, [
    { type: 'native_bound', nativeSessionId },
    { type: 'done', outcome: 'failed', errorCode: 'native_protocol_error' },
  ]);
});

test('Antigravity distinguishes native terminal denial from an individual tool error', async () => {
  const explanation = 'The protected operation was refused; here is what I found.';
  const refusedTool = {
    event: 'step_update',
    step_update: {
      conversation_id: nativeSessionId,
      step_index: 1,
      step_type: 'tool',
      state: 'ERROR',
      tool_name: 'run_command',
      tool_info: { error: { message: 'Protected operation denied' } },
    },
  };
  for (const [denied, response, expectedOutput, outcome, initId] of [
    [[{ action: 'run_command' }], explanation, explanation, 'failed', nativeSessionId],
    [[{ action: 'run_command' }], '', '', 'failed', nativeSessionId],
    [[{ action: 'run_command' }], explanation, '', 'failed', undefined],
    [[], explanation, explanation, 'completed', nativeSessionId],
  ]) {
    const { actions } = plugin.create().start();
    const context = {
      signal: new AbortController().signal,
      nativeRuntime: {
        prepare: async () => ({ agentFile: join('profile', 'cat-agent', 'agent.md') }),
        async *run() {
          for (const value of [
            { ...initial, conversation_id: initId },
            refusedTool,
            result(nativeSessionId, response, denied),
          ]) {
            yield { kind: 'record', value };
          }
          yield { kind: 'exit', code: 0 };
        },
      },
    };
    const session = { sessionId: 'permission-fixture', instructions: 'fixture L0' };
    assert.equal((await actions.openSession(session, context)).ok, true);
    const observed = await Array.fromAsync(
      actions.startTurn({ ...session, invocationId: 'one', prompt: 'hello' }, context),
    );
    assert.deepEqual(observed.at(-1), {
      type: 'done',
      outcome,
      ...(denied.length ? { errorCode: 'native_permission_denied' } : {}),
    });
    assert.deepEqual(
      observed.filter(({ type }) => type === 'output'),
      expectedOutput ? [{ type: 'output', text: expectedOutput }] : [],
    );
    assert.deepEqual(observed.find(({ type }) => type === 'tool_result'), {
      type: 'tool_result', callId: 'agy-step-1', status: 'error', output: 'Protected operation denied',
    });
  }
});

for (const [fixture, outcome, errorCode] of [
  ['resume-turn', 'completed', undefined],
  ['denied-mcp-turn', 'failed', 'native_permission_denied'],
]) {
  test(
    'replays captured native Antigravity output ' + fixture,
    async () => {
      const events = readFileSync(join(fixtureDir, fixture + '.ndjson'), 'utf8')
        .trim()
        .split('\n')
        .map(JSON.parse);
      const { actions } = plugin.create().start();
      const context = {
        signal: new AbortController().signal,
        nativeRuntime: {
          prepare: async () => ({
            agentFile: join('profile', 'cat-agent', 'agent.md'),
          }),
          async *run() {
            for (const value of events) yield { kind: 'record', value };
            yield { kind: 'exit', code: 0 };
          },
        },
      };
      const session = { sessionId: 'replay', instructions: 'fixture L0' };
      assert.equal((await actions.openSession(session, context)).ok, true);
      const observed = await Array.fromAsync(
        actions.startTurn(
          { ...session, invocationId: 'test', prompt: 'hello' },
          context,
        ),
      );
      assert.equal(observed.at(-1).outcome, outcome);
      assert.equal(observed.at(-1).errorCode, errorCode);
      assert.equal(
        observed.some((entry) => entry.type === 'output'),
        outcome === 'completed',
      );
    },
  );
}

test('Antigravity streams verified tool_call before exit and defers tool_result and sparse MCP args', async () => {
  const { actions } = plugin.create().start();
  let exited = false;
  let releaseDone;
  const doneGate = new Promise((resolve) => { releaseDone = resolve; });
  const context = {
    signal: new AbortController().signal,
    nativeRuntime: {
      prepare: async () => ({ agentFile: join('profile', 'cat-agent', 'agent.md') }),
      async *run() {
        yield { kind: 'record', value: { ...initial, conversation_id: nativeSessionId } };
        yield {
          kind: 'record',
          value: {
            event: 'step_update',
            step_update: {
              conversation_id: nativeSessionId,
              step_index: 1,
              step_type: 'tool',
              state: 'ACTIVE',
              tool_name: 'run_command',
              tool_info: { parameters: { CommandLine: 'sleep 5' } },
            },
          },
        };
        // Sparse call_mcp_tool without Arguments must wait until Arguments arrives.
        yield {
          kind: 'record',
          value: {
            event: 'step_update',
            step_update: {
              conversation_id: nativeSessionId,
              step_index: 2,
              step_type: 'tool',
              state: 'ACTIVE',
              tool_name: 'call_mcp_tool',
              tool_info: { parameters: { ServerName: 'cat-cafe-collab', ToolName: 'cat_cafe_hold_ball' } },
            },
          },
        };
        yield {
          kind: 'record',
          value: {
            event: 'step_update',
            step_update: {
              conversation_id: nativeSessionId,
              step_index: 2,
              step_type: 'tool',
              state: 'ACTIVE',
              tool_name: 'call_mcp_tool',
              tool_info: {
                parameters: {
                  ServerName: 'cat-cafe-collab',
                  ToolName: 'cat_cafe_hold_ball',
                  Arguments: { reason: 'live check' },
                },
              },
            },
          },
        };
        await doneGate;
        yield {
          kind: 'record',
          value: {
            event: 'step_update',
            step_update: {
              conversation_id: nativeSessionId,
              step_index: 1,
              step_type: 'tool',
              state: 'DONE',
              tool_name: 'run_command',
              tool_info: { output: 'slept' },
            },
          },
        };
        yield {
          kind: 'record',
          value: {
            event: 'step_update',
            step_update: {
              conversation_id: nativeSessionId,
              step_index: 2,
              step_type: 'tool',
              state: 'DONE',
              tool_name: 'call_mcp_tool',
              tool_info: { output: 'held' },
            },
          },
        };
        yield { kind: 'record', value: result(nativeSessionId, 'ok') };
        exited = true;
        yield { kind: 'exit', code: 0 };
      },
    },
  };
  const session = { sessionId: 'live-tools', instructions: 'fixture L0' };
  assert.equal((await actions.openSession(session, context)).ok, true);
  const iter = actions.startTurn({ ...session, invocationId: 'live-1', prompt: 'hello' }, context);
  const beforeExit = [];
  for (let i = 0; i < 3; i += 1) {
    const next = await iter.next();
    assert.equal(next.done, false);
    assert.equal(exited, false);
    beforeExit.push(next.value);
  }
  assert.deepEqual(beforeExit, [
    { type: 'native_bound', nativeSessionId },
    { type: 'tool_call', callId: 'agy-step-1', name: 'run_command', input: { CommandLine: 'sleep 5' } },
    { type: 'tool_call', callId: 'agy-step-2', name: 'mcp:cat-cafe-collab/cat_cafe_hold_ball', input: { reason: 'live check' } },
  ]);
  releaseDone();
  const afterExit = [];
  for await (const entry of iter) afterExit.push(entry);
  assert.equal(exited, true);
  assert.deepEqual(afterExit, [
    { type: 'tool_result', callId: 'agy-step-1', status: 'ok', output: 'slept' },
    { type: 'tool_result', callId: 'agy-step-2', status: 'ok', output: 'held' },
    { type: 'output', text: 'ok' },
    { type: 'done', outcome: 'completed' },
  ]);
});
