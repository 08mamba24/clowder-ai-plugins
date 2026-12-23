import { createHash, randomUUID } from 'node:crypto';
import {
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import {
  areWin32DirectoriesAclPrivate,
  canonicalWin32Path,
  hardenWin32PrivateDirectoryAcl,
  hasOnlyControlledWin32Hardlinks,
  isControlledAgyOAuthAlias,
  isControlledAgySharedFileAlias,
} from './native-file-security.ts';

const SHARED_DIRECTORIES = ['brain', 'conversations', 'implicit'];
/**
 * `agy` 1.5.30 signs in to `antigravity-oauth-token-unified`; a login made by an older CLI keeps the
 * legacy file. The CLI reads the name it wrote, so the view carries the preferred file alone under its name.
 */
export const AGY_OAUTH_FILES = ['antigravity-oauth-token-unified', 'antigravity-oauth-token'] as const;
export type AgyOAuthFileName = (typeof AGY_OAUTH_FILES)[number];
/**
 * `agy` 1.6.3 requires this empty companion marker beside `antigravity-oauth-token-unified` for
 * headless `silent auth` to recognize the unified file credential.
 */
export const AGY_UNIFIED_SESSION_FILE = 'antigravity-oauth-token-unified-session';
const SHARED_FILES = [
  'conversation_summaries.db',
  'conversation_summaries.db-wal',
  'conversation_summaries.db-shm',
  'installation_id',
];

export interface PrepareAgyAccountDataViewOptions {
  /** Test seam: emulate non-admin Windows where file `symlinkSync` fails with `EPERM`. */
  readonly forceWin32HardlinkFallback?: boolean;
  /** Test seam: override `linkSync` (e.g. to verify fail-closed `EXDEV` cross-volume handling). */
  readonly linkSyncFn?: typeof linkSync;
}

function wrapWin32HardlinkError(error: unknown): Error {
  if (error && typeof error === 'object' && 'code' in error && error.code === 'EXDEV') {
    return new Error('agy_account_view_cross_volume_unsupported');
  }
  return error instanceof Error ? error : new Error(String(error));
}

/** Credential entries that exist, preferred first. A symlink still counts so its own checks fail closed. */
export function agyOAuthFiles(credentialHome: string): AgyOAuthFileName[] {
  return AGY_OAUTH_FILES.filter((fileName) =>
    lstatSync(join(credentialHome, '.gemini', 'antigravity-cli', fileName), { throwIfNoEntry: false }),
  );
}

/**
 * Removes the view's own alias of a credential that is not the preferred one, including the dangling alias
 * linked before the first login. An alias is this view's own only while it still leads to the account's
 * file for that name: a symlink to that path, or a hard link to the file itself (the non-admin Windows
 * fallback). Anything else under that name, including a hard link whose file has since left the account,
 * is not ours to touch and refuses the launch.
 */
export function retireAgyOAuthAlias(alias: string, target: string): void {
  const stat = lstatSync(alias, { throwIfNoEntry: false });
  if (!stat) return;
  const targetStat = lstatSync(target, { throwIfNoEntry: false });
  const ours =
    (stat.isSymbolicLink() && resolve(readlinkSync(alias)) === target) ||
    (stat.isFile() &&
      targetStat?.isFile() &&
      !targetStat.isSymbolicLink() &&
      stat.dev === targetStat.dev &&
      stat.ino === targetStat.ino);
  if (!ours) throw new Error('agy_account_view_link_changed');
  rmSync(alias);
}

function assertAgyCredentialHome(home: string): void {
  if (!isAbsolute(home) || resolve(home) === resolve(homedir())) throw new Error('agy_account_directory_unsafe');
  const dirs = [home, join(home, '.gemini'), join(home, '.gemini', 'antigravity-cli')];
  for (const path of dirs) {
    const stat = lstatSync(path);
    if (!stat.isDirectory() || stat.isSymbolicLink() || (process.platform !== 'win32' && (stat.mode & 0o077) !== 0))
      throw new Error('agy_account_directory_unsafe');
  }
  if (!areWin32DirectoriesAclPrivate(dirs)) throw new Error('agy_account_directory_unsafe');
}

function parseConsumerOAuthToken(raw: string): { readonly expiry: number; readonly email?: string } | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  const record = parsed as { auth_method?: unknown; id_token_email?: unknown; token?: { access_token?: unknown; expiry?: unknown } };
  if (record.auth_method !== 'consumer') return undefined;
  if (typeof record.token?.access_token !== 'string' || !record.token.access_token) return undefined;
  const expiry = typeof record.token.expiry === 'string' ? Date.parse(record.token.expiry) : Number.NaN;
  if (!Number.isFinite(expiry)) return undefined;
  const email =
    typeof record.id_token_email === 'string' && record.id_token_email.trim()
      ? record.id_token_email.trim().toLowerCase()
      : undefined;
  return { expiry, email };
}

