import { CatFriends } from './friends.ts';
import type { Caller, CatFriendsHost } from './host.ts';

const LIST_POLL_MS = 5 * 60_000;

function requireCaller(caller: Caller | undefined): Caller {
  if (!caller?.userId || typeof caller.assertCurrent !== 'function') throw new Error('要由猫在对话里调用');
  return caller;
}

async function rows(friends: CatFriends) {
  const { problem, friends: list, fingerprint } = await friends.list();
  return {
    render: 'rows',
    data: {
      rows: [
        { key: 'home', label: problem ? '没连上' : '已就绪', detail: problem ?? `我家的指纹 ${fingerprint}` },
        ...list.map((f) => ({
          key: f.deviceId,
          label: f.name,
          detail: `${f.online ? '在线' : '不在线'} · ${f.cats.join('、') || '没有公开的猫'} · 指纹 ${f.fingerprint}`,
          actions: [{ action: 'remove', input: { deviceId: f.deviceId }, confirm: `删除好友「${f.name}」？对方的信会被拒收，要重新交换邀请码才能加回来。` }],
        })),
      ],
      pollUntil: Date.now() + LIST_POLL_MS,
    },
  };
}

export function createCatFriendsPlugin() {
  return {
    create() {
      let running: CatFriends | null = null;
      return {
        settings(host: CatFriendsHost) {
          const friends = () => running ?? new CatFriends(host);
          return {
            actions: {
              'catFriends.settings.list': () => rows(friends()),
              'catFriends.settings.remove': async (params: { input?: { deviceId?: unknown } } | null) => {
                const deviceId = params?.input?.deviceId;
                if (typeof deviceId !== 'string') throw new Error('缺少好友');
                await friends().remove(deviceId);
                return rows(friends());
              },
            },
          };
        },
        async start(host: CatFriendsHost) {
          const friends = new CatFriends(host);
          running = friends;
          const begin = () =>
            friends.start().catch((error: Error) => {
              friends.problem = error.message;
              host.log('error', 'cat friends: start failed', { error: String(error) });
            });
          await begin();
          return {
            actions: {
              'catFriends.list': () => friends.list(),
              'catFriends.add': (input: { invite: string }, caller?: Caller) => friends.add(input.invite, requireCaller(caller)),
              'catFriends.invite': (_input: unknown, caller?: Caller) => friends.invite(requireCaller(caller)),
              'catFriends.draft': (input: { friend: string; toCat?: string; text: string }, caller?: Caller) =>
                friends.draft(input, requireCaller(caller)),
              'catFriends.send': (input: { draftId: string }, caller?: Caller) => friends.send(input.draftId, requireCaller(caller)),
            },
            configRefresh: begin,
            async stop() {
              friends.stop();
              if (running === friends) running = null;
            },
          };
        },
      };
    },
  };
}

export default createCatFriendsPlugin();
