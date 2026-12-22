import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  chmod, link, lstat, mkdtemp, mkdir, readdir, readFile, realpath, rm, stat, symlink, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readNdjson } from '../../acp-runtime-utils/src/ndjson.mjs';
import { createWin32PrivateDirectory } from '../src/native-cli/native-file-security.ts';
import { inspectAgyNativeProcess, runAgyNativeProcess } from '../src/native-process.mjs';

const tokenRelativePath = join('.gemini', 'antigravity-cli', 'antigravity-oauth-token');
const unifiedTokenRelativePath = join('.gemini', 'antigravity-cli', 'antigravity-oauth-token-unified');

async function nativeFixture(t, { managed = false, readOnly = true, tokenFile = tokenRelativePath, setup } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'agy-planned-helper-fixture-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const hostHome = join(root, 'host-home');
  const profileHome = join(root, 'agy-adapter', 'fixture-key', 'profiles', 'fixture-member');
  const cwd = join(profileHome, 'cwd', 'fixture-workspace-key');
  const workspace = join(root, 'workspace');
  const fixture = join(root, 'native-fixture.mjs');
  if (managed && process.platform === 'win32') {
    await mkdir(dirname(profileHome), { recursive: true, mode: 0o700 });
    createWin32PrivateDirectory(profileHome);
  }
  await Promise.all([hostHome, cwd, workspace].map((directory) => mkdir(directory, { recursive: true, mode: 0o700 })));
  const credentialHome = managed ? join(root, 'selected-account') : undefined;
  const historyFile = join(profileHome, '.gemini', 'antigravity-cli', 'conversations', 'fixture-history.txt');
  if (credentialHome) {
    for (const directory of [credentialHome, join(credentialHome, '.gemini'), join(credentialHome, '.gemini', 'antigravity-cli')]) {
      if (process.platform === 'win32') createWin32PrivateDirectory(directory);
      else await mkdir(directory, { mode: 0o700 });
    }
    await mkdir(dirname(historyFile), { recursive: true, mode: 0o700 });
    await Promise.all([
      writeFile(join(credentialHome, tokenFile), JSON.stringify({
        auth_method: 'consumer', token: { access_token: 'fixture-selected-account', expiry: '2100-01-01T00:00:00Z' },
      }), { mode: 0o600 }),
      writeFile(join(profileHome, tokenRelativePath), JSON.stringify({ token: { access_token: 'fixture-member-decoy' } }), { mode: 0o600 }),
      writeFile(historyFile, 'existing member history'),
    ]);
  }
  await writeFile(fixture, `
    import { existsSync, readFileSync, writeFileSync } from 'node:fs';
    import { dirname, join, resolve } from 'node:path';
    const args = process.argv.slice(2);
    const read = (flag) => args[args.indexOf(flag) + 1];
    const conversation = args.includes("--conversation") ? read("--conversation") : "fixture-conversation";
    const model = read("--model");
    const gemini = args.find(arg => arg.startsWith('--gemini_dir=')).slice('--gemini_dir='.length);
    const appDataDir = args.find(arg => arg.startsWith('--app_data_dir=')).slice('--app_data_dir='.length);
    const appData = resolve(gemini, appDataDir);
    const token = ${JSON.stringify(basename(tokenFile))};
    const homeToken = join(process.env.HOME, '.gemini', 'antigravity-cli', token);
    const viewToken = join(appData, token);
    const selected = existsSync(homeToken) ? homeToken : viewToken;
    const history = join(appData, 'conversations', 'fixture-history.txt');
    writeFileSync(join(dirname(gemini), 'native-proof.json'), JSON.stringify({
      home: process.env.HOME, userProfile: process.env.USERPROFILE, geminiHome: process.env.GEMINI_HOME,
      sshTty: process.env.SSH_TTY, gemini, appDataDir, viewToken,
      addDirs: args.flatMap((arg, index) => (args[index - 1] === "--add-dir" ? [arg] : [])),
      selectedAccount: existsSync(selected) && JSON.parse(readFileSync(selected, 'utf8')).token.access_token === 'fixture-selected-account',
      history: existsSync(history) ? readFileSync(history, 'utf8') : undefined,
    }));
    const init = { agent: read("--agent"), cwd: process.cwd(), model, permission_mode: "request-review" };
    console.log(JSON.stringify({ event: "init", conversation_id: conversation, init }));
    let input = "";
    for await (const chunk of process.stdin) input += chunk;
    const text = JSON.parse(input).message.content[0].text;
    writeFileSync(join(dirname(gemini), 'native-input.txt'), text);
    if (!text.startsWith("fixture request")) process.exitCode = 1;
    else console.log(JSON.stringify({
      event: "result", result: { conversation_id: conversation, status: "SUCCESS", response: "fixture response" },
    }));
  `);
  await setup?.({ root, profileHome, credentialHome });

  const helper = fileURLToPath(new URL('../src/native-helper.mjs', import.meta.url));
  let launches = 0;
  /**
   * `stage` lays files out inside the fresh run home before the helper input is written, as the Host does;
   * `extra` may then be a function of that run home.
   */
  async function launch(action, nativeSessionId, mcpConfiguration, extra = {}, stage) {
    const runHome = join(profileHome, '.cat-cafe-native-runs', 'fixture-run-' + launches++);
    await mkdir(runHome, { recursive: true, mode: 0o700 });
    await stage?.({ runHome });
    const inputFile = join(runHome, 'input.json');
    await writeFile(inputFile, JSON.stringify({
      args: [fixture], command: process.execPath, workspace, profileHome, runHome, hostHome,
      hostRuntimeRoot: root, effectGuard: fixture, skillMounts: [], role: 'fixture-member', model: 'gemini-4-neon-high',
      instructions: '# Fixture identity', brand: { name: 'fixture-brand', displayName: 'Fixture Brand' },
      profileSettings: { 'agyProfile.enabled': true, 'agyProfile.carrier': 'native', 'agyProfile.model': 'gemini-4-neon-high' },
      executionPreferences: { clientId: 'google', carrier: 'cli', nativeAuthentication: !managed },
      readOnly, nativeSessionId, mcpConfiguration,
      ...(credentialHome && { fileAccount: { directory: credentialHome } }),
      ...(typeof extra === 'function' ? await extra({ runHome }) : extra),
    }), { mode: 0o600 });
    const child = spawn(process.execPath, [helper, action], {
      cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, AGENT_ADAPTER_INPUT_FILE: inputFile, HOME: profileHome, USERPROFILE: profileHome },
    });
    const close = once(child, 'close');
    let sent = false;
    t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill(); await close; });
    return {
      runHome,
      child: {
        stdout: child.stdout,
        stderr: child.stderr,
        exit: (async function* () { const [code, signal] = await close; yield { code, signal }; })(),
        async writeFrozenInput() {
          assert.equal(sent, false);
          sent = true;
          child.stdin.write('{"event":"user","message":{"role":"user","content":[{"type":"text","text":"fixture request"}]}}\n');
        },
        async endInput() { child.stdin.end(); },
        async terminate() {
          if (child.exitCode === null && child.signalCode === null) child.kill();
          await close;
        },
      },
    };
  }

  return { launch, root, profileHome, credentialHome, historyFile };
}