/**
 * `agy` 1.6.3 refreshes OAuth tokens via atomic temp-file + rename inside the view directory,
 * replacing the symlink (or hardlink) with a standalone regular file. When that file is a private,
 * unshared, same-account consumer token, promote a newer token atomically back to the canonical
 * account file and remove the standalone copy so the caller can re-establish the link.
 */
function reconcileAtomicallyReplacedOAuthAlias(oauthTarget: string, alias: string): void {
  const aliasStat = lstatSync(alias, { throwIfNoEntry: false });
  if (!aliasStat || aliasStat.isSymbolicLink() || !aliasStat.isFile()) return;
  const targetStat = lstatSync(oauthTarget, { throwIfNoEntry: false });
  if (!targetStat || targetStat.isSymbolicLink() || !targetStat.isFile()) return;
  // Already sharing the exact same inode (e.g. Windows NTFS hardlink fallback).
  if (aliasStat.dev === targetStat.dev && aliasStat.ino === targetStat.ino) return;
  if (aliasStat.nlink !== 1 || (process.platform !== 'win32' && (aliasStat.mode & 0o077) !== 0)) {
    throw new Error('agy_account_view_link_changed');
  }
  const aliasRaw = readFileSync(alias, 'utf8');
  const targetRaw = readFileSync(oauthTarget, 'utf8');
  const aliasToken = parseConsumerOAuthToken(aliasRaw);
  const targetToken = parseConsumerOAuthToken(targetRaw);
  if (!aliasToken || !targetToken) throw new Error('agy_account_view_link_changed');
  if ((aliasToken.email || targetToken.email) && aliasToken.email !== targetToken.email) {
    throw new Error('agy_account_view_link_changed');
  }
  if (aliasToken.expiry > targetToken.expiry) {
    const tempPath = join(dirname(oauthTarget), `.oauth-refresh-${randomUUID()}`);
    try {
      writeFileSync(tempPath, aliasRaw, { mode: 0o600 });
      renameSync(tempPath, oauthTarget);
    } catch (error) {
      rmSync(tempPath, { force: true });
      throw error;
    }
  }
  rmSync(alias);
}

/** Post-turn reconciliation: propagate a token refreshed atomically by `agy` back into the account. */
export function reconcileAgyAccountViewOAuth(
  profileHome: string,
  credentialHome: string,
  options: PrepareAgyAccountDataViewOptions = {},
): void {
  const profile = canonicalWin32Path(profileHome);
  const account = canonicalWin32Path(credentialHome);
  const view = join(profile, '.cat-cafe-account-views', createHash('sha256').update(account).digest('hex'));
  if (!lstatSync(view, { throwIfNoEntry: false })?.isDirectory()) return;
  const oauthFiles = agyOAuthFiles(account);
  const preferred = oauthFiles[0];
  if (!preferred) return;
  const oauthTarget = join(account, '.gemini', 'antigravity-cli', preferred);
  const alias = join(view, preferred);
  reconcileAtomicallyReplacedOAuthAlias(oauthTarget, alias);
  link(oauthTarget, alias, false, {
    allowPromoteToCanonical: false,
    forceWin32HardlinkFallback: options.forceWin32HardlinkFallback === true,
    linkSyncFn: options.linkSyncFn ?? linkSync,
  });
}

