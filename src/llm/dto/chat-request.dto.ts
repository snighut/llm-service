import { BadRequestException } from '@nestjs/common';
import { plainToInstance, Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { MAX_CHAT_HISTORY_MESSAGES } from '../chat-history';
import { MAX_ATTACHMENT_PROMPT_LENGTH } from '../attachment.constants';

class ChatHistoryMessageDto {
  @IsIn(['user', 'assistant'])
  role: 'user' | 'assistant';

  @IsString()
  @Matches(/\S/)
  @MaxLength(6000)
  content: string;
}

export class ChatRequestDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @Matches(/\S/, { message: 'A question is required' })
  @MaxLength(MAX_ATTACHMENT_PROMPT_LENGTH)
  prompt: string;

  @Transform(({ value }: { value: unknown }) => {
    let parsed: unknown = value;
    if (typeof value === 'string') {
      try {
        parsed = JSON.parse(value);
      } catch {
        throw new BadRequestException('History must be a valid JSON array.');
      }
    }
    return Array.isArray(parsed)
      ? plainToInstance(ChatHistoryMessageDto, parsed)
      : parsed;
  })
  @IsArray()
  @ArrayMaxSize(MAX_CHAT_HISTORY_MESSAGES)
  @ValidateNested({ each: true })
  history: ChatHistoryMessageDto[] = [];
}

export class ChatStreamDto extends ChatRequestDto {
  @IsOptional()
  @IsIn(['qwen', 'openai'])
  provider?: 'qwen' | 'openai';
}
