import { ChatOllama, Ollama, OllamaEmbeddings } from '@langchain/ollama';
import { ChatOpenAI, OpenAIEmbeddings } from '@langchain/openai';
import { ModelTelemetry } from './model-telemetry';

export type TextProvider = 'ollama' | 'openai' | 'qwen';

interface ModelOptions {
  maxTokens?: number;
  timeout?: number;
  maxRetries?: number;
  temperature?: number;
  telemetryModality?: 'text' | 'image' | 'pdf';
}

export function resolveTextProvider(provider?: string): TextProvider {
  const resolved = provider || process.env.LLM_PROVIDER || 'ollama';
  if (resolved !== 'ollama' && resolved !== 'openai' && resolved !== 'qwen') {
    throw new Error(`Unsupported LLM provider: ${resolved}`);
  }
  if (resolved === 'openai' && !process.env.OPENAI_API_KEY) {
    throw new Error('OPENAI_API_KEY is required for the OpenAI provider');
  }
  if (resolved === 'qwen' && !process.env.QWEN_API_KEY) {
    throw new Error('QWEN_API_KEY is required for the Qwen provider');
  }
  return resolved;
}

export function llmProvider(): TextProvider {
  return resolveTextProvider();
}

function createOpenAIChatModel(
  provider: 'openai' | 'qwen',
  options: ModelOptions,
) {
  resolveTextProvider(provider);
  if (provider === 'qwen' && !process.env.QWEN_BASE_URL) {
    throw new Error('QWEN_BASE_URL is required for the Qwen chat provider');
  }
  const { telemetryModality, ...modelOptions } = options;
  const isQwen = provider === 'qwen';
  const model = isQwen
    ? process.env.QWEN_MODEL || 'qwen3-vl-8b-instruct'
    : process.env.OPENAI_MODEL || 'gpt-4o-mini';
  return new ChatOpenAI({
    model,
    apiKey: isQwen ? process.env.QWEN_API_KEY : process.env.OPENAI_API_KEY,
    ...(isQwen && process.env.QWEN_BASE_URL
      ? { configuration: { baseURL: process.env.QWEN_BASE_URL } }
      : {}),
    streamUsage: true,
    callbacks: [new ModelTelemetry(provider, model, telemetryModality)],
    ...modelOptions,
  });
}

export function createChatModel(
  provider: TextProvider = llmProvider(),
  options: ModelOptions = {},
) {
  if (provider !== 'ollama') {
    return createOpenAIChatModel(provider, options);
  }
  const model = process.env.OLLAMA_MODEL || 'mistral-nemo:latest';
  return new ChatOllama({
    baseUrl: process.env.OLLAMA_HOST || 'http://localhost:11434',
    model,
    temperature: options.temperature,
    numPredict: options.maxTokens,
    maxRetries: options.maxRetries,
    callbacks: [new ModelTelemetry(provider, model, options.telemetryModality)],
  });
}

export function createTextModel(
  provider: TextProvider = llmProvider(),
  options: ModelOptions = {},
) {
  if (provider !== 'ollama') {
    return createOpenAIChatModel(provider, options);
  }
  return new Ollama({
    baseUrl: process.env.OLLAMA_HOST || 'http://localhost:11434',
    model: process.env.OLLAMA_MODEL || 'mistral-nemo:latest',
    callbacks: [
      new ModelTelemetry(
        provider,
        process.env.OLLAMA_MODEL || 'mistral-nemo:latest',
        options.telemetryModality,
      ),
    ],
  });
}

export function createEmbeddings(
  provider: TextProvider = llmProvider(),
  options: Pick<ModelOptions, 'timeout' | 'maxRetries'> = {},
) {
  resolveTextProvider(provider);
  if (provider === 'qwen' && !process.env.QWEN_EMBEDDING_BASE_URL) {
    throw new Error('QWEN_EMBEDDING_BASE_URL is required for Qwen embeddings');
  }
  if (provider === 'openai' || provider === 'qwen') {
    const isQwen = provider === 'qwen';
    return new OpenAIEmbeddings({
      model: isQwen
        ? process.env.QWEN_EMBEDDING_MODEL || 'qwen3-embedding-0.6b'
        : process.env.OPENAI_EMBEDDING_MODEL || 'text-embedding-3-small',
      apiKey: isQwen ? process.env.QWEN_API_KEY : process.env.OPENAI_API_KEY,
      ...options,
      ...(isQwen && process.env.QWEN_EMBEDDING_BASE_URL
        ? {
            configuration: {
              baseURL: process.env.QWEN_EMBEDDING_BASE_URL,
            },
          }
        : {}),
    });
  }
  return new OllamaEmbeddings({
    model: process.env.OLLAMA_EMBEDDING_MODEL || 'mxbai-embed-large',
    baseUrl: process.env.OLLAMA_HOST || 'http://localhost:11434',
  });
}
