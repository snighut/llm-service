import { structureAwareChunks } from './structure-chunks';

describe('structure-aware ingestion', () => {
  it('keeps paragraphs and tables together with page, heading and parent provenance', () => {
    const documents = [
      {
        pageContent:
          '# Ownership\n\nThe owning service commits the business record.\n\n| key | owner |\n| id | post service |',
        metadata: { loc: { pageNumber: 3 } },
      },
    ];
    const chunks = structureAwareChunks(documents, 'synthetic-file-hash');
    expect(chunks).toHaveLength(1);
    expect(chunks[0].pageContent).toContain(
      '| key | owner |\n| id | post service |',
    );
    expect(chunks[0].metadata).toMatchObject({
      loc: { pageNumber: 3 },
      section_heading: '# Ownership',
      parent_content: documents[0].pageContent,
      chunker_version: 'structure-v1',
    });
    expect(structureAwareChunks(documents, 'synthetic-file-hash')).toEqual(
      chunks,
    );
    expect(
      structureAwareChunks(documents, 'other-file-hash')[0].metadata.chunk_id,
    ).not.toEqual(chunks[0].metadata.chunk_id);
  });

  it('bounds unstructured pages without losing the text or crossing source pages', () => {
    const text = Array.from({ length: 700 }, (_, index) => `word${index}`).join(
      ' ',
    );
    const chunks = structureAwareChunks(
      [
        { pageContent: text, metadata: { page: 1 } },
        { pageContent: 'Second page only.', metadata: { page: 2 } },
      ],
      'synthetic-file',
    );
    expect(chunks.every((chunk) => chunk.pageContent.length <= 1200)).toBe(
      true,
    );
    expect(
      chunks.every(
        (chunk) => String(chunk.metadata.parent_content).length <= 6000,
      ),
    ).toBe(true);
    expect(
      chunks
        .filter((chunk) => chunk.metadata.page === 1)
        .map((chunk) => chunk.pageContent)
        .join(' '),
    ).toBe(text);
    expect(chunks.at(-1)?.pageContent).toBe('Second page only.');
  });
});
