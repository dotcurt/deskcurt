import Database from 'better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'
import { parseCurt } from './converters/emit'
import { slugify } from './library'
import { rowFor } from './pipeline'
import type { Source } from '../shared/types'
import type { IndexRow, SearchFilters } from '../shared/types'

export interface IDatabase {
  upsert(row: Omit<IndexRow, 'id'>): void
  search(filters: SearchFilters): IndexRow[]
  findBySourceTitle(source: IndexRow['source'], title: string, msgCount: number, createdAt?: string): IndexRow | null
  get(relPath: string): IndexRow | null
  remove(relPath: string): void
  getById(id: number): IndexRow | null
  setStarred(relPath: string, starred: boolean): void
  count(): number
  /** Run fn atomically (better-sqlite3 transaction). */
  transaction<T>(fn: () => T): T
  close(): void
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY,
  relPath TEXT UNIQUE NOT NULL,
  source TEXT NOT NULL,
  title TEXT NOT NULL,
  slug TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  msgCount INTEGER NOT NULL,
  starred INTEGER NOT NULL DEFAULT 0,
  preview TEXT NOT NULL
);
CREATE VIRTUAL TABLE IF NOT EXISTS conversations_fts USING fts5(title, preview, content='conversations', content_rowid='id');
CREATE TRIGGER IF NOT EXISTS conversations_ai AFTER INSERT ON conversations BEGIN
  INSERT INTO conversations_fts(rowid, title, preview) VALUES (new.id, new.title, new.preview);
END;
CREATE TRIGGER IF NOT EXISTS conversations_ad AFTER DELETE ON conversations BEGIN
  INSERT INTO conversations_fts(conversations_fts, rowid, title, preview) VALUES ('delete', old.id, old.title, old.preview);
END;
CREATE TRIGGER IF NOT EXISTS conversations_au AFTER UPDATE OF title, preview ON conversations BEGIN
  INSERT INTO conversations_fts(conversations_fts, rowid, title, preview) VALUES ('delete', old.id, old.title, old.preview);
  INSERT INTO conversations_fts(rowid, title, preview) VALUES (new.id, new.title, new.preview);
END;
`

export function openIndex(libraryOrMemory: string): IDatabase {
  const dir = libraryOrMemory === ':memory:' ? undefined : path.join(libraryOrMemory, '.deskcurt')
  if (dir) fs.mkdirSync(dir, { recursive: true })
  const db = new Database(dir ? path.join(dir, 'index.db') : ':memory:')
  db.exec(SCHEMA)
  const stmtUpsert = db.prepare(`INSERT INTO conversations (relPath, source, title, slug, createdAt, msgCount, starred, preview)
    VALUES (@relPath, @source, @title, @slug, @createdAt, @msgCount, @starred, @preview)
    ON CONFLICT(relPath) DO UPDATE SET source=@source, title=@title, slug=@slug, createdAt=@createdAt, msgCount=@msgCount, preview=@preview`)
  return {
    upsert(row) { stmtUpsert.run({ ...row, starred: row.starred ? 1 : 0 }) },
    search(filters) {
      const where: string[] = []
      const params: Record<string, unknown> = {}
      if (filters.q) {
        const q = filters.q.split(/\s+/).filter(t => t.length > 0).map(t => `"${t.replace(/"/g, '')}"`).filter(t => t !== '""').join(' ')
        if (q) { where.push('id IN (SELECT rowid FROM conversations_fts WHERE conversations_fts MATCH @q)'); params.q = q }
      }
      if (filters.source) { where.push('source = @source'); params.source = filters.source }
      if (filters.starred !== undefined) { where.push('starred = @starred'); params.starred = filters.starred ? 1 : 0 }
      const sql = `SELECT id, relPath, source, title, slug, createdAt, msgCount, starred, preview FROM conversations
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY createdAt DESC`
      return db.prepare<Record<string, unknown>, Omit<IndexRow, 'starred'> & { starred: number }>(sql).all(params).map(r => ({ ...r, starred: !!r.starred }))
    },
    findBySourceTitle(source, title, msgCount, createdAt) {
      const conds = ['source = ?', 'title = ?', 'msgCount = ?']
      const params: unknown[] = [source, title, msgCount]
      if (createdAt !== undefined) { conds.push('createdAt = ?'); params.push(createdAt) }
      const sql = `SELECT id, relPath, source, title, slug, createdAt, msgCount, starred, preview FROM conversations
        WHERE ${conds.join(' AND ')} ORDER BY createdAt DESC LIMIT 1`
      const hit = db.prepare<unknown[], Omit<IndexRow, 'starred'> & { starred: number }>(sql)
        .get(...params)
      return hit ? { ...hit, starred: !!hit.starred } : null
    },
    get(relPath) {
      const hit = db.prepare<unknown[], Omit<IndexRow, 'starred'> & { starred: number }>(
        `SELECT id, relPath, source, title, slug, createdAt, msgCount, starred, preview FROM conversations WHERE relPath = ?`
      ).get(relPath)
      return hit ? { ...hit, starred: !!hit.starred } : null
    },
    remove(relPath) {
      // conversations_ad keeps the FTS content table in sync on delete.
      db.prepare('DELETE FROM conversations WHERE relPath = ?').run(relPath)
    },
    getById(id) {
      const hit = db.prepare<unknown[], Omit<IndexRow, 'starred'> & { starred: number }>(
        `SELECT id, relPath, source, title, slug, createdAt, msgCount, starred, preview FROM conversations WHERE id = ?`
      ).get(id)
      return hit ? { ...hit, starred: !!hit.starred } : null
    },
    setStarred(relPath, starred) { db.prepare('UPDATE conversations SET starred = ? WHERE relPath = ?').run(starred ? 1 : 0, relPath) },
    count() { return db.prepare<[], { c: number }>('SELECT COUNT(*) c FROM conversations').get()!.c },
    transaction<T>(fn: () => T): T { return db.transaction(fn)() },
    close() { db.close() }
  }
}

