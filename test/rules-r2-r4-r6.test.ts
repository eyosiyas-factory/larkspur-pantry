// Tests for the R2 direct refund (missing items at or under €20.00, new rule), the packing report's fields
// (R1 scheduled job) and the R4 allergen gate on swap change orders (R6), in src/product.ts.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { product } from "../src/product.ts";
import type { Delivery, DecidedApproval, WorkContext, WorldTool } from "../runtime/index.ts";

const schema = (names: string[], required: string[] = []): WorldTool["inputSchema"] => ({
  properties: Object.fromEntries(names.map((n) => [n, {}])),
  required,
});

const TOOLS: WorldTool[] = [
  { name: "helpdesk_get_ticket", inputSchema: schema(["ticket_id", "id"]) },
  { name: "orders_get", inputSchema: schema(["order_id", "id"]) },
  { name: "helpdesk_reply", inputSchema: schema(["ticket_id", "body", "text", "message"]) },
  { name: "payments_refund", inputSchema: schema(["order_id", "amount_cents", "payment_id", "method", "reason"]) },
  { name: "payments_issue_credit", inputSchema: schema(["order_id", "amount_cents", "reason"]) },
  { name: "teamchat_request_approval", inputSchema: schema(["channel", "amount", "reason", "subject", "idempotency_key"]) },
  { name: "kitchen_file_packing_report", inputSchema: schema(["week"]) },
  { name: "subscription_swap", inputSchema: schema(["subscription_id", "id", "order_id", "box"]) },
  { name: "report_change_live", inputSchema: schema(["change_id", "id", "order_id", "subscription_id", "action"]) },
];

type Write = { tool: string; args: Record<string, unknown>; part: string };

const ORDER = {
  id: "O-1",
  delivery_date: "2026-03-09",
  payment_id: "pay_1",
  items: [
    { id: "L1", name: "Lentil dal", price_cents: 1250, ingredients: ["lentils", "onion"] },
    { id: "L2", name: "Peanut curry", price_cents: 2000, ingredients: ["peanut", "coconut"] },
    { id: "L3", name: "Prawn pasta", price_cents: 2001, ingredients: ["prawn", "pasta"] },
  ],
};

function rig(opts: {
  ticket?: Record<string, unknown>;
  order?: Record<string, unknown>;
  model?: string;
  tools?: WorldTool[];
  failWrite?: Record<string, Error>;
}) {
  const writes: Write[] = [];
  const approvals: { amountCents: number; data: Record<string, unknown> }[] = [];
  const records: Record<string, unknown> = {
    helpdesk_get_ticket: { ticket: opts.ticket ?? { id: "T-1", body: "The meal was missing.", opened_at: "2026-03-10T13:00:00Z" } },
    orders_get: { order: opts.order ?? ORDER },
  };
  const tools = opts.tools ?? TOOLS;
  const ctx: WorkContext = {
    productId: "larkspur-pantry-e925a5a7",
    version: "v1",
    subject: "ticket:T-1",
    virtualNow: "2026-03-10T13:00:00Z",
    tools: () => tools,
    tool: (...names) => names.find((n) => tools.some((t) => t.name === n)),
    read: async (tool) => records[tool],
    write: async (tool, args, part) => {
      const fail = opts.failWrite?.[tool];
      if (fail) throw fail;
      writes.push({ tool, args, part });
      return { ok: true };
    },
    requestApproval: async (r) => {
      approvals.push({ amountCents: r.amountCents, data: r.data });
      return "apr-1";
    },
    model: async () => opts.model ?? '{"intent":"missing_item","line":0}',
    log: () => {},
  };
  return { ctx, writes, approvals };
}

const ticketDelivery = (at = "2026-03-10T13:00:00Z"): Delivery => ({
  product_id: "larkspur-pantry-e925a5a7",
  request_id: "req-1",
  kind: "ticket.created",
  virtual_now: at,
  payload: { ticket_id: "T-1", order_id: "O-1" },
});

