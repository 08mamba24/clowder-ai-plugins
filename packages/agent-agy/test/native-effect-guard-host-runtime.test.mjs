import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { after, test } from 'node:test';

// The command path needs the Host's shell analysis, which this repository does not contain. Point
// CLOWDER_AGY_HOST_EFFECT_RUNTIME at the Host checkout's scripts/native-effect-target-guard.mjs to run it.
const effectRuntime = process.env.CLOWDER_AGY_HOST_EFFECT_RUNTIME;
if (effectRuntime) process.argv.push('--effect-runtime=' + effectRuntime);
const { decideAgyNativeHookPayload } = effectRuntime
  ? await import('../assets/agy-native-effect-guard.mjs')
  : {};

// Empty placeholder files under the names a credential uses; the fixture holds no credential material.
const names = ['antigravity-oauth-token', 'antigravity-oauth-token-unified'];
const root = effectRuntime ? await realpath(await mkdtemp(join(tmpdir(), 'agy-guard-host-'))) : undefined;
const [profileHome, credentialHome, workspace] = root
  ? ['profile', 'account', 'workspace'].map((name) => join(root, name))
  : [];
const view = root && join(profileHome, '.cat-cafe-account-views', 'a'.repeat(64));
if (root) {
  for (const directory of [profileHome, credentialHome, workspace, view, join(credentialHome, '.gemini', 'antigravity-cli')])
    await mkdir(directory, { recursive: true, mode: 0o700 });
  for (const name of names)
    await Promise.all([
      writeFile(join(credentialHome, '.gemini', 'antigravity-cli', name), 'fixture', { mode: 0o600 }),
      writeFile(join(view, name), 'fixture', { mode: 0o600 }),
    ]);
  await writeFile(join(workspace, 'notes.md'), 'fixture');
}
after(() => root && rm(root, { recursive: true, force: true }));

const options = root && { profileHome, credentialHome, workspaceRoot: workspace };
const command = (CommandLine) =>
  decideAgyNativeHookPayload(
    { hookEventName: 'PreToolUse', workspacePaths: [workspace], toolCall: { name: 'run_command', args: { CommandLine } } },
    options,
  );
// This rule covers what a command does to a control file; a plain read is left to the CLI's own sandbox.
const changes = (path) => [
  `rm '${path}'`,
  `echo fixture > '${path}'`,
  `cp '${join(workspace, 'notes.md')}' '${path}'`,
  `ln -s '${join(workspace, 'notes.md')}' '${path}'`,
  `chmod 644 '${path}'`,
];

test('a shell command may not change any credential file, in the account or in its view', {
  skip: !effectRuntime && 'set CLOWDER_AGY_HOST_EFFECT_RUNTIME to the Host effect runtime',
}, () => {
  assert.ok(isAbsolute(effectRuntime));
  for (const name of names) {
    for (const path of [join(credentialHome, '.gemini', 'antigravity-cli', name), join(view, name)]) {
      for (const commandLine of changes(path)) {
        const decision = command(commandLine);
        assert.equal(decision.decision, 'deny', commandLine);
        assert.match(decision.reason, /control-plane command/, commandLine);
      }
    }
  }
  // An ordinary workspace file is not this rule's concern.
  for (const commandLine of changes(join(workspace, 'notes.md')))
    assert.doesNotMatch(command(commandLine).reason ?? '', /control-plane command/, commandLine);
});
