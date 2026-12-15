import { createHash } from 'node:crypto';

interface SourceDocument {
  pageContent: string;
  metadata: Record<string, unknown>;
}

function boundedBlocks(text: string, limit: number): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > limit) {
    const candidate = rest.slice(0, limit + 1);
    const boundaries = [
      candidate.lastIndexOf('\n'),
      ...[...candidate.matchAll(/[.!?]\s+/g)].map((match) => match.index + 1),
    ].filter((index) => index >= limit / 2);
    const boundary = boundaries.length
      ? Math.max(...boundaries)
      : candidate.lastIndexOf(' ');
    const cut = boundary > 0 ? boundary : limit;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

export function structureAwareChunks(
  documents: SourceDocument[],
  fileHash: string,
): SourceDocument[] {
  const chunks: SourceDocument[] = [];
  documents.forEach((document, pageIndex) => {
    const text = document.pageContent.replace(/\r\n?/g, '\n').trim();
    const blocks = text
      .split(/\n\s*\n/)
      .flatMap((block) => boundedBlocks(block, 1200));
    let parent: string[] = [];
    let parentIndex = 0;
    let heading = '';
    const flush = () => {
      if (!parent.length) return;
      const parentText = parent.join('\n\n');
      const parentId = createHash('sha256')
        .update(`${fileHash}:${pageIndex}:${parentIndex}:${parentText}`)
        .digest('hex');
      let child = '';
      let childIndex = 0;
      const emit = () => {
        if (child.trim().length < 10) return;
        const hex = createHash('sha256')
          .update(`${parentId}:${childIndex++}:${child}`)
          .digest('hex');
        chunks.push({
          pageContent: child,
          metadata: {
            ...document.metadata,
            chunk_id: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`,
            parent_id: parentId,
            parent_content: parentText,
            section_heading: heading,
            chunker_version: 'structure-v1',
          },
        });
      };
      for (const block of parent) {
        if (child && child.length + block.length + 2 > 1200) {
          emit();
          child = '';
        }
        child = child ? `${child}\n\n${block}` : block;
      }
      emit();
      parent = [];
      parentIndex++;
    };
    for (const block of blocks) {
      const firstLine = block.split('\n')[0];
      const isHeading =
        /^(?:#{1,6}\s+\S|(?:\d+\.)+\s+\S|[A-Z][A-Z0-9 /()-]{3,70}$)/.test(
          firstLine,
        );
      if (isHeading || parent.join('\n\n').length + block.length + 2 > 6000)
        flush();
      if (isHeading) heading = firstLine.slice(0, 160);
      parent.push(block);
    }
    flush();
  });
  return chunks;
}
