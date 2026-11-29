import { Ollama, OllamaEmbeddings } from '@langchain/ollama';
import { ChatOpenAI, OpenAIEmbeddings } from '@langchain/openai';

export function llmProvider(): 'ollama' | 'openai' {
  const provider = process.env.LLM_PROVIDER || 'ollama';
  if (provider !== 'ollama' && provider !== 'openai') {
    throw new Error(`Unsupported LLM_PROVIDER: ${provider}`);
  }
  if (provider === 'openai' && !process.env.OPENAI_API_KEY) {
    throw new Error('OPENAI_API_KEY is required for the OpenAI provider');
  }
  return provider;
}

export function createTextModel() {
  if (llmProvider() === 'openai') {
    return new ChatOpenAI({
      model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
      apiKey: process.env.OPENAI_API_KEY,
    });
  }
  return new Ollama({
    baseUrl: process.env.OLLAMA_HOST || 'http://localhost:11434',
    model: process.env.OLLAMA_MODEL || 'mistral-nemo:latest',
  });
}

export function createEmbeddings() {
  if (llmProvider() === 'openai') {
    return new OpenAIEmbeddings({
      model: process.env.OPENAI_EMBEDDING_MODEL || 'text-embedding-3-small',
      apiKey: process.env.OPENAI_API_KEY,
    });
  }
  return new OllamaEmbeddings({
    model: process.env.OLLAMA_EMBEDDING_MODEL || 'mxbai-embed-large',
    baseUrl: process.env.OLLAMA_HOST || 'http://localhost:11434',
  });
}
