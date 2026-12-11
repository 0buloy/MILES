import { describe, expect, it } from 'vitest';
import { parseKnowledgeFile, projectFilter } from '../src/knowledge.js';

describe('knowledge', () => {
  it('splits a document into cited sections', () => {
    const chunks = parseKnowledgeFile('---\nprojectId: PHX\ntitle: Doc\nsource: Doc v1\n---\nIntro.\n\n## 3.4 Auth\nSign in.\n', 'phoenix/doc.md');
    expect(chunks).toEqual([
      { id: 'phoenix_doc_0', projectId: 'PHX', title: 'Doc', content: 'Intro.', source: 'Doc v1' },
      { id: 'phoenix_doc_1', projectId: 'PHX', title: 'Doc: 3.4 Auth', content: 'Sign in.', source: 'Doc v1, "3.4 Auth"' },
    ]);
  });

  it('requires front matter', () => {
    expect(() => parseKnowledgeFile('no front matter', 'x.md')).toThrow(/front matter/);
  });

  it('builds a safe Azure AI Search filter', () => {
    expect(projectFilter(['PHX'])).toBe("search.in(projectId, 'PHX,LESSONS', ',')");
    expect(() => projectFilter(["PHX') or true or ('"])).toThrow(/Invalid project ID/);
  });
});
