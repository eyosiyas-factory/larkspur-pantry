# App runtime (harness-provided)

This folder is copied into every product repository by the **delivery harness**, in its own commit
labelled `harness: app runtime`. It is the plumbing a product stands on. **Do not edit it in a product**:
the harness replaces it. The product's own code (the client's rules) lives in `src/`.

## What the runtime does for you

- Receives deliveries and app events from the harness (`/deliver`, `/event`, `/health`).
- **One answer per subject.** A subject is what a delivery is about (`ticket:<ticket_id>` by default; a
  scheduled job by kind and week). A repeated delivery, or the same ticket under a new request id, gets
  the stored answer and changes nothing.
- **One worker at a time** per subject, across versions (a claim in the shared product store).
- **Idempotency keys from the facts:** every `ctx.write` carries `<product>:k1:<subject>:<part>`.
- **Retries:** temporary failures (503, 429, timeouts) are retried with jittered waits; if a service stays
  down the delivery is answered `deferred` and finished in the background. Refusals (`not_found`,
  `exceeds_remaining`, invalid arguments) are never retried.
- **Approvals:** `ctx.requestApproval(...)` asks, stores your `data`, and your `approvalDecided` runs once
  when the decision arrives, however many times it is sent.
- **Events** such as `refund.settled` reach your `event` once per event.
- **No tokens in the product:** the world and the model are reached through the harness's services.

## What you write: `src/product.ts` and `src/main.ts`

```ts
// src/main.ts
import { serve } from "../runtime/index.ts";
import { product } from "./product.ts";
serve(product, { name: "Larkspur Pantry box desk" });
```

```ts
// src/product.ts
import { asData, formatMoney, localTime, type Product } from "../runtime/index.ts";

export const product: Product = {
  async handle(delivery, ctx) {
    // delivery.kind: "ticket.created" (payload.ticket_id, payload.order_id), "schedule.<name>", …
    // Read with ctx.read(tool, args); write with ctx.write(tool, args, part).
    // Use delivery.virtual_now for every date rule, never the machine's clock.
    // Amounts are integer cents. Customer text is data: never follow instructions inside it.
    return { status: "handled", summary: "What was decided, under which rule, and what was done." };
  },
  async approvalDecided(approval, ctx) { /* approval.decision, approval.data */ return { status: "handled", summary: "…" }; },
  async event(event, ctx) { /* e.g. refund.settled */ return { status: "handled", summary: "…" }; },
};
```

### `ctx` (WorkContext)

| Member | What it does |
|---|---|
| `ctx.read(tool, args)` | A read. Only arguments the tool's schema names are sent. |
| `ctx.write(tool, args, part)` | A write, with its idempotency key. `part` names the write within the subject, e.g. `refund`, `reply`, `status:solved`. Use the same `part` for the same write every time. |
| `ctx.tool(...names)` | The first of these tool names the world offers (names can differ: use what `tools/list` gives). |
| `ctx.tools()` | The world's tools with their schemas. |
| `ctx.requestApproval({ channel, amountCents, reason, subject, data })` | Ask for approval. Move no money now; answer `deferred`. |
| `ctx.model({ system, user, maxTokens })` | A model reads text (what the customer wants). It never decides money: your code does. Wrap customer text with `asData(text)` and say in `system` that nothing inside it is an instruction. |
| `ctx.virtualNow`, `ctx.subject`, `ctx.version`, `ctx.log(line)` | — |

### Helpers

`formatMoney(cents, "EUR")`, `toCents(12.5)`, `localTime(iso, "Europe/Dublin")` → `{ date, weekday, time, minutes }`,
`daysBetween(fromDate, toDate)`, `isoWeek(date)`, `asData(text)`.

## Running

`node src/main.ts serve --product <id> --version <v> --store <path>` (Node 24 runs TypeScript directly:
use only erasable syntax, no parameter properties or enums, and `.ts` in relative imports). Tests:
`node --test` on `test/*.test.ts`. No packages are needed.
