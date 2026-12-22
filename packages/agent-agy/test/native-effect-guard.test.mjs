import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';

// The guard loads the Host's effect modules when it starts. Permissive stubs replace them, so a decision
// below comes from the AGY control-plane rules alone. The command path needs the Host's shell analysis and
// has its own test with the real modules; this file exercises file targets only.
const stubs = {
  'lib/self-host-facet.mjs': 'export async function readSelfHostFacet() { return {}; }\n',
  'lib/shell-directory.mjs': 'export function kernelPath(path) { return path; }\n',
  'native-effect-audit.mjs':
    'export function appendNativeDenial() {}\nexport function guardReason(verdict) { return verdict.reason ?? "denied"; }\n',
  'native-effect-target-guard.mjs': 'export function decideNativeHookPayload() { return { decision: "allow" }; }\n',
  'native-secret-policy.mjs': 'export function nativeSecretDenial() { return null; }\n',
};
const root = await realpath(await mkdtemp(join(tmpdir(), 'agy-guard-effect-')));
for (const name of [
  ...Object.keys(stubs),
  // Loaded at start by the command analysis; never called for a file target.
  'lib/shell-invocation.mjs',
  'lib/shell-lexical.mjs',
  'lib/shell-text.mjs',
  'native-effect-copy-namespace.mjs',
  'native-effect-segment-locations.mjs',
  'native-effect-shell-classifier.mjs',
  'native-effect-shell-concurrency.mjs',
  'native-effect-shell-expansion.mjs',
  'native-effect-shell-tokenizer.mjs',
  'native-effect-write-effects.mjs',
]) {
  await mkdir(dirname(join(root, name)), { recursive: true });
  await writeFile(join(root, name), stubs[name] ?? 'export {}\n');
}
process.argv.push('--effect-runtime=' + join(root, 'effect-guard.mjs'));
const { decideAgyNativeHookPayload } = await import('../assets/agy-native-effect-guard.mjs');
after(() => rm(root, { recursive: true, force: true }));

const profileHome = join(root, 'homes', 'profile');
const credentialHome = join(root, 'homes', 'account');
const view = join(profileHome, '.cat-cafe-account-views', 'a'.repeat(64));
const options = { profileHome, credentialHome, workspaceRoot: join(root, 'homes', 'workspace') };
const write = (path) =>
  decideAgyNativeHookPayload(
    { hookEventName: 'PreToolUse', workspacePaths: [options.workspaceRoot], toolCall: { name: 'write_file', args: { Path: path } } },
    options,
  );

test('every credential file is control-plane in the account and in its view', () => {
  // The fixture only names files; it holds no credential material.
  const names = [
    'antigravity-oauth-token',
    'antigravity-oauth-token-unified',
    'antigravity-oauth-token-unified-session',
  ];
  for (const name of names) {
    for (const path of [join(credentialHome, '.gemini', 'antigravity-cli', name), join(view, name)]) {
      const decision = write(path);
      assert.equal(decision.decision, 'deny', `write ${path}`);
      assert.match(decision.reason, /control-plane write/, `write ${path}`);
    }
  }
});

test('the protection is the credential family, not the directory that holds it', () => {
  // Conversation data beside the credentials stays an ordinary writable artifact.
  assert.deepEqual(write(join(credentialHome, '.gemini', 'antigravity-cli', 'brain', 'note.md')), { decision: 'allow' });
  assert.deepEqual(write(join(view, 'brain', 'note.md')), { decision: 'allow' });
  assert.deepEqual(write(join(options.workspaceRoot, 'notes.md')), { decision: 'allow' });
});
