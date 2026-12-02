const { test } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { AttachmentRendererService } = require('../dist/src/llm/attachment-renderer.service.js');
const { createPdf } = require('./helpers/attachment-fixtures.cjs');

const renderer = new AttachmentRendererService();

test('normalizes images and rejects spoofed, malformed and oversized inputs', async () => {
  const jpeg = await sharp({
    create: { width: 1800, height: 900, channels: 3, background: '#ff0000' },
  }).jpeg().toBuffer();
  const result = await renderer.render({ buffer: jpeg, mimetype: 'image/jpeg' });
  const metadata = await sharp(result.images[0]).metadata();
  assert.equal(metadata.format, 'png');
  assert.equal(metadata.width, 1536);
  assert.equal(metadata.height, 768);
  await assert.rejects(renderer.render({ buffer: jpeg, mimetype: 'image/png' }), { status: 400 });
  await assert.rejects(renderer.render({ buffer: Buffer.from('not an image'), mimetype: 'image/png' }), { status: 400 });
  await assert.rejects(renderer.render({ buffer: Buffer.alloc(10 * 1024 * 1024 + 1), mimetype: 'image/png' }), { status: 400 });
  await assert.rejects(renderer.render({ buffer: jpeg, mimetype: 'text/plain' }), { status: 400 });
});

test('renders all four PDF pages in a bounded worker', async () => {
  const result = await renderer.render({ buffer: createPdf(4), mimetype: 'application/pdf' });
  assert.equal(result.pages, 4);
  assert.equal(result.images.length, 4);
  for (const image of result.images) {
    const metadata = await sharp(image).metadata();
    assert.equal(metadata.format, 'png');
    assert.ok(Math.max(metadata.width, metadata.height) <= 896);
    const stats = await sharp(image).stats();
    assert.ok(stats.channels[2].min < 128, 'PDF text must render, not just the blue shape');
  }
});

test('rejects five-page and malformed PDFs rather than truncating', async () => {
  await assert.rejects(
    renderer.render({ buffer: createPdf(5), mimetype: 'application/pdf' }),
    /at most 4 pages/,
  );
  await assert.rejects(
    renderer.render({ buffer: Buffer.from('%PDF-1.4\nbroken'), mimetype: 'application/pdf' }),
    { status: 400 },
  );
});
