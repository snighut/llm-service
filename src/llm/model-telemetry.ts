import { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import type { LLMResult } from '@langchain/core/outputs';
import { performance } from 'node:perf_hooks';
import logger from '../logs/logger';
import type { TextProvider } from './provider';

type Modality = 'text' | 'image' | 'pdf';
type Run = { started: number; firstToken?: number };

function measuredUsage(result: LLMResult) {
  const usage: unknown = result.llmOutput?.tokenUsage;
  if (!usage || typeof usage !== 'object') return undefined;
  const input: unknown =
    'promptTokens' in usage ? usage.promptTokens : undefined;
  const output: unknown =
    'completionTokens' in usage ? usage.completionTokens : undefined;
  const total: unknown = 'totalTokens' in usage ? usage.totalTokens : undefined;
  if (
    typeof input !== 'number' ||
    typeof output !== 'number' ||
    typeof total !== 'number' ||
    ![input, output, total].every(
      (value) => Number.isSafeInteger(value) && value >= 0,
    ) ||
    total !== input + output
  ) {
    return undefined;
  }
  return { input_tokens: input, output_tokens: output, total_tokens: total };
}

function measuredFinishReason(result: LLMResult): string | undefined {
  const reason: unknown =
    result.generations[0]?.[0]?.generationInfo?.finish_reason;
  return typeof reason === 'string' &&
    [
      'stop',
      'length',
      'tool_calls',
      'function_call',
      'content_filter',
    ].includes(reason)
    ? reason
    : undefined;
}

export class ModelTelemetry extends BaseCallbackHandler {
  name = 'privacy-safe-model-usage';
  private readonly runs = new Map<string, Run>();

  constructor(
    private readonly provider: TextProvider,
    private readonly model: string,
    private readonly modality: Modality = 'text',
  ) {
    super();
  }

  private start(runId: string) {
    const now = performance.now();
    for (const [id, run] of this.runs) {
      if (now - run.started > 300_000 || this.runs.size >= 1024) {
        this.finish(id, 'incomplete');
      }
    }
    this.runs.set(runId, { started: now });
    logger.info('Model request started', {
      event: 'llm.request_started',
      request_id: runId,
      provider: this.provider,
      model: this.model,
      modality: this.modality,
    });
  }

  handleChatModelStart(_model: unknown, _messages: unknown, runId: string) {
    this.start(runId);
  }

  handleLLMStart(_model: unknown, _prompts: unknown, runId: string) {
    this.start(runId);
  }

  handleLLMNewToken(token: string, _indices: unknown, runId: string) {
    const run = this.runs.get(runId);
    if (run && token && run.firstToken === undefined) {
      run.firstToken = performance.now();
    }
  }

  handleLLMEnd(result: LLMResult, runId: string) {
    this.finish(
      runId,
      'success',
      measuredUsage(result),
      measuredFinishReason(result),
    );
  }

  handleLLMError(_error: unknown, runId: string) {
    this.finish(runId, 'error');
  }

  private finish(
    runId: string,
    outcome: 'success' | 'error' | 'incomplete',
    usage?: ReturnType<typeof measuredUsage>,
    finishReason?: string,
  ) {
    const run = this.runs.get(runId);
    if (!run) return;
    this.runs.delete(runId);
    const now = performance.now();
    logger.info('Model request finished', {
      event: 'llm.request_finished',
      request_id: runId,
      provider: this.provider,
      model: this.model,
      modality: this.modality,
      outcome,
      duration_ms: Math.round(now - run.started),
      ...(run.firstToken !== undefined
        ? { first_token_ms: Math.round(run.firstToken - run.started) }
        : {}),
      usage_reported: usage !== undefined,
      ...(finishReason ? { finish_reason: finishReason } : {}),
      ...usage,
      ...(usage && now > run.started
        ? {
            output_tokens_per_second:
              Math.round(
                (usage.output_tokens * 1000_000) / (now - run.started),
              ) / 1000,
          }
        : {}),
    });
  }
}
