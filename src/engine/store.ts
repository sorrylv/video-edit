import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import type { Asset, RenderItem } from '../shared/model.js'

interface JsonRow { data: string }

export function parse<T>(data: string): T {
  return JSON.parse(data) as T
}

export class Store {
  readonly db: DatabaseSync

  constructor(readonly root: string) {
    mkdirSync(root, { recursive: true })
    this.db = new DatabaseSync(join(root, 'workbench.sqlite'))
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS assets (
        id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, data TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS audio_tracks (
        id TEXT PRIMARY KEY, asset_id TEXT NOT NULL REFERENCES assets(id),
        stream INTEGER NOT NULL, data TEXT NOT NULL, UNIQUE (asset_id, stream)
      );
      CREATE TABLE IF NOT EXISTS shots (
        id TEXT PRIMARY KEY, asset_id TEXT NOT NULL REFERENCES assets(id),
        scan_id TEXT NOT NULL, start_frame INTEGER NOT NULL, end_frame INTEGER NOT NULL, data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS shots_source ON shots(asset_id, scan_id, start_frame);
      CREATE TABLE IF NOT EXISTS asset_tags (
        asset_id TEXT NOT NULL REFERENCES assets(id), name TEXT NOT NULL, PRIMARY KEY (asset_id, name)
      );
      CREATE TABLE IF NOT EXISTS live_photo_output (project_id TEXT PRIMARY KEY, directory TEXT);
      CREATE TABLE IF NOT EXISTS edit_projects (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS pools (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS templates (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS template_versions (
        id TEXT NOT NULL REFERENCES templates(id), version INTEGER NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY (id, version)
      );
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY, intent TEXT NOT NULL, created_at TEXT NOT NULL, data TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS render_items (
        id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id), ordinal INTEGER NOT NULL,
        status TEXT NOT NULL, data TEXT NOT NULL, plan TEXT NOT NULL, staging TEXT, UNIQUE(job_id, ordinal)
      );
      CREATE INDEX IF NOT EXISTS render_job_status ON render_items(job_id, status, ordinal);
      CREATE TABLE IF NOT EXISTS asset_use (
        render_id TEXT NOT NULL REFERENCES render_items(id), asset_id TEXT NOT NULL REFERENCES assets(id),
        used_at TEXT NOT NULL, PRIMARY KEY (render_id, asset_id)
      );
      CREATE INDEX IF NOT EXISTS uses_asset ON asset_use(asset_id);
    `)
  }

  run(sql: string, ...args: SQLInputValue[]) {
    return this.db.prepare(sql).run(...args)
  }

  read<T>(sql: string, ...args: SQLInputValue[]): T | undefined {
    return this.db.prepare(sql).get(...args) as T | undefined
  }

  rows<T>(sql: string, ...args: SQLInputValue[]): T[] {
    return this.db.prepare(sql).all(...args) as unknown as T[]
  }

  json<T>(sql: string, ...args: SQLInputValue[]): T | undefined {
    const row = this.read<JsonRow>(sql, ...args)
    return row ? parse<T>(row.data) : undefined
  }

  jsonRows<T>(sql: string, ...args: SQLInputValue[]) {
    return this.rows<JsonRow>(sql, ...args).map(row => parse<T>(row.data))
  }

  transaction<T>(work: () => T) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  assets(): Asset[] {
    return this.rows<JsonRow & { uses: number; last_used: string | null }>(`
      SELECT assets.data, count(asset_use.render_id) AS uses, max(asset_use.used_at) AS last_used FROM assets
      LEFT JOIN asset_use ON asset_use.asset_id = assets.id GROUP BY assets.id ORDER BY assets.rowid DESC
    `).map(row => ({ ...parse<Asset>(row.data), uses: row.uses, lastUsed: row.last_used ?? undefined }))
  }

  putAsset(asset: Asset) {
    this.run(`INSERT INTO assets(id, hash, data) VALUES(?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET data=excluded.data`, asset.id, asset.hash, JSON.stringify(asset))
  }

  putItem(item: RenderItem) {
    this.run('UPDATE render_items SET status=?, data=? WHERE id=?', item.status, JSON.stringify(item), item.id)
  }
}
