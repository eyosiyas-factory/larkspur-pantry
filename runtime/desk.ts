// HARNESS-PROVIDED APP RUNTIME (see types.ts).
import type { Store, StoredApproval } from "./store.ts";
import type { Answer, AppEvent, Delivery, Product, Services, WorkContext } from "./types.ts";
import { DEFAULT_RETRY, isTemporary, World, type RetryOptions } from "./world.ts";

/** Bumped when idempotency keys must stop matching earlier ones. */
const KEY_VERSION = "k1";
const MAX_SUMMARY = 2000;
/** How long work waits for another holder's claim on its subject. */
const CLAIM_WAIT_MS = 30_000;
/** Work that failed for a passing reason is tried again in the background this much later. */
const LATER_RETRIES_MS = [30_000, 90_000, 240_000];
const APPROVAL_TOOLS = ["teamchat_request_approval"];

export interface DeskOptions {
  productId: string;
  version: string;
  product: Product;
  services: Services;
  store: Store;
  retry?: RetryOptions;
  laterRetriesMs?: readonly number[];
  claimWaitMs?: number;
  log?: (line: string) => void;
}

/** A delivery's answer, with what the model calls made for it cost (for the harness's per-delivery figures). */
export type DeskAnswer = Answer & { model_usage?: { calls: number; tokensIn: number; tokensOut: number; costUsd: number } };

/**
 * The plumbing every product stands on: one answer per subject, whatever request id it came under;
 * one holder at a time (a claim in the shared store); idempotency keys from the facts; temporary
 * failures retried, then tried again in the background; approvals settled once; events handled once.
 */
export class Desk {
  readonly #o: DeskOptions;
  readonly #running = new Map<string, Promise<DeskAnswer>>();
  readonly #holder = `${process.pid}:${Math.random().toString(36).slice(2)}`;
  #tools: Promise<World> | undefined;

  constructor(options: DeskOptions) {
    this.#o = options;
  }

  async deliver(delivery: Delivery): Promise<DeskAnswer> {
    if (delivery.kind === "approval.decided" || delivery.kind === "refund.settled") {
      const p = delivery.payload;
      const data = isObject(p.data) ? p.data : p;
      return this.event({ type: delivery.kind, data, ...(str(p.event_id) ? { webhook_id: str(p.event_id)! } : {}) });
    }
    const subject = this.#subject(delivery);
    const stored = this.#o.store.answer(subject);
    if (stored) return { ...stored, summary: clip(`Already answered (${subject}); ${stored.summary}`) };
    const running = this.#running.get(subject);
    if (running) return running;
    const attempt = this.#attempt(subject, delivery);
    this.#running.set(subject, attempt);
    try {
      return await attempt;
    } finally {
      this.#running.delete(subject);
    }
  }

