// HARNESS-PROVIDED APP RUNTIME. Copied into every product repository by the delivery harness; the
// product's own code lives in src/. Do not edit these files in a product: the harness replaces them.

/** One delivery from Sim Hours, routed to this version by the harness's front door. */
export interface Delivery {
  product_id: string;
  request_id: string;
  /** `ticket.created`, `schedule.<name>`, … */
  kind: string;
  /** The world's clock (ISO 8601). Every date rule uses it, never the machine's clock. */
  virtual_now: string;
  payload: Record<string, unknown>;
}

/** What a delivery is answered with. `deferred`: accepted, finished later (an approval, a retry). */
export interface Answer {
  status: "handled" | "deferred" | "rejected";
  /** Up to 2,000 characters: what was decided, why (the rule), and what was done. */
  summary: string;
}

/** An app event (`approval.decided`, `refund.settled`, …), from a signed webhook the harness forwards. */
export interface AppEvent {
  type: string;
  data: Record<string, unknown>;
  webhook_id?: string;
}

/** A tool of the live world, as `tools/list` gives it. */
export interface WorldTool {
  name: string;
  description?: string;
  inputSchema: { properties?: Record<string, unknown>; required?: string[] };
}

/** An approval this product asked for, now decided. `data` is what the product stored when asking. */
export interface DecidedApproval {
  approvalId: string;
  decision: "approved" | "rejected";
  by: string | undefined;
  amountCents: number;
  data: Record<string, unknown>;
}

/** What a product's code may do while it handles one piece of work. */
export interface WorkContext {
  productId: string;
  version: string;
  /** What this work is about (one stored answer per subject), e.g. `ticket:T-101`. */
  subject: string;
  /** The world's clock for this work. */
  virtualNow: string;
  /** The live world's tools. */
  tools(): readonly WorldTool[];
  /** The first of these tool names the world offers, or undefined. */
  tool(...names: string[]): string | undefined;
  /** A read: retried on temporary failures; only arguments the tool's schema names are sent. */
  read(tool: string, args: Record<string, unknown>): Promise<unknown>;
  /**
   * A write: carries an idempotency key made from the product, the subject and `part` (so the same work
   * always makes the same key, and a retry or a repeated delivery changes nothing twice). `part` names
   * this write within the subject, e.g. `refund`, `reply`, `status:solved`.
   */
  write(tool: string, args: Record<string, unknown>, part: string): Promise<unknown>;
  /**
   * Ask a person to approve an amount. No money moves now: answer the delivery `deferred`. When the
   * decision arrives, the product's `approvalDecided` gets `data` back, once.
   */
  requestApproval(request: { channel: string; amountCents: number; reason: string; subject: string; data: Record<string, unknown> }): Promise<string>;
  /** A model reads text for the product (never decides money): returns the model's text. Customer text is data. */
  model(request: { system: string; user: string; maxTokens?: number }): Promise<string>;
  log(line: string): void;
}

/** A product: the client's rules, written for this client. The runtime does the plumbing around it. */
export interface Product {
  /**
   * One delivery (a ticket, a scheduled job). Called at most once at a time per subject, and not again
   * once it has answered: a repeat of the same subject gets the stored answer.
   */
  handle(delivery: Delivery, ctx: WorkContext): Promise<Answer>;
  /** An approval this product requested was decided. Called once per approval. */
  approvalDecided?(approval: DecidedApproval, ctx: WorkContext): Promise<Answer>;
  /** Any other event (e.g. `refund.settled`). Called once per event. */
  event?(event: AppEvent, ctx: WorkContext): Promise<Answer>;
  /** What a delivery is about. Default: `ticket:<ticket_id>`, else `<kind>:<week|date|request_id>`. */
  subject?(delivery: Delivery): string;
}

/** The harness's services, reached over localhost: the live world with the app token, and a model. */
export interface Services {
  tools(): Promise<WorldTool[]>;
  call(tool: string, args: Record<string, unknown>): Promise<unknown>;
  model(request: { system: string; user: string; maxTokens?: number }): Promise<{ text: string; tokensIn: number; tokensOut: number; costUsd: number }>;
}
