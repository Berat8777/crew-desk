import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { env } from '../src/config/env';
import { AiIndexRun } from '../src/models';
import { beginIndexRun, executeIndexRun } from '../src/services/ai/indexing.service';
import { ConflictError } from '../src/utils/errors';

describe('ai index runs', () => {
  const original = { indexRoot: env.ai.indexRoot, embeddingsEnabled: env.ai.embeddingsEnabled };

  beforeAll(async () => {
    env.ai.indexRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-indexing-test-'));
    env.ai.embeddingsEnabled = false;
    await fs.writeFile(path.join(env.ai.indexRoot, 'hello.ts'), 'export const hello = 1;\n');
  });

  afterAll(async () => {
    await fs.rm(env.ai.indexRoot, { recursive: true, force: true });
    Object.assign(env.ai, original);
  });

  it('a run left behind by a killed process does not block the next one', async () => {
    const interrupted = await AiIndexRun.create({ status: 'running', trigger: 'script', startedAt: new Date() });

    const run = await executeIndexRun(await beginIndexRun({ trigger: 'script' }));
    expect(run.status).toBe('succeeded');
    expect(run.fileCount).toBe(1);

    await interrupted.reload();
    expect(interrupted.status).toBe('failed');
    expect(interrupted.finishedAt).not.toBeNull();
  });

  it('only one of several simultaneous runs starts, and finishing it frees the lock', async () => {
    const attempts = await Promise.allSettled([1, 2, 3].map(() => beginIndexRun({ trigger: 'script' })));
    const started = attempts.flatMap((a) => (a.status === 'fulfilled' ? [a.value] : []));
    const refused = attempts.flatMap((a) => (a.status === 'rejected' ? [a.reason] : []));
    expect(started).toHaveLength(1);
    expect(refused).toHaveLength(2);
    refused.forEach((reason) => expect(reason).toBeInstanceOf(ConflictError));

    // The refused attempts must not have marked the live run as interrupted.
    await started[0].reload();
    expect(started[0].status).toBe('running');

    expect((await executeIndexRun(started[0])).status).toBe('succeeded');
    expect((await executeIndexRun(await beginIndexRun({ trigger: 'script' }))).status).toBe('succeeded');
  });
});