/** Reads a helper that refuses the launch to its end and returns its exit code. */
async function refusedLaunch(child) {
  const records = [];
  for await (const record of readNdjson(child.stdout)) records.push(record);
  assert.deepEqual(records, [{ event: 'launch_failed', code: 'native_launch_unavailable' }]);
  return (await Array.fromAsync(child.exit))[0].code;
}

// POSIX always keeps a view alias as a symlink, and so does Windows when the account may create one.
// Otherwise the product falls back to an NTFS hard link, and a fixture that needs a symlink cannot be built.
const symlinks = await (async () => {
  const root = await mkdtemp(join(tmpdir(), 'agy-planned-helper-symlink-probe-'));
  try {
    await symlink(join(root, 'absent'), join(root, 'link'));
    return true;
  } catch (error) {
    if (['EPERM', 'EACCES', 'UNKNOWN'].includes(error.code)) return false;
    throw error;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
})();
const needsSymlinks = symlinks ? false : 'file symlinks need a privilege this account lacks';

test('signed CLI helper stages real native files, binds frozen input and resumes the same conversation', {
  skip: process.platform === 'darwin' ? 'macOS keychain preparation has its own isolated contract' : false,
  timeout: 20_000,
}, async (t) => {
  const { launch } = await nativeFixture(t);

  const fresh = await launch('inspect');
  assert.deepEqual(await inspectAgyNativeProcess(fresh.child, t.signal), { ok: true, nativeSessionId: undefined });
  for (const resume of [undefined, 'fixture-conversation']) {
    const { child, runHome } = await launch('turn', resume);
    let prepared;
    const stream = runAgyNativeProcess(child, { nativeSessionId: resume }, t.signal, async (input) => { prepared = input; });
    const initial = await stream.next();
    assert.equal(initial.value.value.conversation_id, 'fixture-conversation');
    const config = join(runHome, '.gemini', 'config');
    assert.match(prepared.nativeInstructions, /Fixture Brand Native Host Contract/);
    assert.match(prepared.nativeInstructions, /# Fixture identity/);
    assert.match(prepared.nativeInstructions, /read_only/);
    assert.deepEqual(JSON.parse(await readFile(join(config, 'mcp_config.json'), 'utf8')), { mcpServers: {} });
    assert.ok(JSON.parse(await readFile(join(config, 'hooks.json'), 'utf8'))['cat-cafe-native-effect'].PreToolUse);
    const rest = await Array.fromAsync(stream);
    assert.equal(rest[0].value.result.response, 'fixture response');
    assert.deepEqual(rest.at(-1), { kind: 'exit', code: 0 });
    const inspect = await launch('inspect', 'fixture-conversation');
    assert.deepEqual(await inspectAgyNativeProcess(inspect.child, t.signal), { ok: true, nativeSessionId: 'fixture-conversation' });
  }
  const unrelated = await launch('inspect', 'unknown-conversation');
  assert.equal((await inspectAgyNativeProcess(unrelated.child, t.signal)).ok, false);
});

test('signed CLI helper gives managed file auth an isolated HOME and the selected token view', { timeout: 20_000 }, async (t) => {
  const { launch, profileHome, credentialHome, historyFile } = await nativeFixture(t, { managed: true, readOnly: false });
  const { child, runHome } = await launch('turn');
  const frames = await Array.fromAsync(runAgyNativeProcess(child, {}, t.signal, () => {}));
  assert.deepEqual(frames.at(-1), { kind: 'exit', code: 0 });
  const proof = JSON.parse(await readFile(join(runHome, 'native-proof.json'), 'utf8'));
  assert.equal(proof.home, runHome);
  if (process.platform === 'win32') assert.equal(proof.userProfile, runHome);
  assert.equal(proof.geminiHome, join(runHome, '.gemini'));
  assert.equal(proof.gemini, proof.geminiHome);
  assert.equal(proof.sshTty, 'cat-cafe-file-auth');
  assert.ok(!isAbsolute(proof.appDataDir));
  assert.ok(resolve(proof.gemini, proof.appDataDir).startsWith(join(profileHome, '.cat-cafe-account-views') + sep));
  assert.equal(proof.selectedAccount, true);
  const selected = await stat(join(credentialHome, tokenRelativePath), { bigint: true });
  const view = await stat(proof.viewToken, { bigint: true });
  assert.deepEqual([view.dev, view.ino], [selected.dev, selected.ino]);
  assert.equal(proof.history, 'existing member history');
  assert.equal(await readFile(historyFile, 'utf8'), proof.history);
});

test('signed CLI helper preserves plugin MCP aliases and managed priority in either input order', { timeout: 30_000 }, async (t) => {
  const { launch } = await nativeFixture(t, { managed: true, readOnly: false });
  const stdioName = 'plugin__collective_work__shared-tools';
  const httpName = 'plugin__plugin-http__r.e-mote';
  const emptyName = 'plugin__empty__';
  const stdioAlias = 'p_shar_E2YDzhBckR';
  const httpAlias = 'p_r_e-_PKtZJEfwTi';
  const emptyAlias = 'p_plug_kWmwfNgy3d';
  const stdio = { command: 'fixture-plugin', args: ['--managed'], env: {} };
  const http = { type: 'http', url: 'http://127.0.0.1:9/mcp', headers: { 'x-fixture': 'fixture' } };
  const workspace = { command: 'fixture-workspace' };
  const entries = Object.entries({
    [stdioName]: stdio, [httpName]: http, [emptyName]: stdio,
    plugin__docs: workspace, [stdioAlias]: workspace, [httpAlias]: workspace,
  });
  for (const [index, order] of [entries, [...entries].reverse()].entries()) {
    const nativeSessionId = index ? 'fixture-conversation' : undefined;
    const { child, runHome } = await launch('turn', nativeSessionId, {
      mcpServers: Object.fromEntries(order), pluginServerNames: [stdioName, httpName, emptyName],
    });
    const frames = await Array.fromAsync(runAgyNativeProcess(child, { nativeSessionId }, t.signal, () => {}));
    assert.deepEqual(frames.at(-1), { kind: 'exit', code: 0 });
    const config = JSON.parse(await readFile(join(runHome, '.gemini', 'config', 'mcp_config.json'), 'utf8'));
    assert.deepEqual(config.mcpServers, {
      [stdioAlias]: stdio,
      [httpAlias]: { serverUrl: http.url, headers: http.headers },
      [emptyAlias]: stdio,
      plugin__docs: workspace,
    });
    assert.ok(Object.keys(config.mcpServers).filter((name) => name.startsWith('p_')).every((name) => name.length <= 17));
  }
});

test('signed CLI helper accepts the unified token file of a managed account', { timeout: 20_000 }, async (t) => {
  const { launch, credentialHome } = await nativeFixture(t, {
    managed: true, readOnly: false, tokenFile: unifiedTokenRelativePath,
  });
  const { child, runHome } = await launch('turn');
  const frames = await Array.fromAsync(runAgyNativeProcess(child, {}, t.signal, () => {}));
  assert.deepEqual(frames.at(-1), { kind: 'exit', code: 0 });
  const proof = JSON.parse(await readFile(join(runHome, 'native-proof.json'), 'utf8'));
  assert.equal(proof.selectedAccount, true);
  const selected = await stat(join(credentialHome, unifiedTokenRelativePath), { bigint: true });
  const view = await stat(proof.viewToken, { bigint: true });
  assert.deepEqual([view.dev, view.ino], [selected.dev, selected.ino]);
});

test('signed CLI helper rejects a linked unified token instead of falling back to the legacy file', {
  timeout: 20_000,
  skip: needsSymlinks,
}, async (t) => {
  const { launch } = await nativeFixture(t, {
    managed: true, readOnly: false,
    setup: async ({ profileHome, credentialHome }) =>
      symlink(join(profileHome, tokenRelativePath), join(credentialHome, unifiedTokenRelativePath)),
  });
  assert.equal(await refusedLaunch((await launch('turn')).child), 1);
});

const unifiedName = basename(unifiedTokenRelativePath);
const legacyName = basename(tokenRelativePath);
const credential = (accessToken, expiry = '2100-01-01T00:00:00Z') =>
  JSON.stringify({ auth_method: 'consumer', token: { access_token: accessToken, expiry } });

/** The credential names the helper handed the CLI through the view. */
async function viewCredentials(proof) {
  return (await readdir(dirname(proof.viewToken))).filter((name) => name.startsWith('antigravity-oauth-token')).sort();
}

test('signed CLI helper hands the CLI one credential, the one the current CLI reads', { timeout: 20_000 }, async (t) => {
  const { launch, credentialHome } = await nativeFixture(t, {
    managed: true, readOnly: false, tokenFile: unifiedTokenRelativePath,
    // A valid login of another account is still beside the unified one.
    setup: async ({ credentialHome }) =>
      writeFile(join(credentialHome, tokenRelativePath), credential('fixture-older-account'), { mode: 0o600 }),
  });
  const { child, runHome } = await launch('turn');
  const frames = await Array.fromAsync(runAgyNativeProcess(child, {}, t.signal, () => {}));
  assert.deepEqual(frames.at(-1), { kind: 'exit', code: 0 });
  const proof = JSON.parse(await readFile(join(runHome, 'native-proof.json'), 'utf8'));
  assert.equal(proof.selectedAccount, true);
  assert.equal(basename(proof.viewToken), unifiedName);
  assert.deepEqual(await viewCredentials(proof), [unifiedName]);
  const [selected, linked] = await Promise.all([
    stat(join(credentialHome, unifiedTokenRelativePath), { bigint: true }),
    stat(proof.viewToken, { bigint: true }),
  ]);
  assert.deepEqual([linked.dev, linked.ino], [selected.dev, selected.ino]);
});

test('signed CLI helper never falls back to the legacy file once the unified token is unusable', {
  timeout: 20_000,
}, async (t) => {
  const { launch, credentialHome } = await nativeFixture(t, {
    managed: true, readOnly: false, tokenFile: unifiedTokenRelativePath,
    setup: async ({ credentialHome }) =>
      writeFile(join(credentialHome, tokenRelativePath), credential('fixture-selected-account'), { mode: 0o600 }),
  });
  const { child } = await launch('turn');
  assert.deepEqual((await Array.fromAsync(runAgyNativeProcess(child, {}, t.signal, () => {}))).at(-1), {
    kind: 'exit', code: 0,
  });
  await writeFile(join(credentialHome, unifiedTokenRelativePath), credential('fixture-selected-account', '2000-01-01T00:00:00Z'), {
    mode: 0o600,
  });
  assert.equal(await refusedLaunch((await launch('turn')).child), 1);
});

test('signed CLI helper does not judge the other credential by its payload', { timeout: 20_000 }, async (t) => {
  const { launch } = await nativeFixture(t, {
    managed: true, readOnly: false, tokenFile: unifiedTokenRelativePath,
    setup: async ({ credentialHome }) =>
      writeFile(join(credentialHome, tokenRelativePath), credential('fixture-selected-account', '2000-01-01T00:00:00Z'), {
        mode: 0o600,
      }),
  });
  const { child } = await launch('turn');
  assert.deepEqual((await Array.fromAsync(runAgyNativeProcess(child, {}, t.signal, () => {}))).at(-1), {
    kind: 'exit', code: 0,
  });
});

test('signed CLI helper refuses a managed account whose other credential is unsafe', { timeout: 20_000 }, async (t) => {
  const unsafe = [
    // An entry that leads into another directory.
    ...(symlinks
      ? [['linked', async ({ profileHome, credentialHome }) =>
        symlink(join(profileHome, tokenRelativePath), join(credentialHome, tokenRelativePath))]]
      : []),
    // A second name for the credential outside the view. Where Windows keeps an alias as a hard link,
    // this is what an unsafe credential looks like.
    ['hard-linked', async ({ root, credentialHome }) =>
      link(join(credentialHome, tokenRelativePath), join(root, 'outside-alias'))],
    ...(process.platform === 'win32'
      ? []
      : [['world-readable', async ({ credentialHome }) => chmod(join(credentialHome, tokenRelativePath), 0o644)]]),
  ];
  for (const [name, arrange] of unsafe) {
    const { launch } = await nativeFixture(t, {
      managed: true, readOnly: false, tokenFile: unifiedTokenRelativePath,
      setup: async (paths) => {
        // The linked entry replaces the other credential; the others start as a regular file.
        if (name !== 'linked')
          await writeFile(join(paths.credentialHome, tokenRelativePath), credential('fixture-older-account'), {
            mode: 0o600,
          });
        await arrange(paths);
      },
    });
    assert.equal(await refusedLaunch((await launch('turn')).child), 1, name);
  }
});

test('signed CLI helper retires the alias of a credential that is no longer the preferred one', {
  timeout: 20_000,
}, async (t) => {
  const { launch, credentialHome } = await nativeFixture(t, { managed: true, readOnly: false });
  const first = await launch('turn');
  assert.deepEqual((await Array.fromAsync(runAgyNativeProcess(first.child, {}, t.signal, () => {}))).at(-1), {
    kind: 'exit', code: 0,
  });
  assert.deepEqual(await viewCredentials(JSON.parse(await readFile(join(first.runHome, 'native-proof.json'), 'utf8'))), [
    legacyName,
  ]);
  // A newer CLI signs in beside the older login. The same conversation resumes.
  await writeFile(join(credentialHome, unifiedTokenRelativePath), credential('fixture-selected-account'), { mode: 0o600 });
  const second = await launch('turn', 'fixture-conversation');
  assert.deepEqual((await Array.fromAsync(runAgyNativeProcess(second.child, {}, t.signal, () => {}))).at(-1), {
    kind: 'exit', code: 0,
  });
  const proof = JSON.parse(await readFile(join(second.runHome, 'native-proof.json'), 'utf8'));
  assert.deepEqual(await viewCredentials(proof), [unifiedName]);
  assert.equal(proof.selectedAccount, false);
});

test('signed CLI helper retires a symlinked alias after its credential has left the account, or refuses a hard-linked one', {
  timeout: 20_000,
}, async (t) => {
  const { launch, credentialHome } = await nativeFixture(t, { managed: true, readOnly: false });
  const first = await launch('turn');
  assert.deepEqual((await Array.fromAsync(runAgyNativeProcess(first.child, {}, t.signal, () => {}))).at(-1), {
    kind: 'exit', code: 0,
  });
  const firstProof = JSON.parse(await readFile(join(first.runHome, 'native-proof.json'), 'utf8'));
  const view = dirname(firstProof.viewToken);
  const staleAlias = join(view, legacyName);
  // The alias the platform keeps: a symlink, or a hard link where Windows runs without the symlink privilege.
  const hardLinked = !(await lstat(staleAlias)).isSymbolicLink();
  // The older login is removed; only the newer CLI's sign-in is left.
  await rm(join(credentialHome, tokenRelativePath));
  await writeFile(join(credentialHome, unifiedTokenRelativePath), credential('fixture-selected-account'), { mode: 0o600 });
  const second = await launch('turn', 'fixture-conversation');
  if (hardLinked) {
    // The alias still holds the old credential and nothing in the account can vouch for it, so it is not
    // this view's to remove: the launch is refused and the alias stays as it was.
    assert.equal(await refusedLaunch(second.child), 1);
    assert.equal(await readFile(staleAlias, 'utf8'), credential('fixture-selected-account'));
    return;
  }
  // A dangling link is retired, as it was when the account still held the other file.
  assert.deepEqual((await Array.fromAsync(runAgyNativeProcess(second.child, {}, t.signal, () => {}))).at(-1), {
    kind: 'exit', code: 0,
  });
  const proof = JSON.parse(await readFile(join(second.runHome, 'native-proof.json'), 'utf8'));
  assert.deepEqual(await viewCredentials(proof), [unifiedName]);
});

test('signed CLI helper refuses a leftover under the other name that is not its own link', {
  timeout: 20_000,
}, async (t) => {
  const { launch, credentialHome } = await nativeFixture(t, { managed: true, readOnly: false });
  const first = await launch('turn');
  assert.deepEqual((await Array.fromAsync(runAgyNativeProcess(first.child, {}, t.signal, () => {}))).at(-1), {
    kind: 'exit', code: 0,
  });
  const firstProof = JSON.parse(await readFile(join(first.runHome, 'native-proof.json'), 'utf8'));
  const view = dirname(firstProof.viewToken);
  // A file under the older name that no longer leads into the account, where a hard-linked alias keeps
  // its content after the account's file is gone.
  await rm(join(view, legacyName));
  await writeFile(join(view, legacyName), credential('fixture-leftover'), { mode: 0o600 });
  await rm(join(credentialHome, tokenRelativePath));
  await writeFile(join(credentialHome, unifiedTokenRelativePath), credential('fixture-selected-account'), { mode: 0o600 });
  assert.equal(await refusedLaunch((await launch('turn', 'fixture-conversation')).child), 1);
  assert.equal(await readFile(join(view, legacyName), 'utf8'), credential('fixture-leftover'));
});

test('signed CLI helper refuses a unified token that other users can read', {
  timeout: 20_000,
  skip: process.platform === 'win32' ? 'POSIX mode bits are not the Windows permission check' : false,
}, async (t) => {
  const { launch, credentialHome } = await nativeFixture(t, {
    managed: true, readOnly: false, tokenFile: unifiedTokenRelativePath,
    setup: async ({ credentialHome }) => chmod(join(credentialHome, unifiedTokenRelativePath), 0o644),
  });
  assert.equal(await refusedLaunch((await launch('turn')).child), 1);
});

test('signed CLI helper admits only the directory that holds the turn\'s staged images', { timeout: 30_000 }, async (t) => {
  const { launch } = await nativeFixture(t, { managed: true, readOnly: false });
  let staged;
  // The Host stages its verified copies under the run home, which also holds the helper input.
  const stage = (layout) => async ({ runHome }) => {
    const directory = layout === 'beside-input' ? runHome : join(runHome, 'message-images');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    staged = { directory, files: ['0.png', '1.jpg'].map((name) => join(directory, name)) };
    await Promise.all(staged.files.map((file) => writeFile(file, 'fixture-' + basename(file))));
    if (layout === 'with-stray-file') await writeFile(join(directory, 'notes.txt'), 'fixture');
  };
  const turn = (readOnly, layout, extra = {}, nativeSessionId) =>
    launch('turn', nativeSessionId, undefined, () => ({ readOnly, messageImagePaths: staged.files, ...extra }), stage(layout));
  for (const [index, readOnly] of [false, true].entries()) {
    const mode = readOnly ? 'read-only' : 'normal';
    // Admitted: the image directory alone joins the workspace; the run home never does.
    // The second admitted turn resumes the first conversation.
    let recorded;
    const { child, runHome } = await turn(readOnly, 'dedicated', {}, index ? 'fixture-conversation' : undefined);
    const frames = await Array.fromAsync(runAgyNativeProcess(child, {}, t.signal, (input) => { recorded = input; }));
    assert.deepEqual(frames.at(-1), { kind: 'exit', code: 0 }, mode);
    const proof = JSON.parse(await readFile(join(runHome, 'native-proof.json'), 'utf8'));
    assert.equal(proof.addDirs.at(-1), await realpath(staged.directory), mode);
    assert.ok(!proof.addDirs.includes(await realpath(runHome)), mode);
    // The Host records exactly what the CLI then receives: the user text and the appended references.
    assert.equal(recorded.promptSuffix, (await readFile(join(runHome, 'native-input.txt'), 'utf8')).slice('fixture request'.length), mode);
    assert.match(recorded.promptSuffix, /^\n\n\[User attachments — read their contents before answering\]\n/, mode);
    for (const file of staged.files) assert.ok(recorded.promptSuffix.includes(JSON.stringify(file)), mode);
    // Refused: a copy beside the helper input, a stray file inside the image directory, a relative path.
    for (const [layout, extra] of [
      ['beside-input', {}],
      ['with-stray-file', {}],
      ['dedicated', { messageImagePaths: ['relative.png'] }],
    ]) {
      const refused = await turn(readOnly, layout, extra);
      assert.equal(await refusedLaunch(refused.child), 1, `${mode}: ${layout}`);
    }
  }
});

test('signed CLI helper refuses a staged image that is a link', { timeout: 30_000, skip: needsSymlinks }, async (t) => {
  const { launch } = await nativeFixture(t, { managed: true, readOnly: false });
  let files;
  const linked = await launch('turn', undefined, undefined, () => ({ messageImagePaths: files }), async ({ runHome }) => {
    // The Host stages its verified copies under the run home, which also holds the helper input.
    const directory = join(runHome, 'message-images');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    files = ['0.png', '1.jpg'].map((name) => join(directory, name));
    await Promise.all(files.map((file) => writeFile(file, 'fixture-' + basename(file))));
    await rm(files[0]);
    await symlink(files[1], files[0]);
  });
  assert.equal(await refusedLaunch(linked.child), 1);
});
