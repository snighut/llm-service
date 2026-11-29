import {
  Controller,
  Get,
  INestApplication,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { Server } from 'node:http';
import request from 'supertest';
import { SupabaseAuthGuard } from '../auth/supabase-auth.guard';
import { AnonymousLlmRateLimitGuard } from './anonymous-llm-rate-limit.guard';
import { LlmController } from './llm.controller';
import { LlmV2Controller } from './llm.v2.controller';

const mockEval = jest.fn<
  Promise<number>,
  [string, number, string, number, number, string]
>();
jest.mock('ioredis', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    on: jest.fn(),
    eval: mockEval,
    disconnect: jest.fn(),
  })),
}));

@Controller()
class TestController {
  @Get('chat')
  @UseGuards(AnonymousLlmRateLimitGuard)
  chat() {
    return 'ok';
  }

  @Get('knowledge')
  @UseGuards(AnonymousLlmRateLimitGuard)
  knowledge() {
    return 'ok';
  }
}

describe('AnonymousLlmRateLimitGuard', () => {
  let app: INestApplication;
  const authGuard = { canActivate: jest.fn() };

  beforeEach(async () => {
    mockEval.mockReset();
    authGuard.canActivate.mockReset();
    const module = await Test.createTestingModule({
      controllers: [TestController],
      providers: [
        AnonymousLlmRateLimitGuard,
        ConfigService,
        { provide: SupabaseAuthGuard, useValue: authGuard },
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('protects both actual LLM endpoints', () => {
    const chat = Object.getOwnPropertyDescriptor(
      LlmController.prototype,
      'stream',
    )?.value as object;
    const knowledge = Object.getOwnPropertyDescriptor(
      LlmV2Controller.prototype,
      'rag',
    )?.value as object;
    expect(Reflect.getMetadata(GUARDS_METADATA, chat)).toContain(
      AnonymousLlmRateLimitGuard,
    );
    expect(Reflect.getMetadata(GUARDS_METADATA, knowledge)).toContain(
      AnonymousLlmRateLimitGuard,
    );
  });

  it('shares the anonymous limit across chat and knowledge requests', async () => {
    mockEval
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(2500);
    await request(app.getHttpServer() as Server)
      .get('/chat')
      .expect(200);
    await request(app.getHttpServer() as Server)
      .get('/knowledge')
      .expect(200);
    await request(app.getHttpServer() as Server)
      .get('/chat')
      .expect('Retry-After', '3')
      .expect(429);
    const keys = mockEval.mock.calls.map((call) => call[2]);
    expect(new Set(keys).size).toBe(1);
    expect(authGuard.canActivate).not.toHaveBeenCalled();
  });

  it('allows a verified token without consuming the anonymous quota', async () => {
    authGuard.canActivate.mockResolvedValue(true);
    await request(app.getHttpServer() as Server)
      .get('/chat')
      .set('Authorization', 'Bearer valid')
      .expect(200);
    expect(authGuard.canActivate).toHaveBeenCalledTimes(1);
    expect(mockEval).not.toHaveBeenCalled();
  });

  it('rejects invalid credentials rather than bypassing the limit', async () => {
    authGuard.canActivate.mockRejectedValue(new UnauthorizedException());
    await request(app.getHttpServer() as Server)
      .get('/knowledge')
      .set('Authorization', 'Bearer invalid')
      .expect(401);
    expect(mockEval).not.toHaveBeenCalled();
  });

  it('fails closed when the shared limiter is unavailable', async () => {
    mockEval.mockRejectedValue(new Error('Redis unavailable'));
    await request(app.getHttpServer() as Server)
      .get('/chat')
      .expect(503);
  });
});
