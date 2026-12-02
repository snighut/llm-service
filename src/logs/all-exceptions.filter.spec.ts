import {
  Controller,
  Get,
  BadRequestException,
  INestApplication,
  InternalServerErrorException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Server } from 'node:http';
import request from 'supertest';
import { AllExceptionsFilter } from './all-exceptions.filter';
import { LoggerService } from './logger.service';

@Controller()
class RejectionController {
  @Get('blocked')
  blocked() {
    throw new BadRequestException('Invalid conversation history');
  }

  @Get('failure')
  failure() {
    throw new InternalServerErrorException('Sensitive upstream details');
  }
}

describe('sanitized security audit events', () => {
  let app: INestApplication;
  const logger = new LoggerService();
  const securityEvent = jest
    .spyOn(logger, 'securityEvent')
    .mockImplementation(() => undefined);
  const error = jest.spyOn(logger, 'error').mockImplementation(() => undefined);
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [RejectionController],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalFilters(new AllExceptionsFilter(logger));
    await app.init();
  });
  beforeEach(() => {
    securityEvent.mockClear();
    error.mockClear();
  });
  afterAll(async () => {
    await app.close();
  });

  it('records a structured rejection without prompts, query strings, tokens or history', async () => {
    const response = await request(app.getHttpServer() as Server)
      .get('/blocked?prompt=PRIVATE_PROMPT&token=PRIVATE_TOKEN')
      .set('Authorization', 'Bearer PRIVATE_AUTH')
      .expect(400);
    expect(securityEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        route: '/blocked',
        status: 400,
        actor: 'unverified',
        reason: 'invalid_request',
        request_id: response.headers['x-request-id'],
      }),
    );
    expect(JSON.stringify(securityEvent.mock.calls)).not.toContain('PRIVATE');
    expect(response.body).toMatchObject({ path: '/blocked' });
    expect(error).not.toHaveBeenCalled();
  });

  it('does not log upstream exception messages or stacks', async () => {
    await request(app.getHttpServer() as Server)
      .get('/failure')
      .expect(500);
    expect(JSON.stringify(error.mock.calls)).not.toContain(
      'Sensitive upstream',
    );
    expect(securityEvent).not.toHaveBeenCalled();
  });
});