function directory(path: string, hardenWin32 = false): void {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat) {
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('agy_account_view_directory_unsafe');
    if (hardenWin32 && !areWin32DirectoriesAclPrivate([path])) throw new Error('agy_account_view_directory_unsafe');
    return;
  }
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (hardenWin32) {
    try {
      hardenWin32PrivateDirectoryAcl(path);
    } catch {
      throw new Error('agy_account_view_directory_unsafe');
    }
  }
}

function atomicHardlinkReplace(target: string, viewPath: string, doLinkSync: typeof linkSync): void {
  const tempPath = join(dirname(viewPath), `.relink-${randomUUID()}`);
  try {
    doLinkSync(target, tempPath);
    renameSync(tempPath, viewPath);
  } catch (error) {
    rmSync(tempPath, { force: true });
    throw wrapWin32HardlinkError(error);
  }
}

function link(
  target: string,
  path: string,
  isDirectory: boolean,
  options: {
    readonly allowPromoteToCanonical: boolean;
    readonly forceWin32HardlinkFallback: boolean;
    readonly linkSyncFn: typeof linkSync;
  },
): void {
  const win32Mode = process.platform === 'win32' || options.forceWin32HardlinkFallback;
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat) {
    if (stat.isSymbolicLink() && resolve(readlinkSync(path)) === target) return;
    if (win32Mode && !isDirectory && stat.isFile() && !stat.isSymbolicLink()) {
      const targetStat = lstatSync(target, { throwIfNoEntry: false });
      if (targetStat) {
        if (!targetStat.isFile() || targetStat.isSymbolicLink()) throw new Error('agy_account_view_link_changed');
        if (stat.dev === targetStat.dev && stat.ino === targetStat.ino) return;
        // Canonical file was atomically replaced (e.g. OAuth re-login created a new inode):
        // re-link the view alias atomically without copying any file contents.
        atomicHardlinkReplace(target, path, options.linkSyncFn);
        return;
      }
      if (options.allowPromoteToCanonical && stat.nlink === 1) {
        // First DB/shared-file creation under non-admin hardlink fallback: the CLI created the
        // file inside the view while canonical did not yet exist. Promote it to canonical owner
        // and hardlink the view back to the exact same inode.
        renameSync(path, target);
        try {
          options.linkSyncFn(target, path);
        } catch (error) {
          try {
            renameSync(target, path);
          } catch {
            // Best-effort rollback; surface the link failure below.
          }
          throw wrapWin32HardlinkError(error);
        }
        return;
      }
    }
    throw new Error('agy_account_view_link_changed');
  }
  if (isDirectory) {
    symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir');
    return;
  }
  try {
    if (options.forceWin32HardlinkFallback) {
      const eperm = Object.assign(new Error('EPERM: operation not permitted, symlink'), { code: 'EPERM' });
      throw eperm;
    }
    symlinkSync(target, path);
  } catch (error) {
    if (win32Mode && (error as NodeJS.ErrnoException).code === 'EPERM') {
      const targetStat = lstatSync(target, { throwIfNoEntry: false });
      if (!targetStat) return;
      if (targetStat.isFile() && !targetStat.isSymbolicLink()) {
        try {
          options.linkSyncFn(target, path);
        } catch (linkError) {
          throw wrapWin32HardlinkError(linkError);
        }
        return;
      }
    }
    throw error;
  }
}

/**
 * A stable view per member/account: only the official token file belongs to the
 * account. All conversation data keeps the member's original canonical owner.
 * The CLI writes through its token link (1.5.6 uses os.WriteFile); no token copy.
 * On non-admin Windows where file symlinks fail with EPERM, NTFS hardlinks provide
 * zero-copy inode sharing within the same volume; cross-volume EXDEV fails closed.
 * Called inside the existing profile preparation lease.
 */
