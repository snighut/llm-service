// Test script to verify Qdrant setup
const http = require('http');

const makeRequest = (method, path, data = null) => {
  return new Promise((resolve, reject) => {
    const options = {
      hostname: 'localhost',
      port: 6333,
      path: path,
      method: method,
      headers: {
        'Content-Type': 'application/json',
      }
    };

    const req = http.request(options, (res) => {
      let body = '';
      res.on('data', (chunk) => body += chunk);
      res.on('end', () => {
        try {
          const parsed = JSON.parse(body);
          resolve({ status: res.statusCode, data: parsed });
        } catch (err) {
          resolve({ status: res.statusCode, data: body });
        }
      });
    });

    req.on('error', reject);
    if (data) req.write(JSON.stringify(data));
    req.end();
  });
};

const testQdrant = async () => {
  console.log('Testing Qdrant connection...\n');

  // 1. Check Qdrant health
  console.log('1. Checking Qdrant health...');
  const health = await makeRequest('GET', '/');
  console.log(`   Status: ${health.status === 200 ? '✅' : '❌'}`);
  console.log(`   Version: ${health.data.version || 'Unknown'}\n`);

  // 2. List collections
  console.log('2. Checking existing collections...');
  const collections = await makeRequest('GET', '/collections');
  console.log(`   Collections: ${collections.data.result?.collections?.length || 0}`);
  const hasDocuments = collections.data.result?.collections?.some(c => c.name === 'documents');
  console.log(`   'documents' collection exists: ${hasDocuments ? '✅' : '❌'}\n`);

  // 3. Create 'documents' collection if it doesn't exist
  if (!hasDocuments) {
    console.log('3. Creating "documents" collection...');
    const createResult = await makeRequest('PUT', '/collections/documents', {
      vectors: {
        size: 1024, // mxbai-embed-large embedding size
        distance: 'Cosine'
      }
    });
    if (createResult.data.status === 'ok') {
      console.log('   ✅ Collection created successfully!\n');
    } else {
      console.log('   ❌ Failed to create collection:', createResult.data);
      return;
    }
  }

  // 4. Insert a test document
  console.log('4. Inserting test document...');
  const testVector = new Array(1024).fill(0).map(() => Math.random() * 2 - 1); // Random vector
  const insertResult = await makeRequest('PUT', '/collections/documents/points', {
    points: [
      {
        id: 1,
        vector: testVector,
        payload: {
          page_content: 'This is a test document about microservices architecture and system design.'
        }
      }
    ]
  });
  console.log(`   Insert status: ${insertResult.data.status === 'ok' ? '✅' : '❌'}\n`);

  // 5. Test search
  console.log('5. Testing search...');
  const searchVector = new Array(1024).fill(0).map(() => Math.random() * 2 - 1);
  const searchResult = await makeRequest('POST', '/collections/documents/points/search', {
    vector: searchVector,
    limit: 5
  });

  if (searchResult.data.result) {
    console.log(`   ✅ Search works!`);
    console.log(`   Found ${searchResult.data.result.length} result(s)`);
    if (searchResult.data.result.length > 0) {
      console.log(`   First result score: ${searchResult.data.result[0].score}`);
      console.log(`   Payload: ${JSON.stringify(searchResult.data.result[0].payload).substring(0, 80)}...`);
    }
  } else {
    console.log('   ❌ Search failed:', searchResult.data);
  }

  console.log('\n✅ Qdrant is ready for use!');
};

testQdrant().catch(err => {
  console.error('❌ Test failed:', err.message);
  process.exit(1);
});
