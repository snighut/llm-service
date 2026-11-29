const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');

test('RAG and ingestion clients authenticate to Qdrant', async (t) => {
  const keys = [];
  const server = createServer((req, res) => {
    if (req.url === '/collections') keys.push(req.headers['api-key']);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(req.url === '/'
      ? { title: 'qdrant - vector search engine', version: '1.16.2' }
      : { result: { collections: [] }, status: 'ok', time: 0 }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  process.env.QDRANT_URL = `http://127.0.0.1:${server.address().port}`;
  process.env.QDRANT_API_KEY = 'test-key';
  const { RagService } = require('../dist/src/llm/rag.service');
  const { IngestionProcessor } = require('../dist/src/ingestion/ingestion.processor');
  const rag = new RagService();
  const ingestion = new IngestionProcessor({}, {});
  await rag.qdrantClient.getCollections();
  await ingestion.qdrantClient.getCollections();
  assert.deepEqual(keys, ['test-key', 'test-key']);
});
