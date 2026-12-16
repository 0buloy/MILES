import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { AzureKeyCredential, SearchClient, SearchIndexClient } from '@azure/search-documents';
import type { KnowledgeHit } from './types.js';

/** Approved lessons are indexed under this project ID and are readable by every project member. */
export const LESSONS_PROJECT_ID = 'LESSONS';

/** One searchable chunk of a project document or lesson. */
export interface KnowledgeChunk {
  id: string;
  projectId: string;
  title: string;
  content: string;
  source: string;
}

/** Search over project documents. Every query is filtered to the projects the caller may read. */
export interface KnowledgeSearch {
  search(query: string, projectIds: string[], top?: number): Promise<KnowledgeHit[]>;
  /** Every chunk of one project's documents, in document order (for a kickoff, which needs all of them). */
  documents(projectId: string, top?: number): Promise<KnowledgeChunk[]>;
}

/** The most document chunks a kickoff reads. */
export const MAX_DOCUMENT_CHUNKS = 50;

/** Turns text into vectors, e.g. with OpenAI text-embedding-3-small. */
export interface Embedder {
  embed(texts: string[]): Promise<number[][]>;
}

/**
 * Reads knowledge/**\/*.md. Front matter gives `projectId`, `title` and `source`;
 * each `## ` section becomes one chunk so answers can cite the section.
 */
export function loadKnowledgeDir(dir: string): KnowledgeChunk[] {
  const chunks: KnowledgeChunk[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const path = join(d, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith('.md') && name !== 'README.md') chunks.push(...parseKnowledgeFile(readFileSync(path, 'utf8'), relative(dir, path)));
    }
  };
  walk(dir);
  return chunks;
}

