import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import { execFileSync } from 'child_process';
import path from 'path';
import { Writable } from 'stream';
import pino from 'pino';
import { io as ioClient, Socket } from 'socket.io-client';
import { env } from '../src/config/env';
import { REDACT_PATHS } from '../src/utils/logger';
import { startTestServer, type TestSocketServer } from './helpers/testServer';
import { registerAndLogin, login, loginDemoUser, bearer, uniqueEmail } from './helpers/factories';
import { DEMO_USERS } from './helpers/demoUsers';

describe('revoked access reaches live sockets', () => {
  let server: TestSocketServer;
  const openSockets: Socket[] = [];

  beforeAll(async () => {
    server = await startTestServer();
  });

  afterAll(async () => {
    await server.close();
  });

  afterEach(() => {
    openSockets.splice(0).forEach((socket) => socket.close());
  });

  async function connect(token: string): Promise<Socket> {
    const socket = ioClient(server.baseUrl, { auth: { token }, forceNew: true, reconnection: false });
    openSockets.push(socket);
    await new Promise<void>((resolve, reject) => {
      socket.on('connect', () => resolve());
      socket.on('connect_error', reject);
    });
    return socket;
  }

  it('a removed channel member stops receiving its messages', async () => {
    const owner = await registerAndLogin(server.app);
    const member = await registerAndLogin(server.app);
    const createRes = await request(server.app)
      .post('/api/v1/channels')
      .set('Authorization', bearer(owner.accessToken))
      .send({ type: 'private', name: `revoked-${uniqueEmail('c')}`, memberIds: [member.userId] });
    const channelId = createRes.body.data.id;

    const socket = await connect(member.accessToken);
    // The ack proves the socket is in the room before the member is removed.
    await new Promise((resolve) => socket.emit('channel:join', { channelId }, resolve));

    const received: string[] = [];
    socket.on('message:new', ({ message }) => received.push(message.body));
    const post = (body: string) =>
      request(server.app)
        .post(`/api/v1/channels/${channelId}/messages`)
        .set('Authorization', bearer(owner.accessToken))
        .send({ body });

    const firstMessage = new Promise((resolve) => socket.once('message:new', resolve));
    await post('before');
    await firstMessage;

    const removeRes = await request(server.app)
      .delete(`/api/v1/channels/${channelId}/members/${member.userId}`)
      .set('Authorization', bearer(owner.accessToken));
    expect(removeRes.status).toBe(200);

    await post('after');
    // A round trip on the same socket: anything sent earlier has arrived by now.
    await new Promise((resolve) => socket.emit('channel:leave', { channelId }, resolve));
    expect(received).toEqual(['before']);
  });

  it('suspending a user closes their connections', async () => {
    const admin = await loginDemoUser(server.app, DEMO_USERS.admin);
    const target = await registerAndLogin(server.app);
    const socket = await connect(target.accessToken);
    // Rooms are joined just after `connect`; the ack comes back once handlers are registered.
    await new Promise((resolve) => socket.timeout(500).emit('channel:leave', { channelId: 'none' }, resolve));
    const disconnected = new Promise<string>((resolve) => socket.on('disconnect', resolve));

    const res = await request(server.app)
      .patch(`/api/v1/users/${target.userId}`)
      .set('Authorization', bearer(admin.accessToken))
      .send({ status: 'suspended' });
    expect(res.status).toBe(200);
    expect(await disconnected).toBe('io server disconnect');
  });

  it('changing the password ends every other session and keeps the current one', async () => {
    const user = await registerAndLogin(server.app);
    const otherDevice = (await login(server.app, user.email, user.password)).body.data;
    const socket = await connect(otherDevice.accessToken);
    await new Promise((resolve) => socket.timeout(500).emit('channel:leave', { channelId: 'none' }, resolve));
    const disconnected = new Promise<string>((resolve) => socket.on('disconnect', resolve));
    const change = (currentPassword: string) =>
      request(server.app)
        .post('/api/v1/users/me/change-password')
        .set('Authorization', bearer(user.accessToken))
        .send({ currentPassword, newPassword: 'a-new-Password1' });
    const refresh = (refreshToken: string) =>
      request(server.app).post('/api/v1/auth/refresh').send({ refreshToken });

    expect((await change('not-the-password')).status).toBe(400);
    expect(socket.connected).toBe(true);

    const changed = await change(user.password);
    expect(changed.status).toBe(200);
    expect(await disconnected).toBe('io server disconnect');

    expect((await refresh(otherDevice.refreshToken)).status).toBe(401);
    expect((await refresh(user.refreshToken)).status).toBe(401);
    expect((await refresh(changed.body.data.refreshToken)).status).toBe(200);
    expect((await login(server.app, user.email, user.password)).status).toBe(401);
    expect((await login(server.app, user.email, 'a-new-Password1')).status).toBe(200);
  });

  it('a refresh racing with a password change never survives it', async () => {
    const user = await registerAndLogin(server.app);
    const [refreshed, changed] = await Promise.all([
      request(server.app).post('/api/v1/auth/refresh').send({ refreshToken: user.refreshToken }),
      request(server.app)
        .post('/api/v1/users/me/change-password')
        .set('Authorization', bearer(user.accessToken))
        .send({ currentPassword: user.password, newPassword: 'a-new-Password1' }),
    ]);
    expect(changed.status).toBe(200);
    expect([200, 401]).toContain(refreshed.status);
    if (refreshed.status === 200) {
      const again = await request(server.app)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: refreshed.body.data.refreshToken });
      expect(again.status).toBe(401);
    }
  });

  it('a download link is signed for the public endpoint without contacting it', async () => {
    const user = await registerAndLogin(server.app);
    const uploadRes = await request(server.app)
      .post('/api/v1/files')
      .set('Authorization', bearer(user.accessToken))
      .attach('file', Buffer.from('hello'), { filename: 'hello.txt', contentType: 'text/plain' });
    const res = await request(server.app)
      .get(`/api/v1/files/${uploadRes.body.data.id}`)
      .set('Authorization', bearer(user.accessToken));
    expect(res.status).toBe(200);
    expect(new URL(res.body.data.url).hostname).toBe(env.minio.publicEndpoint);
  });
});

