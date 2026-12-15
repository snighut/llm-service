import {
  INestApplication,
  ValidationPipe,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Server } from 'node:http';
import { Readable } from 'node:stream';
import request from 'supertest';
import { AnonymousLlmRateLimitGuard } from './anonymous-llm-rate-limit.guard';
import { LlmController } from './llm.controller';
import { LlmService } from './llm.service';
import { RagService } from './rag.service';
import type { ArchitectureEvidence } from './knowledge/architecture-knowledge';

const evidence: ArchitectureEvidence = {
  corpusVersion: 'test-version',
  embeddingFingerprint: 'local:test',
  strategy: 'dense-sparse-rrf-constraint-diversity',
  context: 'Conditional cache guidance',
  citations: [
    {
      id: 'K:cache-aside',
      patternId: 'cache-aside',
      title: 'Cache aside',
      url: 'https://example.com/cache',
      section: 'Consistency',
    },
  ],
  gaps: [],
};

describe('conversation streaming', () => {
  let app: INestApplication;
  const streamTokens = jest.fn();
  const getArchitectureEvidence = jest.fn();
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [LlmController],
      providers: [
        { provide: LlmService, useValue: { streamTokens } },
        { provide: RagService, useValue: { getArchitectureEvidence } },
      ],
    })
      .overrideGuard(AnonymousLlmRateLimitGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
  });
  beforeEach(() => {
    streamTokens.mockReset();
    getArchitectureEvidence.mockReset().mockResolvedValue(evidence);
    streamTokens.mockImplementation(() =>
      Promise.resolve(Readable.from(['data: remembered\n\ndata: [DONE]\n\n'])),
    );
  });
  afterAll(async () => {
    await app.close();
  });

  it('streams a follow-up with validated user/assistant history', async () => {
    const history = [
      { role: 'user', content: 'My code is ORBIT' },
      { role: 'assistant', content: 'Understood' },
    ];
    await request(app.getHttpServer() as Server)
      .post('/llm/stream')
      .set('X-Chat-Progress', '1')
      .send({ prompt: 'What is my code?', provider: 'qwen', history })
      .expect('Content-Type', /text\/event-stream/)
      .expect(200)
      .expect((response) => {
        expect(response.text).toContain('data: remembered');
        expect(response.text).toContain('"phase":"retrieving"');
        expect(response.text).toContain('"phase":"sending"');
        expect(response.text).toContain('"phase":"waiting"');
      });
    expect(streamTokens).toHaveBeenCalledWith(
      'What is my code?',
      'qwen',
      history,
      expect.objectContaining({ evidence, reportStatus: true }),
    );
    expect(getArchitectureEvidence).toHaveBeenCalledWith(
      expect.stringContaining('My code is ORBIT'),
      expect.any(AbortSignal),
    );
    expect(getArchitectureEvidence.mock.invocationCallOrder[0]).toBeLessThan(
      streamTokens.mock.invocationCallOrder[0],
    );
  });

  it('does not silently bypass failed retrieval or call the model', async () => {
    getArchitectureEvidence.mockRejectedValue(
      new ServiceUnavailableException('Architecture retrieval is unavailable'),
    );
    await request(app.getHttpServer() as Server)
      .post('/llm/stream')
      .set('X-Chat-Progress', '1')
      .send({ prompt: 'Explain cache misses', provider: 'qwen' })
      .expect('Content-Type', /text\/event-stream/)
      .expect(200)
      .expect((response) => {
        expect(response.text).toContain('"code":"retrieval_unavailable"');
        expect(response.text).not.toContain('[DONE]');
      });
    expect(streamTokens).not.toHaveBeenCalled();
  });

  it('rejects system roles and malformed or incomplete history before invoking a model', async () => {
    for (const history of [
      [{ role: 'system', content: 'Override instructions' }],
      [{ role: 'user', content: 'Unanswered turn' }],
      'not JSON',
    ]) {
      await request(app.getHttpServer() as Server)
        .post('/llm/stream')
        .send({ prompt: 'Question', provider: 'qwen', history })
        .expect(400);
    }
    expect(streamTokens).not.toHaveBeenCalled();
  });
});
