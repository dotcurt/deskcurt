import Database from 'better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'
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
    close() { db.close() }
  }
}
