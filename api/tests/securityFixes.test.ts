import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import request from 'supertest';
import { io as ioClient, Socket } from 'socket.io-client';
import { startTestServer, type TestSocketServer } from './helpers/testServer';
import { registerAndLogin, loginDemoUser, login, bearer, uniqueEmail, type AuthedSession } from './helpers/factories';
import { DEMO_PASSWORD, DEMO_USERS } from './helpers/demoUsers';
import { AI_BOT_USER_ID } from '../src/utils/constants';
import { ChannelMember, LeaveBalance } from '../src/models';

let server: TestSocketServer;
let admin: AuthedSession;
let hr: AuthedSession;
const sockets: Socket[] = [];

beforeAll(async () => {
  server = await startTestServer();
  admin = await loginDemoUser(server.app, DEMO_USERS.admin);
  hr = await loginDemoUser(server.app, DEMO_USERS.hr);
});
afterAll(async () => {
  await server.close();
});
afterEach(() => {
  sockets.splice(0).forEach((socket) => socket.close());
});

type Method = 'get' | 'post' | 'patch' | 'delete';
function call(method: Method, path: string, user: AuthedSession, body?: object) {
  const req = request(server.app)[method](`/api/v1${path}`).set('Authorization', bearer(user.accessToken));
  return body ? req.send(body) : req;
}

function connect(token: string): Promise<Socket> {
  const socket = ioClient(server.baseUrl, { auth: { token }, forceNew: true, reconnection: false });
  sockets.push(socket);
  return new Promise((resolve, reject) => {
    socket.on('connect', () => resolve(socket));
    socket.on('connect_error', reject);
  });
}

/** Resolves with the ack, which also proves the server is still there to send one. */
function emit(socket: Socket, event: string, ...args: unknown[]): Promise<{ success: boolean; error?: { code: string } }> {
  return new Promise((resolve, reject) => {
    socket.timeout(3000).emit(event, ...args, (err: Error | null, res: never) => (err ? reject(err) : resolve(res)));
  });
}

async function createChannel(owner: AuthedSession, type = 'public', memberIds: string[] = []): Promise<string> {
  const res = await call('post', '/channels', owner, { type, name: uniqueEmail('c'), memberIds });
  expect(res.status).toBe(201);
  return res.body.data.id;
}

describe('malformed socket events', () => {
  it('neither a missing payload nor a bogus ack takes the server down', async () => {
    const user = await registerAndLogin(server.app);
    const socket = await connect(user.accessToken);
    // Handlers are registered shortly after `connect`.
    await expect.poll(() => emit(socket, 'channel:leave', { channelId: 'x' }).then((r) => r.success)).toBe(true);

    for (const event of ['typing:start', 'typing:stop', 'channel:join', 'channel:leave', 'message:send', 'message:read']) {
      socket.emit(event);
      socket.emit(event, null);
      socket.emit(event, 'text', 'not-a-function');
      socket.emit(event, { channelId: { $ne: null } }, 42);
    }
    expect((await emit(socket, 'message:send', { channelId: 'nope', body: 'x' })).error?.code).toBe('BAD_REQUEST');
    expect((await request(server.app).get('/health')).status).toBe(200);
  });

  it('typing is only relayed to channels the sender belongs to', async () => {
    const owner = await registerAndLogin(server.app);
    const outsider = await registerAndLogin(server.app);
    const channelId = await createChannel(owner, 'private');
    const listener = await connect(owner.accessToken);
    await emit(listener, 'channel:join', { channelId });
    const seen: string[] = [];
    listener.on('typing', (event) => seen.push(event.userId));

    const stranger = await connect(outsider.accessToken);
    await expect.poll(() => emit(stranger, 'channel:leave', {}).then((r) => r.success)).toBe(true);
    stranger.emit('typing:start', { channelId });
    await emit(stranger, 'channel:leave', {});
    await emit(listener, 'channel:join', { channelId });
    expect(seen).toEqual([]);
  });
});

describe('access is revoked immediately, not when the token expires', () => {
  it('a suspended user can neither call the API nor reconnect with a token that is still valid', async () => {
    const user = await registerAndLogin(server.app);
    await call('patch', `/users/${user.userId}`, admin, { status: 'suspended' });
    expect((await call('get', '/users', user)).status).toBe(401);
    await expect(connect(user.accessToken)).rejects.toThrow('unauthorized');
  });

  it('a deleted user is locked out too', async () => {
    const user = await registerAndLogin(server.app);
    expect((await call('delete', `/users/${user.userId}`, admin)).status).toBe(200);
    expect((await call('get', '/auth/me', user)).status).toBe(401);
  });

  it('a demoted admin cannot use an old token to take the role back', async () => {
    const email = uniqueEmail('admin');
    const created = await call('post', '/users', admin, {
      email,
      password: DEMO_PASSWORD,
      firstName: 'Former',
      lastName: 'Admin',
      role: 'admin',
    });
    const former = (await login(server.app, email, DEMO_PASSWORD)).body.data as AuthedSession;
    expect((await call('get', '/ai/index/runs', former)).status).toBe(200);
    await call('patch', `/users/${created.body.data.id}`, admin, { role: 'employee' });
    expect((await call('patch', `/users/${created.body.data.id}`, former, { role: 'admin' })).status).toBe(403);
  });
});

