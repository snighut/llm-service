import {
  Controller,
  Get,
  Post,
  Body,
  Res,
  HttpStatus,
  Header,
  Query,
  UseGuards,
  HttpCode,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  ApiBody,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { LlmService } from './llm.service';
import { TextProvider } from './provider';
import { Logger } from '@nestjs/common';
import { AnonymousLlmRateLimitGuard } from './anonymous-llm-rate-limit.guard';
import { ChatStreamDto } from './dto/chat-request.dto';
import { prepareChatHistory } from './chat-history';

@ApiTags('llm')
@Controller('llm')
export class LlmController {
  private readonly logger = new Logger(LlmController.name);

  constructor(private readonly llmService: LlmService) {}

  @Get('health')
  @ApiOperation({ summary: 'Health check endpoint' })
  @ApiResponse({ status: 200, description: 'Service is healthy' })
  health(@Res() res: Response) {
    return res.status(HttpStatus.OK).json({ status: 'ok' });
  }

  @Post('stream')
  @HttpCode(200)
  @UseGuards(AnonymousLlmRateLimitGuard)
  @ApiOperation({
    summary: 'Stream a response with bounded conversation history',
  })
  async streamConversation(@Body() dto: ChatStreamDto, @Res() res: Response) {
    const context = prepareChatHistory(dto.prompt, dto.history);
    const stream = await this.llmService.streamTokens(
      dto.prompt,
      dto.provider,
      context.history,
    );
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('X-Chat-History-Dropped', context.droppedMessages);
    stream.once('error', (error: Error) => {
      this.logger.error('Conversation stream failed');
      res.destroy(error);
    });
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }

  @Post('validate')
  @ApiOperation({ summary: 'Validate prompt before sending to LLM' })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', example: 'Explain microservices' },
      },
    },
  })
  @ApiResponse({ status: 200, description: 'Prompt is valid' })
  @ApiResponse({ status: 400, description: 'Invalid or too long prompt' })
  validate(@Body('prompt') prompt: string, @Res() res: Response) {
    this.logger.log('Prompt validation requested');
    if (!prompt || typeof prompt !== 'string' || prompt.length > 2048) {
      return res
        .status(HttpStatus.BAD_REQUEST)
        .json({ valid: false, reason: 'Invalid or too long prompt' });
    }
    return res.json({ valid: true });
  }

  @Get('stream') // GET is more reliable for mobile carriers
  @UseGuards(AnonymousLlmRateLimitGuard)
  @ApiOperation({
    summary: 'Stream LLM response via SSE',
    description: 'Returns text/event-stream output for the provided prompt.',
  })
  @ApiQuery({
    name: 'prompt',
    required: true,
    type: String,
    example: 'What is event-driven architecture?',
  })
  @ApiResponse({ status: 200, description: 'Streaming response' })
  @ApiResponse({ status: 400, description: 'Prompt required' })
  @Header('Content-Type', 'text/event-stream')
  @Header('Cache-Control', 'no-cache, no-transform') // no-transform tells Cloudflare not to buffer
  @Header('Connection', 'keep-alive') // Explicitly for Safari
  @Header('X-Accel-Buffering', 'no') // Disables Nginx/proxy buffering
  async stream(
    @Query('prompt') prompt: string,
    @Query('provider') provider: TextProvider | undefined,
    @Res() res: Response,
  ) {
    this.logger.log('Chat streaming requested');
    // 1. Force remove headers that cause instant HTTP/2 protocol errors in Safari/Chrome
    res.removeHeader('Connection');
    res.removeHeader('Transfer-Encoding');
    res.removeHeader('Upgrade');

    if (!prompt) {
      return res
        .status(HttpStatus.BAD_REQUEST)
        .json({ error: 'Prompt required' });
    }

    try {
      // 2. Flush headers IMMEDIATELY so the radio stays open
      res.flushHeaders();

      // 3. Start the LLM stream
      const stream = await this.llmService.streamTokens(prompt, provider);

      // 4. Pipe the data
      stream.pipe(res);

      // 5. CRITICAL: Cleanup if the user closes the tab or the mobile carrier drops the signal
      res.on('close', () => {
        stream.destroy();
      });
    } catch {
      const message = 'Inference request failed';

      // Only send error if headers haven't been sent yet
      if (!res.headersSent) {
        res
          .status(HttpStatus.INTERNAL_SERVER_ERROR)
          .json({ error: 'LLM node error', details: message });
      }
    }
  }

  @Post('completion')
  @UseGuards(AnonymousLlmRateLimitGuard)
  @ApiOperation({ summary: 'Get non-streaming LLM completion' })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', example: 'What is artificial intelligence?' },
      },
    },
  })
  @ApiResponse({ status: 200, description: 'LLM completion response' })
  @ApiResponse({ status: 400, description: 'Prompt required' })
  @ApiResponse({ status: 500, description: 'LLM node error' })
  async completion(@Body('prompt') prompt: string, @Res() res: Response) {
    this.logger.log('Chat completion requested');
    if (!prompt)
      return res
        .status(HttpStatus.BAD_REQUEST)
        .json({ error: 'Prompt required' });
    try {
      const result: unknown = await this.llmService.completion(prompt);
      res.json(result);
    } catch {
      const message = 'Inference request failed';
      res
        .status(HttpStatus.INTERNAL_SERVER_ERROR)
        .json({ error: 'LLM node error', details: message });
    }
  }
}
