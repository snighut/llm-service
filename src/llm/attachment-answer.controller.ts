import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  Headers,
  Res,
  Logger,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AnonymousLlmRateLimitGuard } from './anonymous-llm-rate-limit.guard';
import { AttachmentAnswerService } from './attachment-answer.service';
import { MAX_ATTACHMENT_BYTES } from './attachment.constants';
import { AttachmentAnswerDto } from './dto/attachment-answer.dto';
import type { Response } from 'express';
import { startChatProgress } from './chat-progress';

@ApiTags('llm')
@Controller('llm')
export class AttachmentAnswerController {
  private readonly logger = new Logger(AttachmentAnswerController.name);
  constructor(private readonly attachments: AttachmentAnswerService) {}

  @Post('attachment-answer')
  @HttpCode(200)
  @UseGuards(AnonymousLlmRateLimitGuard)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: MAX_ATTACHMENT_BYTES,
        files: 1,
        fields: 2,
        fieldSize: 32_000,
        parts: 4,
      },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Answer a question about an image or PDF with local Qwen',
    description:
      'One PNG, JPEG, WebP or PDF up to 10 MiB. PDFs may contain at most four pages. ' +
      'Files are processed in memory and are not indexed in the knowledge base.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'prompt'],
      properties: {
        file: { type: 'string', format: 'binary' },
        prompt: { type: 'string', maxLength: 2000 },
        history: {
          type: 'string',
          description: 'JSON array of previous user/assistant exchanges',
        },
      },
    },
  })
  @ApiResponse({ status: 200, description: 'Answer and attachment metadata' })
  @ApiResponse({ status: 400, description: 'Invalid attachment or question' })
  @ApiResponse({ status: 413, description: 'File exceeds 10 MiB' })
  @ApiResponse({ status: 429, description: 'Anonymous chat limit reached' })
  async answer(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() dto: AttachmentAnswerDto,
    @Headers('accept') accept: string | undefined,
    @Res() res: Response,
  ) {
    if (!file) throw new BadRequestException('Choose an image or PDF');
    if (accept?.includes('text/event-stream')) {
      const progress = startChatProgress(res);
      let retrieving = false;
      try {
        const answer = await this.attachments.answer(
          file,
          dto.prompt,
          dto.history,
          {
            signal: progress.signal,
            onStatus: (phase) => {
              retrieving = phase === 'retrieving';
              progress.status(phase);
            },
          },
        );
        progress.complete(answer.response);
      } catch {
        if (progress.signal.aborted) return;
        this.logger.warn('Grounded attachment chat failed');
        progress.fail(
          retrieving ? 'retrieval_unavailable' : 'attachment_failed',
        );
      }
      return;
    }
    return res.json(
      await this.attachments.answer(file, dto.prompt, dto.history),
    );
  }
}