/**
 * Every source whose ingest lands conversations in a slug-named directory
 * (sourceDir). 'unknown' is never written by ingest; a relPath whose first
 * segment is not on this list (hand-dropped file in the library root) reads
 * back as 'curt'.
 */
const SOURCE_DIRS: readonly Source[] = ['curt', 'chatgpt', 'claude-code', 'claudeai', 'wildchat', 'openwebui', 'pasted']

function sourceForRelPath(relPath: string): Source {
  const dir = relPath.split('/')[0]
  return SOURCE_DIRS.includes(dir as Source) ? (dir as Source) : 'curt'
}

/** One-shot recursive walk for *.curt at any depth, skipping .deskcurt
 * sidecar dirs. Sync (better-sqlite3 is sync) and plain-fs — no watcher, no
 * glob dep. Sorted so the walk is deterministic. A missing root yields []. */
function listCurtFilesSync(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const abs = path.join(dir, e.name)
      if (e.isDirectory()) {
        if (e.name === '.deskcurt') continue
        walk(abs)
      } else if (e.name.toLowerCase().endsWith('.curt')) {
        out.push(path.relative(root, abs).split(path.sep).join('/'))
      }
    }
  }
  walk(root)
  return out.sort()
}

/**
 * Full reindex: walk the library for .curt files, re-parse + re-upsert each
 * one, and drop the rows whose file is gone or unreadable — all inside one
 * transaction. A row whose file is still there keeps its id: the renderer
 * holds ids (selection, a pending star click), and reissuing them would point
 * those at a different conversation. Starred flags and stored slugs survive
 * (the upsert leaves both alone). Corrupt or vanished files are dropped with
 * a warning — a rebuild must never lose the whole index over one bad file.
 * Returns the count of successfully reindexed conversations.
 */
export function rebuild(library: string, db: IDatabase): number {
  return db.transaction(() => {
    const prior = new Map(db.search({}).map((r) => [r.relPath, r]))
    const files = listCurtFilesSync(library)
    const kept = new Set<string>()
    for (const relPath of files) {
      const dest = path.join(library, relPath)
      let parsed: ReturnType<typeof parseCurt> = null
      try {
        parsed = parseCurt(fs.readFileSync(dest))
      } catch {
        // File vanished between the walk and the read (sync-client race) —
        // skip it like a corrupt file instead of aborting the rebuild.
      }
      if (!parsed) {
        console.warn(`rebuild: skipped ${relPath} — invalid .curt file`)
        continue
      }
      kept.add(relPath)
      const old = prior.get(relPath)
      const slug = old ? old.slug : slugify(parsed.title)
      const row = rowFor(dest, library, parsed, sourceForRelPath(relPath), slug)
      db.upsert({ ...row, starred: old ? old.starred : false })
    }
    for (const relPath of prior.keys()) {
      if (!kept.has(relPath)) db.remove(relPath)
    }
    return kept.size
  })
}
