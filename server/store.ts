import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { RunRecord } from '../src/shared/types.js';
export const dataDir = resolve(process.env.QA_DATA_DIR || '.data');
mkdirSync(dataDir, { recursive: true });
export const artifactsRoot = resolve(dataDir, 'artifacts');
mkdirSync(artifactsRoot, { recursive: true });
export const db = new DatabaseSync(resolve(dataDir, 'qa.sqlite'));
db.exec('PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, payload TEXT NOT NULL)');
export function saveRun(run: RunRecord): void {
  db.prepare('INSERT INTO runs(id, created_at, payload) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload').run(run.id, run.createdAt, JSON.stringify(run));
}
export function getRun(id: string): RunRecord | undefined {
  const row = db.prepare('SELECT payload FROM runs WHERE id=?').get(id);
  return row ? JSON.parse(String(row.payload)) as RunRecord : undefined;
}
export function listRuns(): RunRecord[] {
  return db.prepare('SELECT payload FROM runs ORDER BY created_at DESC LIMIT 200').all().map(row => JSON.parse(String(row.payload)) as RunRecord);
}
export function recoverRuns(): void {
  // Do not silently resume external side effects after a process restart.
  for (const row of db.prepare('SELECT payload FROM runs').all()) {
    const run = JSON.parse(String(row.payload)) as RunRecord;
    if (['queued', 'running'].includes(run.status)) {
      run.status = 'blocked'; run.finishedAt = new Date().toISOString();
      run.error = '服务重启中断了此任务，请重新执行';
      run.logs.push({ timestamp: run.finishedAt, level: 'warn', message: run.error });
      saveRun(run);
    }
  }
}