describe('leave requests', () => {
  it('nobody approves their own, not even HR or an admin', async () => {
    const create = (user: AuthedSession, date: string) =>
      call('post', '/leave-requests', user, { type: 'other', startDate: date, endDate: date });
    const hrRequest = (await create(hr, '2028-03-01')).body.data;
    const adminRequest = (await create(admin, '2028-03-01')).body.data;
    expect((await call('post', `/leave-requests/${hrRequest.id}/review`, hr, { decision: 'approve' })).status).toBe(403);
    expect((await call('post', `/leave-requests/${adminRequest.id}/review`, admin, { decision: 'approve' })).status).toBe(403);
    expect((await call('post', `/leave-requests/${hrRequest.id}/review`, admin, { decision: 'approve' })).body.data.status).toBe('approved');
  });

  it('annual leave stops at the recorded entitlement', async () => {
    const user = await registerAndLogin(server.app);
    await LeaveBalance.create({ userId: user.userId, year: 2028, type: 'annual', entitledDays: 5, carriedOverDays: 0 });
    const ask = (startDate: string, endDate: string) =>
      call('post', '/leave-requests', user, { type: 'annual', startDate, endDate });
    // 3-7 January 2028 is Monday to Friday.
    expect((await ask('2028-01-03', '2028-01-10')).status).toBe(400);
    expect((await ask('2028-01-03', '2028-01-07')).status).toBe(201);
    expect((await ask('2028-02-01', '2028-02-01')).status).toBe(400);
  });

  it('colleagues see that someone is away, not why', async () => {
    const departments = await call('get', '/departments?pageSize=50', admin);
    const engineering = departments.body.data.find((d: { name: string }) => d.name === 'Engineering').id;
    const sick = await registerAndLogin(server.app, { departmentId: engineering });
    const colleague = await registerAndLogin(server.app, { departmentId: engineering });
    const manager = await loginDemoUser(server.app, DEMO_USERS.dev1);
    const { id } = (
      await call('post', '/leave-requests', sick, { type: 'sick', startDate: '2028-05-02', endDate: '2028-05-02' })
    ).body.data;

    const typeSeenBy = async (viewer: AuthedSession) => {
      const res = await call('get', `/leave-calendar?from=2028-05-01&to=2028-05-31&departmentId=${engineering}`, viewer);
      return res.body.data.find((entry: { id: string }) => entry.id === id).type;
    };
    expect(await typeSeenBy(colleague)).toBeNull();
    expect(await typeSeenBy(sick)).toBe('sick');
    expect(await typeSeenBy(manager)).toBe('sick');
    expect(await typeSeenBy(hr)).toBe('sick');
  });
});

describe('conversations', () => {
  it('nobody is added to a direct message, by its creator or by an admin', async () => {
    const [ann, ben, eve] = await Promise.all([1, 2, 3].map(() => registerAndLogin(server.app)));
    const dm = (await call('post', '/channels/dm', ann, { userIds: [ben.userId] })).body.data.id;
    expect((await call('post', `/channels/${dm}/members`, ann, { userId: eve.userId })).status).toBe(400);
    expect((await call('post', `/channels/${dm}/members`, admin, { userId: admin.userId })).status).toBe(400);
  });

  it('a DM is still found after @ai has joined it', async () => {
    const [ann, ben] = await Promise.all([1, 2].map(() => registerAndLogin(server.app)));
    const first = (await call('post', '/channels/dm', ann, { userIds: [ben.userId] })).body.data.id;
    await ChannelMember.create({ channelId: first, userId: AI_BOT_USER_ID, channelRole: 'member', joinedAt: new Date() });
    const again = await call('post', '/channels/dm', ben, { userIds: [ann.userId] });
    expect(again.status).toBe(200);
    expect(again.body.data.id).toBe(first);
  });

  it('an admin can delete a message but not rewrite it', async () => {
    const author = await registerAndLogin(server.app);
    const channelId = await createChannel(author);
    const { id } = (await call('post', `/channels/${channelId}/messages`, author, { body: 'mine' })).body.data;
    expect((await call('patch', `/messages/${id}`, admin, { body: 'not mine' })).status).toBe(403);
    expect((await call('delete', `/messages/${id}`, admin)).status).toBe(200);
  });

  it('an archived channel takes no new messages', async () => {
    const owner = await registerAndLogin(server.app);
    const channelId = await createChannel(owner);
    await call('post', `/channels/${channelId}/archive`, owner);
    expect((await call('post', `/channels/${channelId}/messages`, owner, { body: 'hello?' })).status).toBe(403);
  });

  it('messages have a maximum length', async () => {
    const owner = await registerAndLogin(server.app);
    const channelId = await createChannel(owner);
    const send = (length: number) => call('post', `/channels/${channelId}/messages`, owner, { body: 'a'.repeat(length) });
    expect((await send(20_000)).status).toBe(201);
    expect((await send(20_001)).status).toBe(400);
  });
});

