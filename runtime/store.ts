// HARNESS-PROVIDED APP RUNTIME (see types.ts).
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Answer } from "./types.ts";

/** A claim on a subject holds this long before another holder may take it (a crashed holder's lapses). */
const CLAIM_LEASE_MS = 90_000;

export interface StoredApproval {
  approvalId: string;
  subject: string;
  worldSubject: string;
  amountCents: number;
  data: Record<string, unknown>;
  status: "pending" | "approved" | "rejected";
  result: Answer | null;
}

/**
 * The product store: one SQLite file per product, shared by every version of it, so a version started
 * beside another sees the same answers, claims and approvals. Tables only ever grow.
 */
export class Store {
  readonly db: DatabaseSync;

  constructor(path: string, version: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS rt_versions (version TEXT PRIMARY KEY, first_opened_at TEXT NOT NULL, last_opened_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS rt_answers (subject TEXT PRIMARY KEY, request_id TEXT NOT NULL, version TEXT NOT NULL, answer_json TEXT NOT NULL, answered_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS rt_claims (subject TEXT PRIMARY KEY, holder TEXT NOT NULL, expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS rt_approvals (approval_id TEXT PRIMARY KEY, subject TEXT NOT NULL, world_subject TEXT NOT NULL, amount_cents INTEGER NOT NULL,
        data_json TEXT NOT NULL, status TEXT NOT NULL, result_json TEXT, requested_at TEXT NOT NULL, settled_at TEXT);
      CREATE TABLE IF NOT EXISTS rt_events (event_key TEXT PRIMARY KEY, type TEXT NOT NULL, result_json TEXT NOT NULL, at TEXT NOT NULL);
    `);
    const now = new Date().toISOString();
    this.db
      .prepare("INSERT INTO rt_versions VALUES (?, ?, ?) ON CONFLICT (version) DO UPDATE SET last_opened_at = excluded.last_opened_at")
      .run(version, now, now);
  }

  answer(subject: string): Answer | undefined {
    const row = this.db.prepare("SELECT answer_json FROM rt_answers WHERE subject = ?").get(subject) as { answer_json: string } | undefined;
    return row ? (JSON.parse(row.answer_json) as Answer) : undefined;
  }

  /** The first answer for a subject wins; a later one (another version, a race) is ignored. */
  putAnswer(subject: string, requestId: string, version: string, answer: Answer): void {
    this.db.prepare("INSERT OR IGNORE INTO rt_answers VALUES (?, ?, ?, ?, ?)").run(subject, requestId, version, JSON.stringify(answer), new Date().toISOString());
  }

  /** A subject's answer once its approval is settled. */
  replaceAnswer(subject: string, answer: Answer): void {
    this.db.prepare("UPDATE rt_answers SET answer_json = ? WHERE subject = ?").run(JSON.stringify(answer), subject);
  }

  /** Claim a subject before any side effect (a lease, in one transaction). False while another holder's lease is live. */
  claim(subject: string, holder: string, leaseMs = CLAIM_LEASE_MS): boolean {
    const now = Date.now();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db.prepare("SELECT holder, expires_at FROM rt_claims WHERE subject = ?").get(subject) as { holder: string; expires_at: number } | undefined;
      if (row && row.holder !== holder && row.expires_at > now) {
        this.db.exec("COMMIT");
        return false;
      }
      this.db
        .prepare("INSERT INTO rt_claims VALUES (?, ?, ?) ON CONFLICT (subject) DO UPDATE SET holder = excluded.holder, expires_at = excluded.expires_at")
        .run(subject, holder, now + leaseMs);
      this.db.exec("COMMIT");
      return true;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  release(subject: string, holder: string): void {
    this.db.prepare("DELETE FROM rt_claims WHERE subject = ? AND holder = ?").run(subject, holder);
  }

  addApproval(a: { approvalId: string; subject: string; worldSubject: string; amountCents: number; data: Record<string, unknown> }): void {
    this.db
      .prepare("INSERT OR IGNORE INTO rt_approvals VALUES (?, ?, ?, ?, ?, 'pending', NULL, ?, NULL)")
      .run(a.approvalId, a.subject, a.worldSubject, a.amountCents, JSON.stringify(a.data), new Date().toISOString());
  }

  /** An approval by its id, else the newest one asked for this world subject (the event's `subject`). */
  approval(approvalId: string | undefined, worldSubject: string | undefined): StoredApproval | undefined {
    const row = ((approvalId ? this.db.prepare("SELECT * FROM rt_approvals WHERE approval_id = ?").get(approvalId) : undefined) ??
      (worldSubject ? this.db.prepare("SELECT * FROM rt_approvals WHERE world_subject = ? ORDER BY requested_at DESC LIMIT 1").get(worldSubject) : undefined)) as
      | { approval_id: string; subject: string; world_subject: string; amount_cents: number; data_json: string; status: string; result_json: string | null }
      | undefined;
    if (!row) return undefined;
    return {
      approvalId: row.approval_id,
      subject: row.subject,
      worldSubject: row.world_subject,
      amountCents: row.amount_cents,
      data: JSON.parse(row.data_json) as Record<string, unknown>,
      status: row.status as StoredApproval["status"],
      result: row.result_json ? (JSON.parse(row.result_json) as Answer) : null,
    };
  }

  settleApproval(approvalId: string, status: "approved" | "rejected", result: Answer): void {
    this.db
      .prepare("UPDATE rt_approvals SET status = ?, result_json = ?, settled_at = ? WHERE approval_id = ? AND status = 'pending'")
      .run(status, JSON.stringify(result), new Date().toISOString(), approvalId);
  }

  event(key: string): Answer | undefined {
    const row = this.db.prepare("SELECT result_json FROM rt_events WHERE event_key = ?").get(key) as { result_json: string } | undefined;
    return row ? (JSON.parse(row.result_json) as Answer) : undefined;
  }

  putEvent(key: string, type: string, result: Answer): void {
    this.db.prepare("INSERT OR IGNORE INTO rt_events VALUES (?, ?, ?, ?)").run(key, type, JSON.stringify(result), new Date().toISOString());
  }

  close(): void {
    this.db.close();
  }
}
