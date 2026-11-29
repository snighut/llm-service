require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');

test('experimental OpenAI provider handles chat and embeddings', async (t) => {
  const calls = [];
  const bodies = [];
  const server = createServer(async (req, res) => {
    let data = '';
    for await (const chunk of req) data += chunk;
    const body = JSON.parse(data);
    bodies.push(body);
    calls.push({ path: req.url, authorization: req.headers.authorization, model: body.model });
    if (req.url === '/v1/embeddings') {
      res.setHeader('content-type', 'application/json');
      const embedding = body.encoding_format === 'base64'
        ? Buffer.from(new Float32Array([0.5, 0.25]).buffer).toString('base64')
        : [0.5, 0.25];
      res.end(JSON.stringify({ data: [{ object: 'embedding', index: 0, embedding }], model: body.model, usage: { prompt_tokens: 1, total_tokens: 1 } }));
    } else if (req.url === '/v1/chat/completions') {
      if (body.stream) {
        res.setHeader('content-type', 'text/event-stream');
        res.end(`data: ${JSON.stringify({ id: 'test', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta: { role: 'assistant', content: 'hello' }, finish_reason: null }] })}\n\ndata: [DONE]\n\n`);
      } else {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ id: 'test', object: 'chat.completion', created: 1, model: body.model, choices: [{ index: 0, message: { role: 'assistant', content: 'hello' }, finish_reason: 'stop' }] }));
      }
    } else {
      res.statusCode = 404;
      res.end('{}');
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  process.env.LLM_PROVIDER = 'openai';
  process.env.OPENAI_API_KEY = 'test-key';
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
  const { createTextModel, createEmbeddings, llmProvider } = require('../dist/src/llm/provider');
  const { LlmService } = require('../dist/src/llm/llm.service');
  const { IngestionProcessor } = require('../dist/src/ingestion/ingestion.processor');
  assert.deepEqual(await createEmbeddings().embedQuery('sample'), [0.5, 0.25]);
  assert.equal((await createTextModel().invoke('sample')).content, 'hello');
  const stream = await new LlmService({}).streamTokens('sample');
  let output = '';
  for await (const chunk of stream) output += chunk;
  assert.equal(output, 'data: hello\n\ndata: [DONE]\n\n');
  assert.deepEqual(calls, [
    { path: '/v1/embeddings', authorization: 'Bearer test-key', model: 'text-embedding-3-small' },
    { path: '/v1/chat/completions', authorization: 'Bearer test-key', model: 'gpt-4o-mini' },
    { path: '/v1/chat/completions', authorization: 'Bearer test-key', model: 'gpt-4o-mini' },
  ]);
  process.env.OPENAI_EMBEDDING_MODEL = 'text-embedding-3-small';
  delete process.env.INGESTION_EMBEDDING_PROVIDER;
  const defaultIngestion = new IngestionProcessor({}, {});
  await defaultIngestion.embeddings.embedQuery('sample');
  assert.equal(bodies.at(-1).model, 'text-embedding-3-small');
  assert.equal(bodies.at(-1).dimensions, undefined);

  process.env.INGESTION_EMBEDDING_PROVIDER = 'openai';
  const overriddenIngestion = new IngestionProcessor({}, {});
  await overriddenIngestion.embeddings.embedQuery('sample');
  assert.equal(bodies.at(-1).model, 'text-embedding-3-large');
  assert.equal(bodies.at(-1).dimensions, 1024);
  delete process.env.INGESTION_EMBEDDING_PROVIDER;
  delete process.env.OPENAI_API_KEY;
  assert.throws(() => llmProvider(), /OPENAI_API_KEY/);
  process.env.LLM_PROVIDER = 'unknown';
  assert.throws(() => llmProvider(), /Unsupported LLM_PROVIDER/);
});
