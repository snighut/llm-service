export class GenerationError extends Error {
  constructor(
    public readonly cancelled: boolean,
    public readonly designId?: string,
  ) {
    super(
      cancelled
        ? 'Design generation was cancelled'
        : 'Design generation failed',
    );
    this.name = 'GenerationError';
  }
}
