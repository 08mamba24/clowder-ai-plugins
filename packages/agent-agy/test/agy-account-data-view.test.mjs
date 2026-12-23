import assert from 'node:assert/strict';
import {
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import {
  AGY_OAUTH_FILES,
  AGY_UNIFIED_SESSION_FILE,
  prepareAgyAccountDataView,
  retireAgyOAuthAlias,
} from '../src/native-cli/agy-account-data-view.ts';
import {
  canonicalWin32Path,
  createWin32PrivateDirectory,
} from '../src/native-cli/native-file-security.ts';

// The persistent view of a managed account must hold the one credential the Host selected and nothing
// else. Every fixture here is an inert payload; no credential material is involved.
const [unified, legacy] = AGY_OAUTH_FILES;
const payload = (account) =>
  JSON.stringify({ auth_method: 'consumer', token: { access_token: `fixture-${account}`, expiry: '2100-01-01T00:00:00Z' } });

// POSIX always keeps a view alias as a symlink, and so does Windows when the account may create one.
// Otherwise the product falls back to an NTFS hard link; that fallback is reached below through its seam.
const symlinks = (() => {
  const root = mkdtempSync(join(tmpdir(), 'agy-account-view-probe-'));
  try {
    symlinkSync(join(root, 'absent'), join(root, 'link'));
    return true;
  } catch (error) {
    if (['EPERM', 'EACCES', 'UNKNOWN'].includes(error.code)) return false;
    throw error;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
})();
const needsSymlinks = symlinks ? false : 'file symlinks need a privilege this account lacks';

/** One file under two names, whether the alias is a symlink or a hard link. */
function sameFile(left, right) {
  const [a, b] = [statSync(left, { bigint: true }), statSync(right, { bigint: true })];
  assert.deepEqual([a.dev, a.ino], [b.dev, b.ino]);
}

function fixture(t) {
  // The product records an alias target as the account's canonical path, so the fixture names its files
  // the same way.
  const root = canonicalWin32Path(mkdtempSync(join(tmpdir(), 'agy-account-view-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const profileHome = join(root, 'profile');
  const credentialHome = join(root, 'account');
  const cli = join(credentialHome, '.gemini', 'antigravity-cli');
  // Private the way the Host makes an account: a POSIX mode, or a private ACL on Windows, where a POSIX
  // mode does not keep other users out and the product checks the ACL instead.
  for (const directory of [profileHome, credentialHome, join(credentialHome, '.gemini'), cli]) {
    if (process.platform === 'win32') createWin32PrivateDirectory(directory);
    else mkdirSync(directory, { mode: 0o700 });
  }
  return {
    root,
    cli,
    write: (fileName, account = fileName) => writeFileSync(join(cli, fileName), payload(account), { mode: 0o600 }),
    remove: (fileName) => rmSync(join(cli, fileName)),
    view: (options) => prepareAgyAccountDataView(profileHome, credentialHome, options),
    // The credential names a view holds.
    names: (viewHome) => readdirSync(viewHome).filter((name) => AGY_OAUTH_FILES.includes(name)).sort(),
  };
}

test('before the first sign-in every credential name leads into the account', { skip: needsSymlinks }, (t) => {
  const { cli, view, names } = fixture(t);
  const viewHome = view();
  assert.deepEqual(names(viewHome), [...AGY_OAUTH_FILES].sort());
  for (const fileName of AGY_OAUTH_FILES) {
    assert.ok(lstatSync(join(viewHome, fileName)).isSymbolicLink());
    assert.equal(resolve(readlinkSync(join(viewHome, fileName))), join(cli, fileName));
  }
});

test('an alias of the other name is retired once the account holds only the preferred file', { skip: needsSymlinks }, (t) => {
  const { cli, write, view, names } = fixture(t);
  // The sign-in flow ran before any credential existed, so both names were linked.
  view();
  write(unified);
  const viewHome = view();
  assert.deepEqual(names(viewHome), [unified]);
  sameFile(join(viewHome, unified), join(cli, unified));
});

test('the dangling alias of the name that is not the preferred one is retired when an older login is the only one', {
  skip: needsSymlinks,
}, (t) => {
  const { write, view, names } = fixture(t);
  view();
  write(legacy);
  assert.deepEqual(names(view()), [legacy]);
});

test('an entry under the other name that is not this view\'s own link refuses the account and stays untouched', {
  skip: needsSymlinks,
}, (t) => {
  const { root, write, view, names } = fixture(t);
  write(unified);
  const viewHome = view();
  assert.deepEqual(names(viewHome), [unified]);
  const outside = join(root, 'outside');
  writeFileSync(outside, payload('outside'), { mode: 0o600 });

  // A plain file: what a hard-linked alias looks like once its file has left the account.
  writeFileSync(join(viewHome, legacy), payload('leftover'), { mode: 0o600 });
  assert.throws(() => view(), /agy_account_view_link_changed/);
  assert.equal(readFileSync(join(viewHome, legacy), 'utf8'), payload('leftover'));
  rmSync(join(viewHome, legacy));

  // A link that leads somewhere else than the account's file for that name.
  symlinkSync(outside, join(viewHome, legacy));
  assert.throws(() => view(), /agy_account_view_link_changed/);
  assert.equal(resolve(readlinkSync(join(viewHome, legacy))), outside);
});

test('a hard-linked alias is retired while the account still holds the file it was linked to', (t) => {
  // The non-admin Windows fallback aliases a credential as an NTFS hard link. The proof is the same on any
  // file system that can hard-link: the alias and the account's file are one inode.
  const { root, cli, write } = fixture(t);
  write(legacy);
  const accountFile = join(cli, legacy);
  const alias = join(root, 'alias');
  linkSync(accountFile, alias);
  assert.equal(lstatSync(accountFile).nlink, 2);
  retireAgyOAuthAlias(alias, accountFile);
  assert.equal(lstatSync(alias, { throwIfNoEntry: false }), undefined);
  assert.equal(lstatSync(accountFile).nlink, 1);
  assert.equal(readFileSync(accountFile, 'utf8'), payload(legacy));
});

test('a hard-linked alias whose file has left the account is not ours to retire', (t) => {
  const { root, cli, write, remove } = fixture(t);
  write(legacy);
  const accountFile = join(cli, legacy);
  const alias = join(root, 'alias');
  linkSync(accountFile, alias);
  remove(legacy);
  // The content is still reachable through the alias, and nothing in the account vouches for it.
  assert.throws(() => retireAgyOAuthAlias(alias, accountFile), /agy_account_view_link_changed/);
  assert.equal(readFileSync(alias, 'utf8'), payload(legacy));
});

test('an absent alias is nothing to retire, and a file that merely matches the account\'s bytes is refused', (t) => {
  const { root, cli, write } = fixture(t);
  retireAgyOAuthAlias(join(root, 'absent'), join(cli, legacy));
  write(legacy);
  const twin = join(root, 'twin');
  writeFileSync(twin, payload(legacy), { mode: 0o600 });
  assert.throws(() => retireAgyOAuthAlias(twin, join(cli, legacy)), /agy_account_view_link_changed/);
  assert.equal(readFileSync(twin, 'utf8'), payload(legacy));
});

test('under the Windows hard-link fallback the preferred file is aliased as a hard link', (t) => {
  const { cli, write, view, names } = fixture(t);
  write(unified);
  const viewHome = view({ forceWin32HardlinkFallback: true });
  assert.deepEqual(names(viewHome), [unified]);
  assert.ok(lstatSync(join(viewHome, unified)).isFile() && !lstatSync(join(viewHome, unified)).isSymbolicLink());
  sameFile(join(viewHome, unified), join(cli, unified));
});

test('under the Windows hard-link fallback a leftover under the other name refuses the account', (t) => {
  const { write, view, names } = fixture(t);
  const fallback = { forceWin32HardlinkFallback: true };
  write(unified);
  const viewHome = view();
  assert.deepEqual(names(viewHome), [unified]);
  // A plain file under the other name, with nothing left in the account to vouch for it: the shape a
  // hard-linked alias keeps after the account's file was removed.
  writeFileSync(join(viewHome, legacy), payload('leftover'), { mode: 0o600 });
  assert.throws(() => view(fallback), /agy_account_view_link_changed/);
  assert.equal(readFileSync(join(viewHome, legacy), 'utf8'), payload('leftover'));
});

test('the unified session marker is linked alongside the unified credential and retired for legacy logins', {
  skip: needsSymlinks,
}, (t) => {
  const { cli, write, remove, view } = fixture(t);
  write(unified);
  writeFileSync(join(cli, AGY_UNIFIED_SESSION_FILE), '', { mode: 0o600 });
  const viewHome = view();
  assert.ok(lstatSync(join(viewHome, AGY_UNIFIED_SESSION_FILE)).isSymbolicLink());
  assert.equal(resolve(readlinkSync(join(viewHome, AGY_UNIFIED_SESSION_FILE))), join(cli, AGY_UNIFIED_SESSION_FILE));

  // Switching to legacy retires the companion marker alias cleanly.
  remove(unified);
  write(legacy);
  view();
  assert.equal(lstatSync(join(viewHome, AGY_UNIFIED_SESSION_FILE), { throwIfNoEntry: false }), undefined);
});

test('an unsafe unified session marker in the account refuses the view', { skip: needsSymlinks }, (t) => {
  const { root, cli, write, view } = fixture(t);
  write(unified);
  const marker = join(cli, AGY_UNIFIED_SESSION_FILE);
  writeFileSync(marker, '', { mode: 0o644 });
  if (process.platform !== 'win32') {
    assert.throws(() => view(), /agy_shared_session_file_unsafe/);
  }
  rmSync(marker);
  const outside = join(root, 'outside-session');
  writeFileSync(outside, '', { mode: 0o600 });
  symlinkSync(outside, marker);
  assert.throws(() => view(), /agy_shared_session_file_unsafe/);
});

test('an atomically refreshed unified token in the view is promoted back to the account and relinked', {
  skip: needsSymlinks,
}, (t) => {
  const { cli, view } = fixture(t);
  const tokenPayload = (access, expiry, email = 'user@example.com') =>
    JSON.stringify({ auth_method: 'consumer', id_token_email: email, token: { access_token: access, expiry } });
  writeFileSync(join(cli, unified), tokenPayload('old', '2099-01-01T00:00:00Z'), { mode: 0o600 });
  const viewHome = view();
  // Simulate agy 1.6.3 atomic temp+rename over the symlink.
  rmSync(join(viewHome, unified));
  writeFileSync(join(viewHome, unified), tokenPayload('refreshed', '2100-01-01T00:00:00Z'), { mode: 0o600 });
  view();
  assert.ok(lstatSync(join(viewHome, unified)).isSymbolicLink());
  assert.equal(resolve(readlinkSync(join(viewHome, unified))), join(cli, unified));
  assert.equal(JSON.parse(readFileSync(join(cli, unified), 'utf8')).token.access_token, 'refreshed');
});

test('a newer canonical token is preserved when the view holds an older standalone refresh for the same account', {
  skip: needsSymlinks,
}, (t) => {
  const { cli, view } = fixture(t);
  const tokenPayload = (access, expiry, email = 'user@example.com') =>
    JSON.stringify({ auth_method: 'consumer', id_token_email: email, token: { access_token: access, expiry } });
  writeFileSync(join(cli, unified), tokenPayload('newest', '2101-01-01T00:00:00Z'), { mode: 0o600 });
  const viewHome = view();
  rmSync(join(viewHome, unified));
  writeFileSync(join(viewHome, unified), tokenPayload('older', '2100-01-01T00:00:00Z'), { mode: 0o600 });
  view();
  assert.ok(lstatSync(join(viewHome, unified)).isSymbolicLink());
  assert.equal(JSON.parse(readFileSync(join(cli, unified), 'utf8')).token.access_token, 'newest');
});

test('an atomically replaced view token for a different email or unsafe permissions still refuses the launch', {
  skip: needsSymlinks,
}, (t) => {
  const { cli, view } = fixture(t);
  const tokenPayload = (access, expiry, email) =>
    JSON.stringify({ auth_method: 'consumer', id_token_email: email, token: { access_token: access, expiry } });
  writeFileSync(join(cli, unified), tokenPayload('mine', '2099-01-01T00:00:00Z', 'me@example.com'), { mode: 0o600 });
  const viewHome = view();
  rmSync(join(viewHome, unified));
  writeFileSync(join(viewHome, unified), tokenPayload('other', '2100-01-01T00:00:00Z', 'other@example.com'), { mode: 0o600 });
  assert.throws(() => view(), /agy_account_view_link_changed/);
  assert.equal(JSON.parse(readFileSync(join(cli, unified), 'utf8')).token.access_token, 'mine');

  // Same email but world-readable mode must also fail closed.
  if (process.platform !== 'win32') {
    rmSync(join(viewHome, unified));
    writeFileSync(join(viewHome, unified), tokenPayload('mine2', '2100-01-01T00:00:00Z', 'me@example.com'), { mode: 0o644 });
    assert.throws(() => view(), /agy_account_view_link_changed/);
    assert.equal(JSON.parse(readFileSync(join(cli, unified), 'utf8')).token.access_token, 'mine');
  }
});