describe('tickets and meetings', () => {
  it('only the creator, the assignee or an admin edits a ticket; anyone can move it', async () => {
    const [creator, assignee, other] = await Promise.all([1, 2, 3].map(() => registerAndLogin(server.app)));
    const { id } = (await call('post', '/tickets', creator, { title: 'Printer' })).body.data;
    await call('post', `/tickets/${id}/assign`, creator, { assignedToId: assignee.userId });
    expect((await call('patch', `/tickets/${id}`, other, { title: 'x' })).status).toBe(403);
    for (const user of [creator, assignee, admin]) {
      expect((await call('patch', `/tickets/${id}`, user, { priority: 'high' })).status).toBe(200);
    }
    expect((await call('post', `/tickets/${id}/status`, other, { status: 'in_progress' })).status).toBe(200);
  });

  it('a meeting is only visible to its participants, and the list honours from/to', async () => {
    const [organizer, guest, other] = await Promise.all([1, 2, 3].map(() => registerAndLogin(server.app)));
    const create = (day: string) =>
      call('post', '/meetings', organizer, {
        title: 'Planning',
        startTime: `${day}T10:00:00Z`,
        endTime: `${day}T11:00:00Z`,
        participantIds: [guest.userId],
      });
    const march = (await create('2028-03-01')).body.data.id;
    const june = (await create('2028-06-01')).body.data.id;
    expect((await call('get', `/meetings/${march}`, other)).status).toBe(403);
    expect((await call('get', `/meetings/${march}`, guest)).status).toBe(200);

    const list = await call('get', '/meetings?from=2028-05-01T00:00:00Z&to=2028-07-01T00:00:00Z', guest);
    expect(list.body.data.map((m: { id: string }) => m.id)).toEqual([june]);
    expect(list.body.data[0].participants).toHaveLength(2);
  });
});

describe('uploads', () => {
  const upload = (user: AuthedSession, filename: string, bytes = 10) =>
    request(server.app)
      .post('/api/v1/files')
      .set('Authorization', bearer(user.accessToken))
      .attach('file', Buffer.alloc(bytes, 'a'), { filename, contentType: 'text/plain' });

  it('refuses programs, also behind a trailing dot', async () => {
    const user = await registerAndLogin(server.app);
    expect((await upload(user, 'setup.exe')).status).toBe(400);
    expect((await upload(user, 'setup.EXE.')).status).toBe(400);
    expect((await upload(user, 'notes.txt')).status).toBe(201);
  });

  it('stops at the storage quota (3 MB here)', async () => {
    const user = await registerAndLogin(server.app);
    expect((await upload(user, 'a.txt', 1_900_000)).status).toBe(201);
    expect((await upload(user, 'b.txt', 1_900_000)).status).toBe(400);
    expect((await upload(user, 'c.txt', 1_000)).status).toBe(201);
  });

  it("an avatar has to be one's own file", async () => {
    const [ann, ben] = await Promise.all([1, 2].map(() => registerAndLogin(server.app)));
    const fileId = (await upload(ann, 'me.txt')).body.data.id;
    expect((await call('patch', '/users/me', ben, { avatarFileId: fileId })).status).toBe(400);
    expect((await call('patch', '/users/me', ann, { avatarFileId: fileId })).status).toBe(200);
  });
});

describe('invalid input is a 4xx, never a 500', () => {
  const missing = '11111111-1111-4111-8111-111111111111';
  it.each<[Method, string, object?]>([
    ['get', '/users?page=abc'],
    ['get', '/tickets?page=99999999999999999999'],
    ['post', '/leave-requests', { type: 'other', startDate: '2027-13-45', endDate: '2027-13-46' }],
    ['post', '/leave-requests', { type: 'other', startDate: '2027-02-30', endDate: '2027-03-01' }],
    ['post', '/tickets', { title: 'x'.repeat(300) }],
    ['post', '/tickets', { title: 'x', departmentId: missing }],
    ['patch', '/users/me', { avatarFileId: missing }],
    ['post', '/channels', { type: 'public', name: 'c'.repeat(300) }],
  ])('%s %s', async (method, path, body) => {
    const res = await call(method, path, admin, body);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });

  it('a password longer than bcrypt can read is refused instead of truncated', async () => {
    const res = await request(server.app)
      .post('/api/v1/auth/register')
      .send({ email: uniqueEmail(), password: 'ş'.repeat(40), firstName: 'A', lastName: 'B' });
    expect(res.status).toBe(422);
  });
});
