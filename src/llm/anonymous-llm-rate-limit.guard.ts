import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import { SupabaseAuthGuard } from '../auth/supabase-auth.guard';

const RATE_LIMIT_KEY = 'llm:anonymous-chat-rate-limit';
const WINDOW_MS = 60_000;
const LIMIT = 2;

const RATE_LIMIT_SCRIPT = `
local time = redis.call('TIME')
local now = time[1] * 1000 + math.floor(time[2] / 1000)
local window = tonumber(ARGV[1])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - window)
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[2]) then
  local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  return math.max(1, tonumber(oldest[2]) + window - now)
end
redis.call('ZADD', KEYS[1], now, ARGV[3])
redis.call('PEXPIRE', KEYS[1], window)
return 0
`;

@Injectable()
export class AnonymousLlmRateLimitGuard
  implements CanActivate, OnModuleDestroy
{
  private readonly logger = new Logger(AnonymousLlmRateLimitGuard.name);
  private readonly redis: Redis;

  constructor(
    config: ConfigService,
    private readonly authGuard: SupabaseAuthGuard,
  ) {
    this.redis = new Redis({
      host: config.get<string>('REDIS_HOST', 'localhost'),
      port: Number(config.get('REDIS_PORT', 6379)),
      password: config.get<string>('REDIS_PASSWORD'),
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });
    this.redis.on('error', (error: Error) => {
      this.logger.error('Anonymous LLM rate limiter Redis error', error.stack);
    });
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    if (request.headers.authorization !== undefined) {
      return this.authGuard.canActivate(context);
    }

    let retryAfterMs: number;
    try {
      const result = await this.redis.eval(
        RATE_LIMIT_SCRIPT,
        1,
        RATE_LIMIT_KEY,
        WINDOW_MS,
        LIMIT,
        randomUUID(),
      );
      if (
        typeof result !== 'number' ||
        !Number.isFinite(result) ||
        result < 0
      ) {
        throw new Error('Invalid response from anonymous LLM rate limiter');
      }
      retryAfterMs = result;
    } catch (error) {
      this.logger.error(
        'Anonymous LLM rate limiter unavailable',
        error instanceof Error ? error.stack : String(error),
      );
      throw new ServiceUnavailableException(
        'Anonymous chat is temporarily unavailable',
      );
    }

    if (retryAfterMs > 0) {
      http
        .getResponse<Response>()
        .setHeader('Retry-After', Math.ceil(retryAfterMs / 1000).toString());
      throw new HttpException(
        'Anonymous chat rate limit reached. Please try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return true;
  }

  onModuleDestroy(): void {
    this.redis.disconnect();
  }
}
