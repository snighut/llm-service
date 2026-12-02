import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import sharp from 'sharp';
import {
  ATTACHMENT_MIME_TYPES,
  MAX_ATTACHMENT_BYTES,
} from './attachment.constants';

export interface RenderedAttachment {
  images: Buffer[];
  pages: number;
}

@Injectable()
export class AttachmentRendererService {
  private readonly logger = new Logger(AttachmentRendererService.name);

  async render(file: Express.Multer.File): Promise<RenderedAttachment> {
    if (!file.buffer?.length || file.buffer.length > MAX_ATTACHMENT_BYTES) {
      throw new BadRequestException('Choose a non-empty file up to 10 MiB');
    }
    if (!ATTACHMENT_MIME_TYPES.some((type) => type === file.mimetype)) {
      throw new BadRequestException('Choose a PNG, JPEG, WebP image or PDF');
    }
    if (file.mimetype === 'application/pdf') {
      return this.renderPdf(file.buffer);
    }
    try {
      const image = sharp(file.buffer, {
        limitInputPixels: 20_000_000,
        failOn: 'warning',
      });
      const metadata = await image.metadata();
      const expectedFormat = file.mimetype.slice('image/'.length);
      if (metadata.format !== expectedFormat || (metadata.pages ?? 1) !== 1) {
        throw new BadRequestException(
          'The image must match its file type and must not be animated',
        );
      }
      const buffer = await image
        .rotate()
        .resize(1536, 1536, { fit: 'inside', withoutEnlargement: true })
        .png()
        .toBuffer();
      return { images: [buffer], pages: 1 };
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      this.logger.warn('An attachment could not be decoded as an image');
      throw new BadRequestException(
        'The image is invalid or exceeds the 20-megapixel limit',
      );
    }
  }

  private async renderPdf(buffer: Buffer): Promise<RenderedAttachment> {
    if (!buffer.subarray(0, 1024).includes(Buffer.from('%PDF-'))) {
      throw new BadRequestException('The file is not a valid PDF');
    }
    return new Promise<RenderedAttachment>((resolve, reject) => {
      const worker = new Worker(join(__dirname, 'attachment-pdf.worker.js'), {
        workerData: buffer,
        resourceLimits: { maxOldGenerationSizeMb: 256 },
      });
      let settled = false;
      const finish = (error?: Error, result?: RenderedAttachment) => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        void worker.terminate().catch((cause: unknown) => {
          this.logger.error('Could not terminate PDF rendering worker', cause);
        });
        if (error) reject(error);
        else if (result) resolve(result);
      };
      const deadline = setTimeout(() => {
        this.logger.warn('PDF attachment rendering exceeded the time limit');
        finish(
          new BadRequestException(
            'The PDF took too long to render. Try a simpler document.',
          ),
        );
      }, 30_000);
      worker.once(
        'message',
        (
          result: { error: string } | { images: Uint8Array[]; pages: number },
        ) => {
          if ('error' in result) {
            this.logger.warn('A PDF attachment was rejected during rendering');
            finish(new BadRequestException(result.error));
          } else {
            finish(undefined, {
              images: result.images.map((image) => Buffer.from(image)),
              pages: result.pages,
            });
          }
        },
      );
      worker.once('error', (error) => {
        this.logger.warn(`PDF rendering worker failed: ${error.message}`);
        finish(
          new BadRequestException(
            'The PDF could not be rendered. Try a simpler document.',
          ),
        );
      });
      worker.once('exit', () => {
        if (!settled) {
          this.logger.warn('PDF rendering worker exited without a result');
          finish(new BadRequestException('The PDF could not be rendered.'));
        }
      });
    });
  }
}
