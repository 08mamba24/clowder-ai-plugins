import type { CatFriendsHost } from './host.ts';

export interface RemoteCat {
  id: string;
  name: string;
  isDefault?: boolean;
}

export interface Friend {
  deviceId: string;
  publicKey: string;
  name: string;
  cats: RemoteCat[];
  addedAt: number;
  /** The conversation that receives this friend's unprompted letters. */
  threadId?: string;
}

/** One exchange with a friend. Replies follow it back to the conversation it belongs to. */
export interface Exchange {
  id: string;
  deviceId: string;
  threadId: string;
  hop: number;
  at: number;
}

export interface Draft {
  id: string;
  deviceId: string;
  threadId: string;
  catId: string;
  toCat: string;
  text: string;
  at: number;
}

export interface State {
  friends: Friend[];
  exchanges: Exchange[];
  drafts: Draft[];
  /** Letters already placed in a conversation, so a retry by the sender is acknowledged without a second copy. */
  received: string[];
  invite: { ticket: string; expiresAt: number } | null;
}

const KEY = 'cat-friends.state.v1';
const LIMITS = { exchanges: 200, drafts: 50, received: 500 };
const EMPTY: State = { friends: [], exchanges: [], drafts: [], received: [], invite: null };

/** Serializes every read-change-write; the plugin has one running instance. */
export class StateStore {
  #tail: Promise<unknown> = Promise.resolve();
  readonly #storage: CatFriendsHost['storage'];

  constructor(storage: CatFriendsHost['storage']) {
    this.#storage = storage;
  }

  async read(): Promise<State> {
    const saved = (await this.#storage.get(KEY))?.value as Partial<State> | undefined;
    return structuredClone({ ...EMPTY, ...saved });
  }

  change<T>(edit: (state: State) => T | Promise<T>): Promise<T> {
    const run = this.#tail.then(async () => {
      const state = await this.read();
      const result = await edit(state);
      state.exchanges = state.exchanges.slice(-LIMITS.exchanges);
      state.drafts = state.drafts.slice(-LIMITS.drafts);
      state.received = state.received.slice(-LIMITS.received);
      await this.#storage.set(KEY, state);
      return result;
    });
    this.#tail = run.catch(() => {});
    return run;
  }
}
