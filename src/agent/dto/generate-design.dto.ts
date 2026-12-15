import {
  IsString,
  IsOptional,
  IsBoolean,
  IsNumber,
  IsInt,
  Min,
  Max,
  MaxLength,
  MinLength,
  IsArray,
  ArrayMaxSize,
  IsIn,
  IsUUID,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class GenerateDesignOptionsDto {
  @ApiPropertyOptional({
    description: 'Whether to search and use existing design templates',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  useTemplates?: boolean = true;

  @ApiPropertyOptional({
    description: 'Enable web search for architecture patterns',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  enableWebSearch?: boolean = false;

  @ApiPropertyOptional({
    description:
      'Component ceiling; defaults to 14 for new designs or 20 when refining a source design',
    default: 14,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(40)
  maxComponents?: number;

  @ApiPropertyOptional({
    description: 'Maximum number of iterations for agent reasoning',
    default: 4,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(8)
  maxIterations?: number = 4;

  @ApiPropertyOptional({
    description: 'Enable RAG context grounding for design generation',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  enableRagContext?: boolean = false;

  @ApiPropertyOptional({
    description: 'Enable strict requirement-to-design validation loop',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  enableValidationLoop?: boolean = true;

  @ApiPropertyOptional({
    description: 'Minimum validator score required to stop refinement loop',
    default: 85,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  validationThreshold?: number = 85;

  @ApiPropertyOptional({
    description: 'Maximum Planner→Designer→Validator refinement retries',
    default: 1,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2)
  maxRefinementCycles?: number = 1;
}

export class DesignHistoryMessageDto {
  @IsIn(['user', 'assistant'])
  role!: 'user' | 'assistant';

  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  content!: string;
}

export class GenerateDesignDto {
  @ApiProperty({
    description: 'Natural language description of the system to design',
    example:
      'Design a microservices architecture for an e-commerce platform with payment processing',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  query: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(12)
  @ValidateNested({ each: true })
  @Type(() => DesignHistoryMessageDto)
  history?: DesignHistoryMessageDto[];

  @ApiPropertyOptional({
    description:
      'Source design to refine as a new draft, without overwriting it',
  })
  @IsOptional()
  @IsUUID()
  designId?: string;

  @ApiPropertyOptional({
    description: 'Options for design generation',
    type: GenerateDesignOptionsDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => GenerateDesignOptionsDto)
  options?: GenerateDesignOptionsDto;
}
