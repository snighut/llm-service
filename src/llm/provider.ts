import { Ollama, OllamaEmbeddings } from '@langchain/ollama';
import { ChatOpenAI, OpenAIEmbeddings } from '@langchain/openai';

export type TextProvider = 'ollama' | 'openai' | 'qwen';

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

export function createTextModel(
  provider: TextProvider = llmProvider(),
  options: { maxTokens?: number; timeout?: number; maxRetries?: number } = {},
) {
  if (provider === 'openai' || provider === 'qwen') {
    const isQwen = provider === 'qwen';
    return new ChatOpenAI({
      model: isQwen
        ? process.env.QWEN_MODEL || 'qwen2.5-7b-instruct'
        : process.env.OPENAI_MODEL || 'gpt-4o-mini',
      apiKey: isQwen ? process.env.QWEN_API_KEY : process.env.OPENAI_API_KEY,
      ...(isQwen && process.env.QWEN_BASE_URL
        ? { configuration: { baseURL: process.env.QWEN_BASE_URL } }
        : {}),
      ...options,
    });
  }
  return new Ollama({
    baseUrl: process.env.OLLAMA_HOST || 'http://localhost:11434',
    model: process.env.OLLAMA_MODEL || 'mistral-nemo:latest',
  });
}

export function createEmbeddings() {
  const provider = llmProvider();
  if (provider === 'openai' || provider === 'qwen') {
    const isQwen = provider === 'qwen';
    return new OpenAIEmbeddings({
      model: isQwen
        ? process.env.QWEN_EMBEDDING_MODEL || 'qwen3-embedding-0.6b'
        : process.env.OPENAI_EMBEDDING_MODEL || 'text-embedding-3-small',
      apiKey: isQwen ? process.env.QWEN_API_KEY : process.env.OPENAI_API_KEY,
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
