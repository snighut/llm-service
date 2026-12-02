import {
  Controller,
  Get,
  INestApplication,
  UnauthorizedException,
  UseGuards,
  ExecutionContext,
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
import { AttachmentAnswerController } from './attachment-answer.controller';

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
  const previousExemptEmails = process.env.LLM_RATE_LIMIT_EXEMPT_EMAILS;

  beforeEach(async () => {
    process.env.LLM_RATE_LIMIT_EXEMPT_EMAILS = 'owner@example.test';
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
    if (previousExemptEmails === undefined)
      delete process.env.LLM_RATE_LIMIT_EXEMPT_EMAILS;
    else process.env.LLM_RATE_LIMIT_EXEMPT_EMAILS = previousExemptEmails;
  });

  it('exempts only an authenticated allowlisted email, never a request-supplied identity', async () => {
    authGuard.canActivate.mockImplementation((context: ExecutionContext) => {
      context
        .switchToHttp()
        .getRequest<{ user: { sub: string; email: string } }>().user = {
        sub: 'verified-owner',
        email: 'OWNER@EXAMPLE.TEST',
      };
      return Promise.resolve(true);
    });
    await request(app.getHttpServer() as Server)
      .get('/chat')
      .set('Authorization', 'Bearer valid')
      .expect(200);
    expect(mockEval).not.toHaveBeenCalled();
    mockEval.mockResolvedValue(1000);
    await request(app.getHttpServer() as Server)
      .get('/chat?email=owner@example.test')
      .expect(429);
    expect(mockEval).toHaveBeenCalledTimes(1);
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
    const conversation = Object.getOwnPropertyDescriptor(
      LlmController.prototype,
      'streamConversation',
    )?.value as object;
    expect(Reflect.getMetadata(GUARDS_METADATA, conversation)).toContain(
      AnonymousLlmRateLimitGuard,
    );
    expect(Reflect.getMetadata(GUARDS_METADATA, knowledge)).toContain(
      AnonymousLlmRateLimitGuard,
    );
    const attachment = Object.getOwnPropertyDescriptor(
      AttachmentAnswerController.prototype,
      'answer',
    )?.value as object;
    expect(Reflect.getMetadata(GUARDS_METADATA, attachment)).toContain(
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

  it('limits verified users separately without consuming the anonymous quota', async () => {
    let subject = 'verified-user-a';
    authGuard.canActivate.mockImplementation((context: ExecutionContext) => {
      context.switchToHttp().getRequest<{ user: { sub: string } }>().user = {
        sub: subject,
      };
      return Promise.resolve(true);
    });
    mockEval.mockResolvedValue(0);
    await request(app.getHttpServer() as Server)
      .get('/chat')
      .set('Authorization', 'Bearer valid')
      .expect(200);
    subject = 'verified-user-b';
    await request(app.getHttpServer() as Server)
      .get('/chat')
      .set('Authorization', 'Bearer another')
      .expect(200);
    expect(authGuard.canActivate).toHaveBeenCalledTimes(2);
    const keys = mockEval.mock.calls.map((call) => call[2]);
    expect(keys[0]).not.toBe(keys[1]);
    expect(keys[0]).toMatch(/^llm:authenticated-chat-rate-limit:/);
    expect(keys[0]).not.toContain('verified-user-a');
    expect(mockEval.mock.calls[0][4]).toBe(10);
  });

  it('protects legacy inference routes as well as the conversational route', () => {
    for (const [controller, methods] of [
      [LlmController.prototype, ['completion']],
      [LlmV2Controller.prototype, ['stream', 'completion', 'ragCompletion']],
    ] as const) {
      for (const method of methods) {
        const handler = Object.getOwnPropertyDescriptor(controller, method)
          ?.value as object;
        expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toContain(
          AnonymousLlmRateLimitGuard,
        );
      }
    }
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
