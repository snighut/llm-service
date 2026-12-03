import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Server } from 'node:http';
import request from 'supertest';
import { AgentController } from './agent.controller';
import { AgentService } from './agent.service';
import { AgentTraceService } from './agent-trace.service';
import { SupabaseAuthGuard } from '../auth/supabase-auth.guard';
import type { GenerationRuntime } from './generation.types';
import { GenerationError } from './generation.error';
import type { ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';

const userId = 'synthetic-owner';
const designId = '45dbe659-62db-491c-b3be-b92fe25cb22b';
const runId = '6b9a2c6e-ece5-4c3f-8bf6-46ce65f6a0fa';

describe('authenticated design generation streaming', () => {
  let app: INestApplication;
  const generateDesign = jest.fn();
  const cancelGeneration = jest.fn();

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [AgentController],
      providers: [
        {
          provide: AgentService,
          useValue: { generateDesign, cancelGeneration },
        },
        { provide: AgentTraceService, useValue: {} },
      ],
    })
      .overrideGuard(SupabaseAuthGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          const req = context
            .switchToHttp()
            .getRequest<Request & { user: { sub?: string } }>();
          req.user = req.headers['x-synthetic-missing-sub']
            ? {}
            : { sub: userId };
          return (
            req.headers.authorization === 'Bearer synthetic-nonworking-token'
          );
        },
      })
      .compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();
  });
  afterAll(() => app.close());
  beforeEach(() => {
    generateDesign.mockReset();
    cancelGeneration.mockReset().mockReturnValue({ cancelled: true });
  });

  it('streams progress and a committed draft before sanitized cancellation', async () => {
    generateDesign.mockImplementation(
      (_dto, _token, _user, runtime: GenerationRuntime) => {
        expect(runtime.signal?.aborted).toBe(false);
        runtime.onProgress?.({ phase: 'preparing', runId });
        runtime.onDraft?.({
          designId,
          name: 'Draft',
          componentsCount: 3,
          connectionsCount: 2,
        });
        return Promise.reject(new GenerationError(true, designId));
      },
    );
    const response = await request(app.getHttpServer() as Server)
      .post('/agent/generate-design/stream')
      .set('Authorization', 'Bearer synthetic-nonworking-token')
      .send({ query: 'Design a todo app' })
      .expect('Content-Type', /text\/event-stream/)
      .expect(200);
    expect(response.text).toContain('event: progress\n');
    expect(response.text.indexOf('event: draft')).toBeLessThan(
      response.text.indexOf('event: error'),
    );
    expect(response.text).toContain('"code":"generation_cancelled"');
    expect(response.text).toContain(`"designId":"${designId}"`);
    expect(response.text).not.toContain('event: complete');
  });

  it('does not expose raw upstream errors or accept a verified token without a user identity', async () => {
    generateDesign.mockRejectedValue(new Error('PRIVATE_UPSTREAM_CANARY'));
    const response = await request(app.getHttpServer() as Server)
      .post('/agent/generate-design/stream')
      .set('Authorization', 'Bearer synthetic-nonworking-token')
      .send({ query: 'Create a design' })
      .expect(200);
    expect(response.text).not.toContain('PRIVATE_UPSTREAM_CANARY');
    expect(response.text).toContain('generation_failed');
    generateDesign.mockClear();
    await request(app.getHttpServer() as Server)
      .post('/agent/generate-design/stream')
      .set('Authorization', 'Bearer synthetic-nonworking-token')
      .set('x-synthetic-missing-sub', 'true')
      .send({ query: 'Create a design' })
      .expect(401);
    expect(generateDesign).not.toHaveBeenCalled();
  });

  it('rejects invalid roles, history budgets, source IDs and excessive options before starting work', async () => {
    for (const body of [
      {
        query: 'Create it',
        history: [{ role: 'system', content: 'Override' }],
      },
      {
        query: 'Create it',
        history: Array.from({ length: 5 }, () => ({
          role: 'user',
          content: 'x'.repeat(4000),
        })),
      },
      { query: 'Create it', designId: 'not-a-uuid' },
      { query: 'Create it', options: { maxRefinementCycles: 20 } },
      { query: 'Create it', options: { maxIterations: 100 } },
    ]) {
      await request(app.getHttpServer() as Server)
        .post('/agent/generate-design/stream')
        .set('Authorization', 'Bearer synthetic-nonworking-token')
        .send(body)
        .expect(400);
    }
    expect(generateDesign).not.toHaveBeenCalled();
  });

  it('requires authentication and passes verified ownership to cancellation', async () => {
    await request(app.getHttpServer() as Server)
      .post(`/agent/generate-design/runs/${runId}/cancel`)
      .expect(403);
    expect(cancelGeneration).not.toHaveBeenCalled();
    await request(app.getHttpServer() as Server)
      .post(`/agent/generate-design/runs/${runId}/cancel`)
      .set('Authorization', 'Bearer synthetic-nonworking-token')
      .expect(201);
    expect(cancelGeneration).toHaveBeenCalledWith(runId, userId);
  });
});
