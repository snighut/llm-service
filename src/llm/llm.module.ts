import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { LlmService } from './llm.service';
import { LlmController } from './llm.controller';
import { RagService } from './rag.service';
import { LlmV2Controller } from './llm.v2.controller';
import { LlmV2Service } from './llm.v2.service';
import { LoggerService } from '../logs/logger.service';
import { AuthModule } from '../auth/auth.module';
import { AnonymousLlmRateLimitGuard } from './anonymous-llm-rate-limit.guard';
import { AttachmentAnswerController } from './attachment-answer.controller';
import { AttachmentAnswerService } from './attachment-answer.service';
import { AttachmentRendererService } from './attachment-renderer.service';

@Module({
  imports: [HttpModule, AuthModule],
  providers: [
    LlmService,
    LlmV2Service,
    RagService,
    LoggerService,
    AnonymousLlmRateLimitGuard,
    AttachmentAnswerService,
    AttachmentRendererService,
  ],
  controllers: [LlmController, LlmV2Controller, AttachmentAnswerController],
  exports: [RagService],
})
export class LlmModule {}
