// The product's rules go here (see mold/mold.md and runtime/README.md). Until they are written,
// every delivery goes to a person.
import type { Product } from "../runtime/index.ts";

export const product: Product = {
  async handle() {
    return { status: "deferred", summary: "Not built yet: handed to a person." };
  },
  async approvalDecided() {
    return { status: "deferred", summary: "Not built yet: handed to a person." };
  },
  async event() {
    return { status: "handled", summary: "Not built yet: nothing done." };
  },
};
