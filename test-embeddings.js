// Test script to verify Ollama embeddings work
const https = require('http');
const hostname = process.env.OLLAMA_HOST;

if (!hostname) {
  console.error('Set OLLAMA_HOST to the Ollama server hostname or IP address.');
  process.exit(1);
}

const testEmbeddings = async () => {
  const postData = JSON.stringify({
    model: 'mxbai-embed-large',
    prompt: 'What is a microservices architecture?'
  });

  const options = {
    hostname,
    port: 11434,
    path: '/api/embeddings',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(postData)
    }
  };

  return new Promise((resolve, reject) => {
    const req = https.request(options, (res) => {
      let data = '';

      console.log(`Status Code: ${res.statusCode}`);

      res.on('data', (chunk) => {
        data += chunk;
      });

      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          if (parsed.embedding) {
            console.log('✅ Embeddings API works!');
            console.log(`Embedding dimensions: ${parsed.embedding.length}`);
            console.log(`First 5 values: ${parsed.embedding.slice(0, 5)}`);
            resolve(parsed);
          } else {
            console.log('❌ Error:', data);
            reject(new Error(data));
          }
        } catch (err) {
          console.log('❌ Parse error:', err.message);
          console.log('Response:', data);
          reject(err);
        }
      });
    });

    req.on('error', (err) => {
      console.log('❌ Request failed:', err.message);
      reject(err);
    });

    req.write(postData);
    req.end();
  });
};

console.log('Testing Ollama embeddings...\n');
testEmbeddings().catch(err => {
  console.error('Test failed:', err.message);
  process.exit(1);
});
