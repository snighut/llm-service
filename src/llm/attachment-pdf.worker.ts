import { parentPort, workerData } from 'node:worker_threads';
import { dirname, join, sep } from 'node:path';
import type { Canvas } from '@napi-rs/canvas';
import type { NodeCanvasFactory } from 'pdfjs-dist/types/src/display/node_utils';
import { MAX_ATTACHMENT_PAGES } from './attachment.constants';

async function renderPdf() {
  const buffer: unknown = workerData;
  if (!(buffer instanceof Uint8Array)) throw new Error('Invalid PDF input');
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const packageRoot = dirname(require.resolve('pdfjs-dist/package.json'));
  const task = getDocument({
    data: new Uint8Array(buffer),
    isEvalSupported: false,
    useSystemFonts: true,
    maxImageSize: 20_000_000,
    standardFontDataUrl: join(packageRoot, 'standard_fonts') + sep,
    cMapUrl: join(packageRoot, 'cmaps') + sep,
    cMapPacked: true,
    wasmUrl: join(packageRoot, 'wasm') + sep,
  });
  try {
    const document = await task.promise;
    if (document.numPages > MAX_ATTACHMENT_PAGES) {
      parentPort?.postMessage({
        error:
          'PDFs must contain at most 4 pages. Split the document before uploading.',
      });
      return;
    }
    const images: Buffer[] = [];
    const factory = document.canvasFactory as NodeCanvasFactory;
    for (let number = 1; number <= document.numPages; number += 1) {
      const page = await document.getPage(number);
      const original = page.getViewport({ scale: 1 });
      if (
        !Number.isFinite(original.width) ||
        !Number.isFinite(original.height) ||
        original.width <= 0 ||
        original.height <= 0
      ) {
        throw new Error('Invalid PDF page dimensions');
      }
      const viewport = page.getViewport({
        scale:
          (document.numPages >= 3 ? 896 : 1280) /
          Math.max(original.width, original.height),
      });
      const surface = factory.create(
        Math.max(1, Math.ceil(viewport.width)),
        Math.max(1, Math.ceil(viewport.height)),
      );
      // PDF.js leaves the native context untyped and declares its canvas as void.
      const context = surface.context as CanvasRenderingContext2D & {
        canvas: Canvas;
      };
      try {
        await page.render({
          canvas: null,
          canvasContext: context,
          viewport,
        }).promise;
        images.push(await context.canvas.encode('png'));
      } finally {
        factory.destroy(surface);
        page.cleanup();
      }
    }
    parentPort?.postMessage({ images, pages: document.numPages });
  } finally {
    await task.destroy();
  }
}

void renderPdf().catch((error: unknown) => {
  console.warn(
    'PDF attachment rendering failed',
    error instanceof Error ? error.message : 'Unknown error',
  );
  parentPort?.postMessage({
    error: 'The PDF is invalid, password-protected, or cannot be rendered',
  });
});