export function prepareAgyAccountDataView(
  profileHome: string,
  credentialHome: string,
  options: PrepareAgyAccountDataViewOptions = {},
): string {
  assertAgyCredentialHome(credentialHome);
  const profile = canonicalWin32Path(profileHome);
  const account = canonicalWin32Path(credentialHome);
  const data = join(profile, '.gemini', 'antigravity-cli');
  const views = join(profile, '.cat-cafe-account-views');
  const view = join(views, createHash('sha256').update(account).digest('hex'));
  directory(views, true);
  directory(view, true);
  const linkOpts = {
    forceWin32HardlinkFallback: options.forceWin32HardlinkFallback === true,
    linkSyncFn: options.linkSyncFn ?? linkSync,
  };
  // Settings, entitlement caches and plugin secrets stay private. The CLI
  // atomically replaces some of them, so linking every app-data entry is wrong.
  for (const name of [...SHARED_DIRECTORIES, ...SHARED_FILES]) {
    const isDir = SHARED_DIRECTORIES.includes(name);
    const target = join(data, name);
    if (isDir) directory(target);
    else {
      const stat = lstatSync(target, { throwIfNoEntry: false });
      if (stat) {
        if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('agy_shared_session_file_unsafe');
        if (
          stat.nlink !== 1 &&
          (process.platform !== 'win32' ||
            !hasOnlyControlledWin32Hardlinks(target, isControlledAgySharedFileAlias(profile, name)))
        ) {
          throw new Error('agy_shared_session_file_unsafe');
        }
      }
    }
    link(target, join(view, name), isDir, { ...linkOpts, allowPromoteToCanonical: !isDir });
  }
  // Exactly one credential reaches the CLI: the one it reads, unified first, so the Host's status and the
  // carrier always see the same file. Every credential present in the account must be safe, whichever is
  // used.
  const oauthFiles = agyOAuthFiles(account);
  for (const fileName of oauthFiles) {
    const oauthTarget = join(account, '.gemini', 'antigravity-cli', fileName);
    const oauthStat = lstatSync(oauthTarget, { throwIfNoEntry: false });
    if (!oauthStat.isFile() || oauthStat.isSymbolicLink() || (process.platform !== 'win32' && (oauthStat.mode & 0o077) !== 0))
      throw new Error('agy_shared_session_file_unsafe');
    if (
      oauthStat.nlink !== 1 &&
      (process.platform !== 'win32' || !hasOnlyControlledWin32Hardlinks(oauthTarget, isControlledAgyOAuthAlias(account, fileName)))
    ) {
      throw new Error('agy_shared_session_file_unsafe');
    }
  }
  // Every name is reconciled, not only the names the account holds now. An alias left under the other
  // name outlives the file it was linked to (a hard link keeps its content), so it is retired when it is
  // provably this view's own and refuses the launch when it is not. Before the first login every name is
  // linked, so a login made through the view lands in the account.
  for (const fileName of AGY_OAUTH_FILES) {
    const oauthTarget = join(account, '.gemini', 'antigravity-cli', fileName);
    const alias = join(view, fileName);
    if (oauthFiles.length && fileName !== oauthFiles[0]) retireAgyOAuthAlias(alias, oauthTarget);
    else {
      if (oauthFiles[0] === fileName) reconcileAtomicallyReplacedOAuthAlias(oauthTarget, alias);
      link(oauthTarget, alias, false, { ...linkOpts, allowPromoteToCanonical: false });
    }
  }
  const sessionTarget = join(account, '.gemini', 'antigravity-cli', AGY_UNIFIED_SESSION_FILE);
  const sessionAlias = join(view, AGY_UNIFIED_SESSION_FILE);
  const sessionStat = lstatSync(sessionTarget, { throwIfNoEntry: false });
  if (sessionStat) {
    if (!sessionStat.isFile() || sessionStat.isSymbolicLink() || (process.platform !== 'win32' && (sessionStat.mode & 0o077) !== 0))
      throw new Error('agy_shared_session_file_unsafe');
    if (
      sessionStat.nlink !== 1 &&
      (process.platform !== 'win32' ||
        !hasOnlyControlledWin32Hardlinks(sessionTarget, isControlledAgyOAuthAlias(account, AGY_UNIFIED_SESSION_FILE)))
    ) {
      throw new Error('agy_shared_session_file_unsafe');
    }
  }
  if ((oauthFiles[0] === AGY_OAUTH_FILES[0] && sessionStat) || !oauthFiles.length) {
    link(sessionTarget, sessionAlias, false, { ...linkOpts, allowPromoteToCanonical: false });
  } else {
    retireAgyOAuthAlias(sessionAlias, sessionTarget);
  }
  return view;
}
