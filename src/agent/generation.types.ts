import type { DesignResultDto } from './dto/design-result.dto';

export type GenerationPhase =
  | 'preparing'
  | 'planning'
  | 'designing'
  | 'validating'
  | 'refining'
  | 'saving';

export interface GenerationProgress {
  phase: GenerationPhase;
  runId?: string;
  attempt?: number;
  totalAttempts?: number;
  score?: number;
}

export interface GenerationDraft {
  designId: string;
  name: string;
  componentsCount: number;
  connectionsCount: number;
}

export interface GenerationRuntime {
  signal?: AbortSignal;
  onProgress?: (progress: GenerationProgress) => void;
  onDraft?: (draft: GenerationDraft) => void;
}

export interface DesignToolRuntime {
  signal?: AbortSignal;
  userId?: string;
  runId?: string;
  targetDesignId?: string;
  maxComponents?: number;
  repairOnly?: boolean;
  trackWrite?: (write: Promise<unknown>) => void;
  onMutation?: (
    draft: GenerationDraft & { operation: 'create' | 'update' },
  ) => void;
}

export type GenerationStreamEvent =
  | { event: 'progress'; data: GenerationProgress }
  | { event: 'draft'; data: GenerationDraft }
  | { event: 'complete'; data: DesignResultDto }
  | {
      event: 'error';
      data: {
        code: 'generation_failed' | 'generation_cancelled';
        message: string;
        designId?: string;
      };
    };
