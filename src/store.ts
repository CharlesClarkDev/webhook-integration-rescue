import Database from 'better-sqlite3';
import type { OrderEvent } from './events.js';

export type EventStatus = 'queued' | 'processing' | 'retrying' | 'succeeded' | 'dead_letter';
export type AttemptOutcome = 'in_progress' | 'success' | 'transient_failure' | 'permanent_failure' | 'interrupted';
export type AcceptResult = 'accepted' | 'duplicate' | 'conflict';
export type StoredEvent = {
  eventId: string;
  eventJson: string;
  status: EventStatus;
  totalAttempts: number;
  cycleNumber: number;
  cycleAttempts: number;
  nextAttemptAt: number | null;
  createdAt: number;
  updatedAt: number;
};
export type Attempt = {
  id: number;
  eventId: string;
  attemptNumber: number;
  cycleNumber: number;
  cycleAttemptNumber: number;
  outcome: AttemptOutcome;
  message: string;
  attemptedAt: number;
};
export type StartedAttempt = { attemptNumber: number; cycleNumber: number; cycleAttemptNumber: number };

export class EventStore {
  readonly db: Database.Database;

  constructor(path: string) {
    this.db = new Database(path);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS events (
        event_id TEXT PRIMARY KEY,
        event_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('queued','processing','retrying','succeeded','dead_letter')),
        total_attempts INTEGER NOT NULL DEFAULT 0,
        cycle_number INTEGER NOT NULL DEFAULT 1,
        cycle_attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS attempts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT NOT NULL REFERENCES events(event_id),
        attempt_number INTEGER NOT NULL,
        cycle_number INTEGER NOT NULL,
        cycle_attempt_number INTEGER NOT NULL,
        outcome TEXT NOT NULL CHECK(outcome IN ('in_progress','success','transient_failure','permanent_failure','interrupted')),
        message TEXT NOT NULL,
        attempted_at INTEGER NOT NULL,
        UNIQUE(event_id, attempt_number)
      );
      CREATE INDEX IF NOT EXISTS events_due_idx ON events(status, next_attempt_at);
    `);
  }

  check(): void {
    this.db.prepare('SELECT 1').get();
  }

  close(): void {
    this.db.close();
  }

  accept(event: OrderEvent, now: number): AcceptResult {
    const eventJson = JSON.stringify(event);
    const insert = this.db.prepare(`
      INSERT OR IGNORE INTO events(event_id,event_json,status,created_at,updated_at)
      VALUES(?,?,'queued',?,?)
    `);
    const existing = this.db.prepare('SELECT event_json FROM events WHERE event_id=?');
    return this.db.transaction((): AcceptResult => {
      if (insert.run(event.eventId, eventJson, now, now).changes === 1) return 'accepted';
      const row = existing.get(event.eventId) as { event_json: string } | undefined;
      return row?.event_json === eventJson ? 'duplicate' : 'conflict';
    })();
  }

  get(eventId: string): StoredEvent | undefined {
    const row = this.db.prepare(`
      SELECT event_id as eventId,event_json as eventJson,status,
        total_attempts as totalAttempts,cycle_number as cycleNumber,
        cycle_attempts as cycleAttempts,next_attempt_at as nextAttemptAt,
        created_at as createdAt,updated_at as updatedAt
      FROM events WHERE event_id=?
    `).get(eventId);
    return row as StoredEvent | undefined;
  }

  due(now: number): StoredEvent[] {
    return this.db.prepare(`
      SELECT event_id as eventId,event_json as eventJson,status,
        total_attempts as totalAttempts,cycle_number as cycleNumber,
        cycle_attempts as cycleAttempts,next_attempt_at as nextAttemptAt,
        created_at as createdAt,updated_at as updatedAt
      FROM events
      WHERE status IN ('queued','processing') OR (status='retrying' AND next_attempt_at<=?)
      ORDER BY created_at,event_id
    `).all(now) as StoredEvent[];
  }

  beginAttempt(eventId: string, now: number): StartedAttempt {
    const find = this.db.prepare(`
      SELECT status,total_attempts as totalAttempts,cycle_number as cycleNumber,
        cycle_attempts as cycleAttempts FROM events WHERE event_id=?
    `);
    const markInterrupted = this.db.prepare(`
      UPDATE attempts SET outcome='interrupted',message='Previous attempt result was not recorded before processing resumed.'
      WHERE event_id=? AND outcome='in_progress'
    `);
    const update = this.db.prepare(`
      UPDATE events SET status='processing',total_attempts=?,cycle_attempts=?,next_attempt_at=NULL,updated_at=?
      WHERE event_id=?
    `);
    const insert = this.db.prepare(`
      INSERT INTO attempts(event_id,attempt_number,cycle_number,cycle_attempt_number,outcome,message,attempted_at)
      VALUES(?,?,?,?,'in_progress','Attempt started; completion is not yet recorded.',?)
    `);

    return this.db.transaction((): StartedAttempt => {
      const row = find.get(eventId) as {
        status: EventStatus;
        totalAttempts: number;
        cycleNumber: number;
        cycleAttempts: number;
      } | undefined;
      if (!row) throw new Error('Event row unavailable');
      if (row.status === 'processing') markInterrupted.run(eventId);
      const started = {
        attemptNumber: row.totalAttempts + 1,
        cycleNumber: row.cycleNumber,
        cycleAttemptNumber: row.cycleAttempts + 1,
      };
      update.run(started.attemptNumber, started.cycleAttemptNumber, now, eventId);
      insert.run(eventId, started.attemptNumber, started.cycleNumber, started.cycleAttemptNumber, now);
      return started;
    })();
  }

  finishAttempt(input: {
    eventId: string;
    attemptNumber: number;
    outcome: Exclude<AttemptOutcome, 'in_progress' | 'interrupted'>;
    message: string;
    status: EventStatus;
    nextAttemptAt: number | null;
    now: number;
  }): void {
    const tx = this.db.transaction(() => {
      this.db.prepare(`
        UPDATE attempts SET outcome=?,message=? WHERE event_id=? AND attempt_number=? AND outcome='in_progress'
      `).run(input.outcome, input.message, input.eventId, input.attemptNumber);
      this.db.prepare(`
        UPDATE events SET status=?,next_attempt_at=?,updated_at=? WHERE event_id=?
      `).run(input.status, input.nextAttemptAt, input.now, input.eventId);
    });
    tx();
  }

  deadLetterInterrupted(eventId: string, now: number): void {
    const tx = this.db.transaction(() => {
      this.db.prepare(`
        UPDATE attempts SET outcome='interrupted',message='Attempt result was not recorded before the retry limit was reached.'
        WHERE event_id=? AND outcome='in_progress'
      `).run(eventId);
      this.db.prepare(`UPDATE events SET status='dead_letter',next_attempt_at=NULL,updated_at=? WHERE event_id=?`)
        .run(now, eventId);
    });
    tx();
  }

  deadLetterWithoutAttempt(eventId: string, now: number): void {
    this.db.prepare(`UPDATE events SET status='dead_letter',next_attempt_at=NULL,updated_at=? WHERE event_id=?`)
      .run(now, eventId);
  }

  attempts(eventId: string): Attempt[] {
    return this.db.prepare(`
      SELECT id,event_id as eventId,attempt_number as attemptNumber,
        cycle_number as cycleNumber,cycle_attempt_number as cycleAttemptNumber,
        outcome,message,attempted_at as attemptedAt
      FROM attempts WHERE event_id=? ORDER BY attempt_number
    `).all(eventId) as Attempt[];
  }

  retryDeadLetter(eventId: string, now: number): boolean {
    return this.db.prepare(`
      UPDATE events SET status='queued',cycle_number=cycle_number+1,cycle_attempts=0,
        next_attempt_at=NULL,updated_at=? WHERE event_id=? AND status='dead_letter'
    `).run(now, eventId).changes === 1;
  }
}
