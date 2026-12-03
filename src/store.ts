import Database from 'better-sqlite3';
import type { OrderEvent } from './events.js';

export type EventStatus = 'queued' | 'processing' | 'retrying' | 'succeeded' | 'dead_letter';
export type StoredEvent = { eventId: string; eventJson: string; status: EventStatus; attempts: number; nextAttemptAt: number | null; createdAt: number; updatedAt: number };
export type Attempt = { id: number; eventId: string; attemptNumber: number; outcome: 'success' | 'transient_failure' | 'permanent_failure'; message: string; attemptedAt: number };

export class EventStore {
  readonly db: Database.Database;
  constructor(path: string) {
    this.db = new Database(path);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS events (
        event_id TEXT PRIMARY KEY, event_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('queued','processing','retrying','succeeded','dead_letter')),
        attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at INTEGER,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS attempts (
        id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL REFERENCES events(event_id),
        attempt_number INTEGER NOT NULL, outcome TEXT NOT NULL,
        message TEXT NOT NULL, attempted_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS events_due_idx ON events(status, next_attempt_at);
    `);
  }
  check(): void { this.db.prepare('SELECT 1').get(); }
  close(): void { this.db.close(); }
  accept(event: OrderEvent, now: number): boolean {
    const result = this.db.prepare(`INSERT OR IGNORE INTO events(event_id,event_json,status,created_at,updated_at) VALUES(?,?,'queued',?,?)`)
      .run(event.eventId, JSON.stringify(event), now, now);
    return result.changes === 1;
  }
  get(eventId: string): StoredEvent | undefined {
    const row = this.db.prepare(`SELECT event_id as eventId,event_json as eventJson,status,attempts,next_attempt_at as nextAttemptAt,created_at as createdAt,updated_at as updatedAt FROM events WHERE event_id=?`).get(eventId);
    return row as StoredEvent | undefined;
  }
  due(now: number): StoredEvent[] {
    return this.db.prepare(`SELECT event_id as eventId,event_json as eventJson,status,attempts,next_attempt_at as nextAttemptAt,created_at as createdAt,updated_at as updatedAt FROM events WHERE status IN ('queued','processing') OR (status='retrying' AND next_attempt_at<=?) ORDER BY created_at,event_id`).all(now) as StoredEvent[];
  }
  setResult(eventId: string, status: EventStatus, attempts: number, nextAttemptAt: number | null, now: number): void {
    this.db.prepare('UPDATE events SET status=?,attempts=?,next_attempt_at=?,updated_at=? WHERE event_id=?').run(status, attempts, nextAttemptAt, now, eventId);
  }
  addAttempt(eventId: string, attemptNumber: number, outcome: Attempt['outcome'], message: string, now: number): void {
    this.db.prepare('INSERT INTO attempts(event_id,attempt_number,outcome,message,attempted_at) VALUES(?,?,?,?,?)').run(eventId, attemptNumber, outcome, message, now);
  }
  attempts(eventId: string): Attempt[] {
    return this.db.prepare('SELECT id,event_id as eventId,attempt_number as attemptNumber,outcome,message,attempted_at as attemptedAt FROM attempts WHERE event_id=? ORDER BY attempt_number').all(eventId) as Attempt[];
  }
  retryDeadLetter(eventId: string, now: number): boolean {
    return this.db.prepare(`UPDATE events SET status='queued',attempts=0,next_attempt_at=NULL,updated_at=? WHERE event_id=? AND status='dead_letter'`).run(now, eventId).changes === 1;
  }
  closeAll(): void { this.close(); }
}