describe('client IP', () => {
  it('X-Forwarded-For is ignored unless a proxy is configured', async () => {
    const app = express();
    app.set('trust proxy', env.trustProxyHops);
    app.get('/ip', (req, res) => void res.json({ ip: req.ip }));
    const res = await request(app).get('/ip').set('X-Forwarded-For', '203.0.113.7');
    expect(res.body.ip).not.toBe('203.0.113.7');
  });
});

describe('logging', () => {
  it('never writes credentials or the bound values of a failed query', () => {
    let output = '';
    const sink = new Writable({
      write(chunk, _encoding, done) {
        output += chunk;
        done();
      },
    });
    const logger = pino({ redact: REDACT_PATHS }, sink);
    const failure = Object.assign(new Error('insert failed'), {
      sql: 'INSERT secret-sql',
      parameters: ['secret-hash'],
      parent: Object.assign(new Error('parent'), { parameters: ['secret-hash'] }),
      original: Object.assign(new Error('original'), { sql: 'INSERT secret-sql' }),
    });
    logger.error({ err: failure }, 'unhandled error');
    logger.info({ body: { password: 'secret-password' }, req: { headers: { authorization: 'Bearer secret-token' } } });
    expect(output).toContain('insert failed');
    expect(output).not.toMatch(/secret-/);
  });
});

describe('startup and seeding guards', () => {
  const apiRoot = path.resolve(__dirname, '..');

  function run(args: string[], overrides: Record<string, string>): string {
    try {
      execFileSync(process.execPath, args, { cwd: apiRoot, env: { ...process.env, ...overrides }, stdio: 'pipe' });
      return '';
    } catch (err) {
      const { stdout, stderr } = err as { stdout: Buffer; stderr: Buffer };
      return `${stdout}${stderr}`;
    }
  }

  const loadEnv = ['--import', 'tsx', '-e', "import('./src/config/env.ts')"];
  const secrets = { JWT_ACCESS_SECRET: 'a'.repeat(40), JWT_REFRESH_SECRET: 'b'.repeat(40) };

  it('production refuses placeholder JWT secrets and a wildcard CORS origin', () => {
    const production = { NODE_ENV: 'production', CORS_ORIGIN: 'https://desk.example.com', ...secrets };
    expect(run(loadEnv, production)).toBe('');
    expect(run(loadEnv, { ...production, CORS_ORIGIN: '*' })).toContain('CORS_ORIGIN must list explicit origins');
    expect(run(loadEnv, { ...production, JWT_ACCESS_SECRET: `change-me-${'x'.repeat(40)}` })).toContain('placeholder');
  });

  it('the demo seeder refuses to run or undo in production, or without a password', () => {
    const seeder = "require('./src/database/seeders/20260101000100-demo-seed.js')";
    const up = ['-e', `${seeder}.up({}).catch((e) => { console.error(e.message); process.exit(1); })`];
    const down = ['-e', `${seeder}.down({}).catch((e) => { console.error(e.message); process.exit(1); })`];
    expect(run(up, { NODE_ENV: 'production', DEMO_USER_PASSWORD: 'long-enough' })).toContain('must not run');
    expect(run(down, { NODE_ENV: 'production' })).toContain('must not run');
    expect(run(up, { NODE_ENV: 'development', DEMO_USER_PASSWORD: '' })).toContain('Set DEMO_USER_PASSWORD');
  });
});
