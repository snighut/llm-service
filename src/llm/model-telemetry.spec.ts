import type { LLMResult } from '@langchain/core/outputs';
import logger from '../logs/logger';
import { ModelTelemetry } from './model-telemetry';

jest.mock('../logs/logger', () => ({
  __esModule: true,
  default: { info: jest.fn() },
}));

describe('privacy-safe model usage', () => {
  beforeEach(() => jest.clearAllMocks());

  it('records measured usage and timing without prompts, responses or SDK fields', () => {
    const telemetry = new ModelTelemetry('qwen', 'qwen3-vl-8b-instruct', 'pdf');
    telemetry.handleChatModelStart(
      { apiKey: 'PRIVATE_CREDENTIAL_CANARY' },
      ['PRIVATE_PROMPT_CANARY'],
      'synthetic-request',
    );
    telemetry.handleLLMNewToken(
      'PRIVATE_RESPONSE_CANARY',
      {},
      'synthetic-request',
    );
    telemetry.handleLLMEnd(
      {
        generations: [[{ text: 'PRIVATE_RESPONSE_CANARY' }]],
        llmOutput: {
          tokenUsage: {
            promptTokens: 450,
            completionTokens: 25,
            totalTokens: 475,
          },
          privatePayload: 'PRIVATE_SDK_CANARY',
        },
      },
      'synthetic-request',
    );
    expect(logger.info).toHaveBeenLastCalledWith(
      'Model request finished',
      expect.objectContaining({
        request_id: 'synthetic-request',
        modality: 'pdf',
        outcome: 'success',
        usage_reported: true,
        input_tokens: 450,
        output_tokens: 25,
        total_tokens: 475,
      }),
    );
    const finished: unknown = jest.mocked(logger.info).mock.calls[1][1];
    expect(finished).toHaveProperty('duration_ms', expect.any(Number));
    expect(finished).toHaveProperty('first_token_ms', expect.any(Number));
    expect(JSON.stringify(jest.mocked(logger.info).mock.calls)).not.toContain(
      'PRIVATE_',
    );
  });

  it.each([
    ['length', 'length'],
    ['tool_calls', 'tool_calls'],
    ['PRIVATE_UNTRUSTED_FINISH_REASON', undefined],
  ])(
    'allowlists finish reason %s without logging provider content',
    (reason, expected) => {
      const telemetry = new ModelTelemetry('qwen', 'qwen3-vl-8b-instruct');
      telemetry.handleChatModelStart({}, [], 'run');
      telemetry.handleLLMEnd(
        {
          generations: [
            [
              {
                text: 'PRIVATE_RESPONSE_CANARY',
                generationInfo: { finish_reason: reason },
              },
            ],
          ],
        },
        'run',
      );
      const fields = jest.mocked(logger.info).mock.calls[1][1];
      if (expected) expect(fields).toHaveProperty('finish_reason', expected);
      else expect(fields).not.toHaveProperty('finish_reason');
      expect(JSON.stringify(jest.mocked(logger.info).mock.calls)).not.toContain(
        'PRIVATE_',
      );
    },
  );

  it.each([
    undefined,
    {
      estimatedTokenUsage: {
        promptTokens: 7,
        completionTokens: 3,
        totalTokens: 10,
      },
    },
    { tokenUsage: { promptTokens: 7, completionTokens: 3, totalTokens: 99 } },
    { tokenUsage: { promptTokens: -1, completionTokens: 3, totalTokens: 2 } },
  ])(
    'does not present missing, estimated or malformed usage as measured',
    (llmOutput) => {
      const telemetry = new ModelTelemetry('qwen', 'qwen3-vl-8b-instruct');
      telemetry.handleChatModelStart({}, [], 'run');
      telemetry.handleLLMEnd(
        { generations: [], llmOutput } as LLMResult,
        'run',
      );
      const fields = jest.mocked(logger.info).mock.calls[1][1];
      expect(fields).toMatchObject({ usage_reported: false });
      expect(fields).not.toHaveProperty('total_tokens');
    },
  );

  it('separates concurrent runs, logs sanitized failure and emits each finish once', () => {
    const telemetry = new ModelTelemetry('qwen', 'qwen3-vl-8b-instruct');
    telemetry.handleChatModelStart({}, [], 'first');
    telemetry.handleChatModelStart({}, [], 'second');
    telemetry.handleLLMError(new Error('PRIVATE_ERROR_CANARY'), 'first');
    telemetry.handleLLMError(new Error('PRIVATE_ERROR_CANARY'), 'first');
    telemetry.handleLLMEnd(
      {
        generations: [],
        llmOutput: {
          tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        },
      },
      'second',
    );
    const events = jest.mocked(logger.info).mock.calls.map((call) => call[1]);
    expect(
      events.filter((event) => event?.event === 'llm.request_finished'),
    ).toHaveLength(2);
    expect(events[2]).toMatchObject({ request_id: 'first', outcome: 'error' });
    expect(events[3]).toMatchObject({
      request_id: 'second',
      outcome: 'success',
      usage_reported: true,
      total_tokens: 0,
    });
    expect(JSON.stringify(events)).not.toContain('PRIVATE_ERROR_CANARY');
  });
});
