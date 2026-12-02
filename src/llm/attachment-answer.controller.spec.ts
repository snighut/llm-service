import {
  HttpException,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Server } from 'node:http';
import request from 'supertest';
import { AttachmentAnswerController } from './attachment-answer.controller';
import { AttachmentAnswerService } from './attachment-answer.service';
import { AnonymousLlmRateLimitGuard } from './anonymous-llm-rate-limit.guard';
import { MAX_ATTACHMENT_BYTES } from './attachment.constants';

describe('AttachmentAnswerController', () => {
  let app: INestApplication;
  const answer = jest.fn().mockResolvedValue({ response: 'Two armchairs' });
  const guard = { canActivate: jest.fn(() => true) };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [AttachmentAnswerController],
      providers: [{ provide: AttachmentAnswerService, useValue: { answer } }],
    })
      .overrideGuard(AnonymousLlmRateLimitGuard)
      .useValue(guard)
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
    jest.clearAllMocks();
  });

  afterAll(async () => {
    await app.close();
  });

  it('accepts the exact two-part browser upload and trims the question', async () => {
    await request(app.getHttpServer() as Server)
      .post('/llm/attachment-answer')
      .field('prompt', '  What is visible?  ')
      .attach('file', Buffer.from('image'), {
        filename: 'room.jpg',
        contentType: 'image/jpeg',
      })
      .expect(200, { response: 'Two armchairs' });
    expect(guard.canActivate).toHaveBeenCalledTimes(1);
    expect(answer).toHaveBeenCalledWith(
      expect.objectContaining({
        originalname: 'room.jpg',
        mimetype: 'image/jpeg',
      }),
      'What is visible?',
      [],
    );
  });

  it('accepts a file, question and JSON conversation history together', async () => {
    const history = [
      { role: 'user', content: 'Count the chairs' },
      { role: 'assistant', content: 'Two chairs' },
    ];
    await request(app.getHttpServer() as Server)
      .post('/llm/attachment-answer')
      .field('prompt', 'What is between them?')
      .field('history', JSON.stringify(history))
      .attach('file', Buffer.from('image'), 'room.png')
      .expect(200);
    expect(answer).toHaveBeenCalledWith(
      expect.anything(),
      'What is between them?',
      history,
    );
  });

  it('rejects a missing file and a blank question', async () => {
    await request(app.getHttpServer() as Server)
      .post('/llm/attachment-answer')
      .field('prompt', 'Question')
      .expect(400);
    await request(app.getHttpServer() as Server)
      .post('/llm/attachment-answer')
      .field('prompt', '   ')
      .attach('file', Buffer.from('image'), 'room.png')
      .expect(400);
    expect(answer).not.toHaveBeenCalled();
  });

  it('rejects oversized uploads and multiple files', async () => {
    await request(app.getHttpServer() as Server)
      .post('/llm/attachment-answer')
      .field('prompt', 'Question')
      .attach('file', Buffer.alloc(MAX_ATTACHMENT_BYTES + 1), 'large.png')
      .expect(413);
    await request(app.getHttpServer() as Server)
      .post('/llm/attachment-answer')
      .field('prompt', 'Question')
      .attach('file', Buffer.from('one'), 'one.png')
      .attach('file', Buffer.from('two'), 'two.png')
      .expect(400);
    expect(answer).not.toHaveBeenCalled();
  });

  it('does not process files rejected by the shared chat guard', async () => {
    guard.canActivate.mockImplementationOnce(() => {
      throw new HttpException('Anonymous chat limit reached', 429);
    });
    await request(app.getHttpServer() as Server)
      .post('/llm/attachment-answer')
      .field('prompt', 'Question')
      .attach('file', Buffer.from('image'), 'room.png')
      .expect(429);
    expect(answer).not.toHaveBeenCalled();
  });
});
