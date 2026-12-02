import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Server } from 'node:http';
import { Readable } from 'node:stream';
import request from 'supertest';
import { AnonymousLlmRateLimitGuard } from './anonymous-llm-rate-limit.guard';
import { LlmController } from './llm.controller';
import { LlmService } from './llm.service';

describe('conversation streaming', () => {
  let app: INestApplication;
  const streamTokens = jest.fn();
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [LlmController],
      providers: [{ provide: LlmService, useValue: { streamTokens } }],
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
      .send({ prompt: 'What is my code?', provider: 'qwen', history })
      .expect('Content-Type', /text\/event-stream/)
      .expect(200, 'data: remembered\n\ndata: [DONE]\n\n');
    expect(streamTokens).toHaveBeenCalledWith(
      'What is my code?',
      'qwen',
      history,
    );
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
