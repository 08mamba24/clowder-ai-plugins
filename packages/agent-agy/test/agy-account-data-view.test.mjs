import assert from 'node:assert/strict';
import {
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  AGY_OAUTH_FILES,
  prepareAgyAccountDataView,
  retireAgyOAuthAlias,
} from '../src/native-cli/agy-account-data-view.ts';

// The persistent view of a managed account must hold the one credential the Host selected and nothing
// else. Every fixture here is an inert payload; no credential material is involved.
const [unified, legacy] = AGY_OAUTH_FILES;
const payload = (account) =>
  JSON.stringify({ auth_method: 'consumer', token: { access_token: `fixture-${account}`, expiry: '2100-01-01T00:00:00Z' } });
const needsSymlinks = process.platform === 'win32' ? 'file symlinks need a privilege non-admin Windows lacks' : false;

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'agy-account-view-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const profileHome = join(root, 'profile');
  const credentialHome = join(root, 'account');
  const cli = join(credentialHome, '.gemini', 'antigravity-cli');
  for (const directory of [profileHome, credentialHome, join(credentialHome, '.gemini'), cli])
    mkdirSync(directory, { mode: 0o700 });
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
  for (const fileName of AGY_OAUTH_FILES) assert.equal(readlinkSync(join(viewHome, fileName)), join(cli, fileName));
});

test('an alias of the other name is retired once the account holds only the preferred file', { skip: needsSymlinks }, (t) => {
  const { cli, write, view, names } = fixture(t);
  // The sign-in flow ran before any credential existed, so both names were linked.
  view();
  write(unified);
  const viewHome = view();
  assert.deepEqual(names(viewHome), [unified]);
  assert.equal(realpathSync(join(viewHome, unified)), join(cli, unified));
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
  assert.equal(readlinkSync(join(viewHome, legacy)), outside);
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
  assert.equal(lstatSync(join(viewHome, unified)).ino, lstatSync(join(cli, unified)).ino);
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