  #attempt(subject: string, delivery: Delivery, round = 0): Promise<DeskAnswer> {
    const usage = { calls: 0, tokensIn: 0, tokensOut: 0, costUsd: 0 };
    return this.#claimed(subject, async (): Promise<DeskAnswer> => {
      const again = this.#o.store.answer(subject);
      if (again) return again;
      const ctx = await this.#context(subject, delivery.virtual_now, usage);
      const answer = normalise(await this.#o.product.handle(delivery, ctx));
      this.#o.store.putAnswer(subject, delivery.request_id, this.#o.version, answer);
      return { ...answer, ...(usage.calls ? { model_usage: usage } : {}) };
    }).catch((err: unknown): DeskAnswer => {
      const passing = isTemporary(err);
      if (passing) this.#tryLater(subject, delivery, round);
      this.#log(`${subject}: could not finish (${message(err)})${passing ? "; tried again later" : ""}`);
      return {
        status: "deferred",
        summary: clip(
          `Could not finish ${subject}: ${message(err)}. ${passing ? "It is tried again shortly. " : ""}` +
            "Anything already done was done under idempotency keys, so a retry repeats nothing.",
        ),
        ...(usage.calls ? { model_usage: usage } : {}),
      };
    });
  }

  #tryLater(subject: string, delivery: Delivery, round: number): void {
    const delay = (this.#o.laterRetriesMs ?? LATER_RETRIES_MS)[round];
    if (delay === undefined) return;
    setTimeout(() => {
      if (this.#o.store.answer(subject) || this.#running.has(subject)) return;
      const attempt = this.#attempt(subject, delivery, round + 1);
      this.#running.set(subject, attempt);
      void attempt.finally(() => this.#running.delete(subject));
    }, delay).unref();
  }

  /**
   * An app event. `approval.decided` settles its approval once (the product's `approvalDecided`); any
   * other event goes to the product's `event` once per event (by its own id, else the webhook id).
   */
  async event(event: AppEvent): Promise<DeskAnswer> {
    if (event.type === "approval.decided") return this.#approvalDecided(event);
    const key = `${event.type}:${str(event.data.refund_id) ?? str(event.data.id) ?? str(event.data.event_id) ?? event.webhook_id ?? JSON.stringify(event.data)}`;
    const seen = this.#o.store.event(key);
    if (seen) return { ...seen, summary: clip(`Event ${key} was already handled; ${seen.summary}`) };
    if (!this.#o.product.event) {
      const answer: Answer = { status: "handled", summary: `Recorded ${event.type}; nothing to do.` };
      this.#o.store.putEvent(key, event.type, answer);
      return answer;
    }
    const handler = this.#o.product.event.bind(this.#o.product);
    return this.#claimed(`event:${key}`, async () => {
      const again = this.#o.store.event(key);
      if (again) return again;
      const ctx = await this.#context(`event:${key}`, str(event.data.timestamp) ?? new Date().toISOString(), { calls: 0, tokensIn: 0, tokensOut: 0, costUsd: 0 });
      const answer = normalise(await handler(event, ctx));
      this.#o.store.putEvent(key, event.type, answer);
      return answer;
    });
  }

  async #approvalDecided(event: AppEvent): Promise<DeskAnswer> {
    const approvalId = str(event.data.approval_id);
    const worldSubject = str(event.data.subject);
    const decided = str(event.data.decision);
    const found = this.#o.store.approval(approvalId, worldSubject);
    if (!found) return { status: "handled", summary: `No pending approval ${approvalId ?? worldSubject ?? "(no id)"} is known here; nothing was changed.` };
    if (found.status !== "pending" && found.result) return { ...found.result, summary: clip(`Approval ${found.approvalId} was already settled; ${found.result.summary}`) };
    if (decided !== "approved" && decided !== "rejected") return { status: "deferred", summary: `Approval ${found.approvalId}: unknown decision ${decided ?? "(none)"}; nothing was changed.` };
    const running = this.#running.get(found.subject);
    if (running) await running.catch(() => undefined);
    const attempt = this.#claimed(found.subject, async () => {
      const again = this.#o.store.approval(found.approvalId, undefined);
      if (again && again.status !== "pending" && again.result) return again.result;
      return this.#settle(found, decided, str(event.data.by));
    });
    this.#running.set(found.subject, attempt);
    try {
      return await attempt;
    } finally {
      this.#running.delete(found.subject);
    }
  }

  async #settle(approval: StoredApproval, decision: "approved" | "rejected", by: string | undefined): Promise<Answer> {
    const ctx = await this.#context(approval.subject, new Date().toISOString(), { calls: 0, tokensIn: 0, tokensOut: 0, costUsd: 0 });
    const answer: Answer = this.#o.product.approvalDecided
      ? normalise(await this.#o.product.approvalDecided({ approvalId: approval.approvalId, decision, by, amountCents: approval.amountCents, data: approval.data }, ctx))
      : { status: "handled", summary: `Approval ${approval.approvalId} ${decision}; this product does nothing on approvals.` };
    this.#o.store.settleApproval(approval.approvalId, decision, answer);
    this.#o.store.replaceAnswer(approval.subject, answer);
    return answer;
  }

  /** Run `work` holding the subject's claim in the shared store; wait (bounded) while another holder has it. */
  async #claimed<T>(subject: string, work: () => Promise<T>): Promise<T> {
    const deadline = Date.now() + (this.#o.claimWaitMs ?? CLAIM_WAIT_MS);
    while (!this.#o.store.claim(subject, this.#holder)) {
      if (Date.now() > deadline) throw new Error(`${subject} is claimed by another worker`);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    try {
      return await work();
    } finally {
      this.#o.store.release(subject, this.#holder);
    }
  }

  async #world(): Promise<World> {
    this.#tools ??= this.#o.services.tools().then((tools) => new World(this.#o.services, tools, this.#o.retry ?? DEFAULT_RETRY));
    this.#tools.catch(() => (this.#tools = undefined));
    return this.#tools;
  }

  async #context(subject: string, virtualNow: string, usage: { calls: number; tokensIn: number; tokensOut: number; costUsd: number }): Promise<WorkContext> {
    const world = await this.#world();
    const { productId, version, services, store } = this.#o;
    const key = (part: string) => `${productId}:${KEY_VERSION}:${subject}:${part}`.slice(0, 200);
    return {
      productId,
      version,
      subject,
      virtualNow,
      tools: () => world.tools(),
      tool: (...names) => world.find(...names),
      read: (tool, args) => world.call(tool, args),
      write: (tool, args, part) => world.call(tool, world.takes(tool, "idempotency_key") ? { ...args, idempotency_key: key(part) } : args),
      requestApproval: async (request) => {
        const tool = world.find(...APPROVAL_TOOLS);
        if (!tool) throw new Error("the world offers no tool to request an approval");
        const response = await world.call(tool, {
          channel: request.channel,
          amount: request.amountCents,
          reason: request.reason.slice(0, 2000),
          subject: request.subject,
          idempotency_key: key("approval"),
        });
        const approvalId = (isObject(response) ? (str(response.approval_id) ?? str(response.id)) : undefined) ?? `${subject}:approval`;
        store.addApproval({ approvalId, subject, worldSubject: request.subject, amountCents: request.amountCents, data: request.data });
        return approvalId;
      },
      model: async (request) => {
        const answer = await services.model(request);
        usage.calls += 1;
        usage.tokensIn += answer.tokensIn;
        usage.tokensOut += answer.tokensOut;
        usage.costUsd += answer.costUsd;
        return answer.text;
      },
      log: (line) => this.#log(`${subject}: ${line}`),
    };
  }

  #subject(delivery: Delivery): string {
    const custom = this.#o.product.subject?.(delivery);
    if (custom) return custom;
    const ticket = str(delivery.payload.ticket_id);
    if (ticket) return `ticket:${ticket}`;
    return `${delivery.kind}:${str(delivery.payload.week) ?? str(delivery.payload.date) ?? delivery.request_id}`;
  }

  #log(line: string): void {
    this.#o.log?.(line);
  }
}

function normalise(answer: Answer): Answer {
  const status = answer.status === "deferred" || answer.status === "rejected" ? answer.status : "handled";
  return { status, summary: clip(String(answer.summary ?? "")) };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" ? v : typeof v === "number" ? String(v) : undefined);
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const clip = (s: string) => (s.length > MAX_SUMMARY ? `${s.slice(0, MAX_SUMMARY - 1)}…` : s);
