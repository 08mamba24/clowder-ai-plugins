import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Caller, CatFriendsHost } from '../src/host.ts';
import { createCatFriendsPlugin } from '../src/index.ts';

type Letter = Parameters<CatFriendsHost['messaging']['send']>[0] & { messageId: string };
const OWNER = 'owner';

/** One home: a Host with conversations and an owner who can speak in them. */
export async function openHome(homeName: string, receptionCat: string, relayUrl: string) {
  const dataPath = await mkdtemp(join(tmpdir(), 'cat-friends-'));
  const stored = new Map<string, unknown>();
  const threads = new Map<string, string>([['work', '干活的对话']]);
  const messages = new Map<string, { threadId: string; userId: string; timestamp: number; from: { kind: string; userId?: string } }>();
  const letters: Letter[] = [];
  let count = 0;
  const host: CatFriendsHost = {
    dataPath,
    config: { get: async (key) => ({ homeName, receptionCat, relayUrl })[key] },
    storage: {
      get: async (key) => (stored.has(key) ? { revision: 1, value: structuredClone(stored.get(key)) } : undefined),
      set: async (key, value) => void stored.set(key, structuredClone(value)),
    },
    members: { get: async (id) => ({ displayName: '布偶猫', nickname: `${id}大名` }) },
    threads: {
      get: async (id) => (threads.has(id) ? { id } : null),
      create: async ({ title }) => {
        const id = `thread-${threads.size}`;
        threads.set(id, title);
        return { id };
      },
    },
    messaging: {
      get: async (id) => messages.get(id) ?? null,
      send: async (input) => {
        const messageId = `m${++count}`;
        messages.set(messageId, { threadId: input.threadId, userId: OWNER, timestamp: Date.now(), from: { kind: 'plugin' } });
        letters.push({ ...input, messageId });
        return { messageId };
      },
    },
    log: () => {},
  };
  const definition = createCatFriendsPlugin().create();
  const running = await definition.start(host);
  const turn = (threadId: string, originTriggerMessageId: string): Caller => ({
    userId: OWNER,
    threadId,
    catId: receptionCat,
    originTriggerMessageId,
    ownerAuthProvenance: 'strict',
    assertCurrent: async () => {},
  });
  return {
    host,
    letters,
    threads,
    actions: running.actions,
    settings: definition.settings(host).actions,
    stop: () => running.stop(),
    refresh: () => running.configRefresh(),
    /** The owner types something; the cat's turn starts from it. */
    says(threadId: string, later = 5) {
      const id = `m${++count}`;
      messages.set(id, { threadId, userId: OWNER, timestamp: Date.now() + later, from: { kind: 'user', userId: OWNER } });
      return turn(threadId, id);
    },
    /** A turn started by a letter that just arrived. */
    wokenBy: (letter: Letter) => turn(letter.threadId, letter.messageId),
  };
}

export const textOf = (letter: Letter | undefined) => letter?.payload.elements[0]?.payload.text ?? '';