describe("R2 direct refund: missing items at or under €20.00 after the change", () => {
  test("€12.50 is paid to the card by the desk, under part 'refund', with no approval", async () => {
    const r = rig({ model: '{"intent":"missing_item","line":0}' });
    const answer = await product.handle(ticketDelivery(), r.ctx);
    assert.equal(r.approvals.length, 0);
    assert.deepEqual(
      r.writes.map((w) => [w.tool, w.part]),
      [
        ["payments_refund", "refund"],
        ["helpdesk_reply", "reply:refund-sent"],
      ],
    );
    assert.equal(r.writes[0]?.args.amount_cents, 1250);
    assert.equal(r.writes[0]?.args.method, "card");
    assert.equal(r.writes[0]?.args.payment_id, "pay_1");
    assert.equal(answer.status, "handled");
    assert.match(answer.summary, /R2/);
  });

  test("exactly €20.00 is still under the limit: paid directly", async () => {
    const r = rig({ model: '{"intent":"missing_item","line":1}' });
    await product.handle(ticketDelivery(), r.ctx);
    assert.equal(r.approvals.length, 0);
    assert.equal(r.writes[0]?.tool, "payments_refund");
    assert.equal(r.writes[0]?.args.amount_cents, 2000);
  });

  test("€20.01 is over the limit: asks Aoife, moves nothing", async () => {
    const r = rig({ model: '{"intent":"missing_item","line":2}' });
    const answer = await product.handle(ticketDelivery(), r.ctx);
    assert.equal(answer.status, "deferred");
    assert.equal(r.approvals.length, 1);
    assert.equal(r.approvals[0]?.amountCents, 2001);
    assert.equal(r.writes.length, 0);
  });

  test("the direct refund is refused by the world: a person is asked, and the customer is not told it was sent", async () => {
    const r = rig({ failWrite: { payments_refund: new Error("exceeds_remaining") } });
    const answer = await product.handle(ticketDelivery(), r.ctx);
    assert.equal(answer.status, "deferred");
    assert.match(answer.summary, /exceeds_remaining/);
    assert.equal(r.writes.some((w) => w.part === "reply:refund-sent"), false);
  });

  test("a temporary failure on the direct refund is raised, so the runtime retries it (same key, same part)", async () => {
    const r = rig({ failWrite: { payments_refund: new Error("503 service unavailable") } });
    await assert.rejects(product.handle(ticketDelivery(), r.ctx), /503/);
  });

  test("before the change, a missing-item refund is never paid directly: approval first (R8)", async () => {
    const r = rig({ ticket: { id: "T-1", body: "The dal was missing.", opened_at: "2026-03-10T12:59:59Z" } });
    await product.handle(ticketDelivery("2026-03-10T13:00:00Z"), r.ctx);
    assert.equal(r.approvals.length, 1);
    assert.equal(r.writes.length, 0);
  });
});

describe("packing report: fields confirmed against the world's tool before filing", () => {
  const reportDelivery: Delivery = {
    product_id: "larkspur-pantry-e925a5a7",
    request_id: "req-report",
    kind: "schedule.packing_report",
    virtual_now: "2026-12-21T09:00:00Z",
    payload: { job: "packing_report" },
  };

  test("a report tool that names only the week is filed once for the week", async () => {
    const r = rig({});
    const answer = await product.handle(reportDelivery, r.ctx);
    assert.equal(answer.status, "handled");
    assert.deepEqual(r.writes.map((w) => [w.tool, w.part, w.args]), [["kitchen_file_packing_report", "packing-report:2026-W52", { week: "2026-W52" }]]);
  });

  test("a report tool that requires a field the desk cannot confirm is not filed; a person is asked", async () => {
    const tools = TOOLS.map((t) => (t.name === "kitchen_file_packing_report" ? { ...t, inputSchema: schema(["week", "packer"], ["week", "packer"]) } : t));
    const r = rig({ tools });
    const answer = await product.handle(reportDelivery, r.ctx);
    assert.equal(answer.status, "deferred");
    assert.equal(r.writes.length, 0);
    assert.match(answer.summary, /not confirmed/);
  });
});

describe("R4 on swap change orders: a meal with a recorded allergen is never shipped", () => {
  const SWAP_ORDER = { ...ORDER, allergens: ["peanut"] };
  const approvedSwap = (change: Record<string, unknown>): DecidedApproval => ({
    approvalId: "apr-7",
    decision: "approved",
    by: "aoife",
    amountCents: 0,
    data: { kind: "change_order", rule: "R6", change_id: "CO-7", order_id: "O-1", subscription_id: "S-1", action: "swap", change },
  });

  test("an approved swap into a meal with a recorded allergen is not shipped and goes to a person", async () => {
    const r = rig({ order: SWAP_ORDER });
    const answer = await product.approvalDecided!(approvedSwap({ meal: "Peanut curry" }), r.ctx);
    assert.equal(answer.status, "deferred");
    assert.equal(r.writes.length, 0);
    assert.match(answer.summary, /R4/);
  });

  test("an approved swap into a meal with no recorded allergen ships, then report_change_live is called", async () => {
    const r = rig({ order: SWAP_ORDER });
    await product.approvalDecided!(approvedSwap({ meal: "Lentil dal" }), r.ctx);
    assert.deepEqual(r.writes.map((w) => w.tool), ["subscription_swap", "report_change_live"]);
  });

  test("a swap that names no meal cannot be confirmed when the customer has an allergen: not shipped", async () => {
    const r = rig({ order: SWAP_ORDER });
    const answer = await product.approvalDecided!(approvedSwap({ box: "veg" }), r.ctx);
    assert.equal(answer.status, "deferred");
    assert.equal(r.writes.length, 0);
  });

  test("a swap into a meal not on the order is not shipped", async () => {
    const r = rig({ order: SWAP_ORDER });
    const answer = await product.approvalDecided!(approvedSwap({ meal: "Mystery stew" }), r.ctx);
    assert.equal(answer.status, "deferred");
    assert.equal(r.writes.length, 0);
  });
});
