import { ChatOpenAI } from '@langchain/openai';
import { ChatOllama, Ollama } from '@langchain/ollama';
import { createChatModel, createTextModel, createEmbeddings } from './provider';

describe('chat model provider routing', () => {
  beforeEach(() => {
    jest.replaceProperty(process, 'env', {
      ...process.env,
      QWEN_API_KEY: 'synthetic-nonworking-key',
      QWEN_BASE_URL: 'http://127.0.0.1:9/v1',
      QWEN_MODEL: 'qwen3-vl-8b-instruct',
      OPENAI_API_KEY: 'synthetic-nonworking-cloud-key',
    });
  });
  afterEach(() => jest.restoreAllMocks());

  it('uses the OpenAI-compatible Qwen chat model and never the Ollama adapter', () => {
    const model = createChatModel('qwen');
    expect(model).toBeInstanceOf(ChatOpenAI);
    expect(model).toMatchObject({
      model: 'qwen3-vl-8b-instruct',
      clientConfig: { baseURL: 'http://127.0.0.1:9/v1' },
    });
  });

  it('fails closed rather than sending Qwen requests to the default cloud endpoint', () => {
    delete process.env.QWEN_BASE_URL;
    expect(() => createChatModel('qwen')).toThrow('QWEN_BASE_URL is required');
    process.env.QWEN_BASE_URL = 'http://127.0.0.1:9/v1';
    delete process.env.QWEN_API_KEY;
    expect(() => createChatModel('qwen')).toThrow('QWEN_API_KEY is required');
  });

  it('selects local embeddings independently of the generation provider and fails closed on a missing endpoint', () => {
    process.env.LLM_PROVIDER = 'openai';
    process.env.QWEN_EMBEDDING_BASE_URL = 'http://127.0.0.1:9/v1';
    expect(createEmbeddings('qwen')).toMatchObject({
      model: 'qwen3-embedding-0.6b',
      clientConfig: { baseURL: 'http://127.0.0.1:9/v1' },
    });
    delete process.env.QWEN_EMBEDDING_BASE_URL;
    expect(() => createEmbeddings('qwen')).toThrow(
      'QWEN_EMBEDDING_BASE_URL is required',
    );
  });

  it('preserves legacy completion behavior while exposing a tool-capable Ollama chat factory', () => {
    expect(createTextModel('ollama')).toBeInstanceOf(Ollama);
    expect(createChatModel('ollama')).toBeInstanceOf(ChatOllama);
  });
});