export function parseKnowledgeFile(text: string, relPath: string): KnowledgeChunk[] {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  if (!match) throw new Error(`${relPath}: missing front matter`);
  const meta: Record<string, string> = {};
  for (const line of match[1]!.split('\n')) {
    const kv = /^(\w+):\s*(.*)$/.exec(line.trim());
    if (kv) meta[kv[1]!] = kv[2]!.replace(/^"(.*)"$/, '$1');
  }
  const { projectId, title, source } = meta;
  if (!projectId || !title || !source) throw new Error(`${relPath}: front matter needs projectId, title and source`);
  const base = relPath.replace(/\.md$/, '').replace(/[^A-Za-z0-9_-]/g, '_');
  const sections = match[2]!.split(/^## /m);
  const chunks: KnowledgeChunk[] = [];
  sections.forEach((section, i) => {
    const body = section.trim();
    if (!body) return;
    const heading = i === 0 ? '' : body.split('\n')[0]!.trim();
    chunks.push({
      id: `${base}_${i}`,
      projectId,
      title: heading ? `${title}: ${heading}` : title,
      content: i === 0 ? body : body.split('\n').slice(1).join('\n').trim(),
      source: heading ? `${source}, "${heading}"` : source,
    });
  });
  return chunks;
}

const tokenize = (s: string): string[] => s.toLowerCase().match(/[a-z0-9]+/g)?.filter((t) => t.length > 2) ?? [];

/** Keyword search for tests and local development. */
export class MemoryKnowledgeSearch implements KnowledgeSearch {
  constructor(private readonly chunks: KnowledgeChunk[]) {}

  async search(query: string, projectIds: string[], top = 5): Promise<KnowledgeHit[]> {
    const allowed = new Set([...projectIds, LESSONS_PROJECT_ID]);
    const terms = new Set(tokenize(query));
    return this.chunks
      .filter((c) => allowed.has(c.projectId))
      .map((c) => {
        const words = tokenize(`${c.title} ${c.content}`);
        const score = words.filter((w) => terms.has(w)).length;
        return { ...c, score };
      })
      .filter((h) => h.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, top);
  }

  async documents(projectId: string, top = MAX_DOCUMENT_CHUNKS): Promise<KnowledgeChunk[]> {
    return this.chunks.filter((c) => c.projectId === projectId).slice(0, top);
  }
}

interface SearchDoc {
  id: string;
  projectId: string;
  title: string;
  content: string;
  source: string;
  contentVector?: number[];
}

/** OData filter limiting results to the given projects plus approved lessons. */
export function projectFilter(projectIds: string[]): string {
  const ids = [...new Set([...projectIds, LESSONS_PROJECT_ID])].map((id) => {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error(`Invalid project ID: ${id}`);
    return id;
  });
  return `search.in(projectId, '${ids.join(',')}', ',')`;
}

/** Hybrid (keyword + vector) search on an Azure AI Search index. */
export class AzureKnowledgeSearch implements KnowledgeSearch {
  private readonly client: SearchClient<SearchDoc>;

  constructor(endpoint: string, indexName: string, apiKey: string, private readonly embedder: Embedder) {
    this.client = new SearchClient<SearchDoc>(endpoint, indexName, new AzureKeyCredential(apiKey));
  }

  async search(query: string, projectIds: string[], top = 5): Promise<KnowledgeHit[]> {
    const [vector] = await this.embedder.embed([query]);
    const results = await this.client.search(query, {
      filter: projectFilter(projectIds),
      top,
      select: ['id', 'projectId', 'title', 'content', 'source'],
      vectorSearchOptions: vector
        ? { queries: [{ kind: 'vector', vector, fields: ['contentVector'], kNearestNeighborsCount: top }] }
        : undefined,
    });
    const hits: KnowledgeHit[] = [];
    for await (const r of results.results) {
      hits.push({ ...r.document, score: r.score });
    }
    return hits;
  }

  async documents(projectId: string, top = MAX_DOCUMENT_CHUNKS): Promise<KnowledgeChunk[]> {
    if (!/^[A-Za-z0-9_-]+$/.test(projectId)) throw new Error(`Invalid project ID: ${projectId}`);
    const results = await this.client.search('*', {
      filter: `projectId eq '${projectId}'`,
      top,
      select: ['id', 'projectId', 'title', 'content', 'source'],
    });
    const docs: KnowledgeChunk[] = [];
    for await (const r of results.results) docs.push({ id: r.document.id, projectId: r.document.projectId, title: r.document.title, content: r.document.content, source: r.document.source });
    // Chunk IDs end in their position in the file (e.g. unicorn_proposal_2), so this restores document order.
    return docs.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  }
}

/** Dimensions of text-embedding-3-small. */
export const EMBEDDING_DIMENSIONS = 1536;

/**
 * Creates (or updates) the knowledge index and uploads every chunk with its embedding.
 * Runs inside the Azure Functions app, so the model key never leaves Azure.
 */
export async function indexKnowledge(opts: {
  endpoint: string;
  indexName: string;
  apiKey: string;
  embedder: Embedder;
  chunks: KnowledgeChunk[];
}): Promise<{ indexed: number }> {
  const credential = new AzureKeyCredential(opts.apiKey);
  await new SearchIndexClient(opts.endpoint, credential).createOrUpdateIndex({
    name: opts.indexName,
    fields: [
      { name: 'id', type: 'Edm.String', key: true, filterable: true },
      { name: 'projectId', type: 'Edm.String', filterable: true, facetable: true },
      { name: 'title', type: 'Edm.String', searchable: true },
      { name: 'content', type: 'Edm.String', searchable: true },
      { name: 'source', type: 'Edm.String' },
      {
        name: 'contentVector',
        type: 'Collection(Edm.Single)',
        searchable: true,
        vectorSearchDimensions: EMBEDDING_DIMENSIONS,
        vectorSearchProfileName: 'default',
      },
    ],
    vectorSearch: {
      algorithms: [{ name: 'hnsw', kind: 'hnsw' }],
      profiles: [{ name: 'default', algorithmConfigurationName: 'hnsw' }],
    },
  });
  const vectors = await opts.embedder.embed(opts.chunks.map((c) => `${c.title}\n${c.content}`));
  const docs: SearchDoc[] = opts.chunks.map((c, i) => ({ ...c, contentVector: vectors[i]! }));
  const client = new SearchClient<SearchDoc>(opts.endpoint, opts.indexName, credential);
  if (docs.length) await client.mergeOrUploadDocuments(docs);
  return { indexed: docs.length };
}
