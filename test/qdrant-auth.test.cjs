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

test('architecture index uses authenticated named-vector hybrid search and an isolated approved corpus', async (t) => {
    const requests = [];
    let dimensions = 2;
    const server = createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      requests.push({ path: req.url, method: req.method, key: req.headers['api-key'], body: body ? JSON.parse(body) : undefined });
      const collection = requests.find(request => request.method === 'PUT' && /^\/collections\/[^/]+$/.test(request.path))?.path.split('/').pop();
      let result = true;
      if (req.url === '/') result = { title: 'qdrant', version: '1.16.3' };
      else if (req.url === '/collections') result = { collections: collection ? [{ name: collection }] : [] };
      else if (req.method === 'GET') result = { config: { params: { vectors: { dense: { size: dimensions, distance: 'Cosine' } }, sparse_vectors: { lexical: { modifier: 'idf' } } } } };
      else if (req.url.endsWith('/points/query')) result = { points: [{ id: '00000000-0000-4000-8000-000000000001', score: 0.8, payload: { card_id: 'durable-publication' } }] };
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(req.url === '/' ? result : { result, status: 'ok', time: 0 }));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const { QdrantClient } = require('@qdrant/js-client-rest');
    const { QdrantKnowledgeStore, corpusChunks, CORPUS_VERSION } = require('../dist/src/llm/knowledge/architecture-knowledge');
    const client = new QdrantClient({ url: `http://127.0.0.1:${server.address().port}`, apiKey: 'synthetic-qdrant-canary', checkCompatibility: false });
    const store = new QdrantKnowledgeStore(client, 'qwen:synthetic-model');
    await store.prepare(2);
    const chunk = corpusChunks()[0];
    await store.upsert([chunk], [[1, 0]]);
    assert.deepEqual(await store.search([1, 0], 'durable outbox'), [{ cardId: 'durable-publication', score: 0.8 }]);
    const query = requests.find(request => request.path.endsWith('/points/query')).body;
    assert.deepEqual(query.query, { fusion: 'rrf' });
    assert.deepEqual(query.prefetch.map(item => item.using), ['dense', 'lexical']);
    for (const filter of [query.filter, ...query.prefetch.map(item => item.filter)]) {
      assert.ok(filter.must.some(condition => condition.key === 'scope' && condition.match.value === 'public-pattern'));
      assert.ok(filter.must.some(condition => condition.key === 'review' && condition.match.value === 'source-checked'));
      assert.ok(filter.must.some(condition => condition.key === 'corpus_version' && condition.match.value === CORPUS_VERSION));
    }
    assert.ok(requests.every(request => request.key === 'synthetic-qdrant-canary'));
    assert.ok(requests.every(request => !request.path.includes('/documents')));
    const upsert = requests.find(request => request.path.includes('/points?')).body.points[0];
    assert.deepEqual(Object.keys(upsert.vector).sort(), ['dense', 'lexical']);
    assert.equal(upsert.payload.parent_id, chunk.cardId);
    assert.ok(upsert.payload.source.url.startsWith('https://'));
    assert.notEqual(new QdrantKnowledgeStore(client, 'qwen:other-model').collectionName, store.collectionName);
    dimensions = 3;
    await assert.rejects(store.prepare(2), /configuration mismatch/);
});
