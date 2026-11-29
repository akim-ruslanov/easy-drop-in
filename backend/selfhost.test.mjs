import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAppServer } from './server.mjs';
import { handler as lambdaHandler } from './index.mjs';
import { signUp, logIn, currentUser, verifyToken, getUser } from './auth.mjs';
import { createWatch, listWatches, runDueWatches } from './watch.mjs';

describe('self-hosted server, shared router, storage, and watch scheduler', () => {
  let tempRoot;
  let staticDir;
  let dataDir;
  let server;
  let baseUrl;
  const origEnv = { ...process.env };

  before(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'easy-drop-in-test-'));
    staticDir = path.join(tempRoot, 'public');
    dataDir = path.join(tempRoot, 'data');

    await mkdir(path.join(staticDir, 'assets'), { recursive: true });
    await writeFile(path.join(staticDir, 'index.html'), '<!doctype html><h1>Easy Drop-In</h1>');
    await writeFile(path.join(staticDir, 'assets', 'app.js'), 'console.log("ok");');

    process.env.DATA_DIR = dataDir;
    process.env.AUTH_SECRET = 'test-secret-for-unit-tests';
    process.env.NODE_ENV = 'test';

    server = createAppServer({ staticDir });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    for (const key of Object.keys(process.env)) {
      if (!(key in origEnv)) delete process.env[key];
    }
    Object.assign(process.env, origEnv);
    if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
  });

  it('serves /health in both self-hosted server and Lambda handler', async () => {
    const httpRes = await fetch(`${baseUrl}/health`);
    assert.equal(httpRes.status, 200);
    assert.deepEqual(await httpRes.json(), { ok: true });

    const lambdaRes = await lambdaHandler({ httpMethod: 'GET', path: '/health' });
    assert.equal(lambdaRes.statusCode, 200);
    assert.deepEqual(JSON.parse(lambdaRes.body), { ok: true });
  });

  it('serves built frontend static files with proper cache headers and blocks traversal', async () => {
    const rootRes = await fetch(`${baseUrl}/`);
    assert.equal(rootRes.status, 200);
    assert.match(rootRes.headers.get('content-type') || '', /text\/html/);
    assert.equal(rootRes.headers.get('cache-control'), 'no-cache');
    assert.match(await rootRes.text(), /Easy Drop-In/);

    const spaRes = await fetch(`${baseUrl}/calendar/week`);
    assert.equal(spaRes.status, 200);
    assert.match(await spaRes.text(), /Easy Drop-In/);

    const assetRes = await fetch(`${baseUrl}/assets/app.js`);
    assert.equal(assetRes.status, 200);
    assert.match(assetRes.headers.get('cache-control') || '', /immutable/);

    const missingAssetRes = await fetch(`${baseUrl}/assets/nope.js`);
    assert.equal(missingAssetRes.status, 404);

    const traversalRes = await fetch(`${baseUrl}/%2e%2e/data/users.json`);
    assert.equal(traversalRes.status, 404);
  });

  it('rejects oversized JSON request bodies with 413', async () => {
    const res = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'a@b.co', password: 'x'.repeat(70 * 1024) }),
    });
    assert.equal(res.status, 413);
  });

  it('serializes concurrent signups without lost updates and requires AUTH_SECRET in production', async () => {
    const emails = ['u1@example.com', 'u2@example.com', 'u3@example.com', 'u4@example.com'];
    await Promise.all(emails.map((email) => signUp({ email, password: 'password123' })));

    for (const email of emails) {
      const user = await getUser(email);
      assert.equal(user?.email, email);
    }

    const loggedIn = await logIn({ email: 'u1@example.com', password: 'password123' });
    const me = await currentUser(verifyToken(loggedIn.token));
    assert.equal(me.email, 'u1@example.com');

    const prevNodeEnv = process.env.NODE_ENV;
    const prevSecret = process.env.AUTH_SECRET;
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.AUTH_SECRET;
      await assert.rejects(
        () => signUp({ email: 'prod@example.com', password: 'password123' }),
        /AUTH_SECRET is not configured/,
      );
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      process.env.AUTH_SECRET = prevSecret;
    }
  });

  it('disables dev-only /watch/run in production', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      const res = await fetch(`${baseUrl}/watch/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ watchId: 'nonexistent' }),
      });
      assert.equal(res.status, 404);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
    }
  });

  it('fires due watches in parallel, caps retries at 3, and prunes expired records', async () => {
    const futureYear = new Date().getUTCFullYear() + 1;
    const [w1, w2] = await Promise.all([
      createWatch(
        {
          id: 123456,
          date: `${futureYear}-06-15 18:00:00`,
          title: 'Drop-in Basketball',
          center: 'Hillcrest',
          registrationOpens: `${futureYear}-06-14 12:00:00`,
        },
        { email: 'u1@example.com', localScheduler: true },
      ),
      createWatch(
        {
          id: 654321,
          date: `${futureYear}-06-15 19:00:00`,
          title: 'Drop-in Volleyball',
          center: 'Trout Lake',
          registrationOpens: `${futureYear}-06-14 12:00:00`,
        },
        { email: 'u1@example.com', localScheduler: true },
      ),
    ]);
    assert.equal(w1.scheduled, true);
    assert.equal(w2.scheduled, true);

    const dueTime = Date.parse(w1.dueAtUtc) + 1000;

    // Early sweep fires nothing.
    const beforeDue = await runDueWatches({
      now: Date.parse(w1.dueAtUtc) - 60_000,
      runner: async () => {
        throw new Error('should not fire early');
      },
    });
    assert.equal(beforeDue.length, 0);

    // Due sweep runs both watches concurrently.
    let active = 0;
    let peakActive = 0;
    const called = new Set();
    const atDue = await runDueWatches({
      now: dueTime,
      runner: async ({ watchId }) => {
        active += 1;
        peakActive = Math.max(peakActive, active);
        await new Promise((r) => setTimeout(r, 25));
        active -= 1;
        called.add(watchId);
        return { sent: true };
      },
    });
    assert.equal(peakActive, 2);
    assert.equal(atDue.length, 2);
    assert.deepEqual(called, new Set([w1.watchId, w2.watchId]));

    // Failing watch retries at most 3 times instead of looping forever.
    const wFail = await createWatch(
      {
        id: 999999,
        date: `${futureYear}-07-15 18:00:00`,
        title: 'Broken Webhook Event',
        center: 'Sunset',
        registrationOpens: `${futureYear}-07-14 12:00:00`,
      },
      { email: 'u2@example.com', localScheduler: true },
    );
    let failCalls = 0;
    for (let i = 0; i < 5; i++) {
      await runDueWatches({
        now: Date.parse(wFail.dueAtUtc) + 1000,
        runner: async ({ watchId }) => {
          if (watchId === wFail.watchId) {
            failCalls += 1;
            throw new Error('webhook 404');
          }
          return { sent: true };
        },
      });
    }
    assert.equal(failCalls, 3);

    // Expired watches (> 7 days after dueAtUtc) get pruned atomically.
    await runDueWatches({
      now: Date.parse(wFail.dueAtUtc) + 8 * 24 * 60 * 60 * 1000,
      runner: async () => {
        throw new Error('expired watch should not fire');
      },
    });
    assert.equal((await listWatches('u1@example.com')).length, 0);
    assert.equal((await listWatches('u2@example.com')).length, 0);
  });
});
