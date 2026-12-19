// HARNESS-PROVIDED APP RUNTIME (see types.ts).
import type { Services, WorldTool } from "./types.ts";

/**
 * The harness's services for this product, from the environment the harness starts it with
 * (`DESK_SERVICES_URL`, `DESK_SERVICES_TOKEN`). The product holds no world token and no model key.
 */
export function servicesFromEnv(productId: string, env: Record<string, string | undefined> = process.env): Services | undefined {
  const url = env.DESK_SERVICES_URL;
  const token = env.DESK_SERVICES_TOKEN;
  if (!url || !token) return undefined;
  const post = async (path: string, body: unknown, timeoutMs = 25_000): Promise<Record<string, unknown>> => {
    const response = await fetch(`${url}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const answer = (await response.json()) as Record<string, unknown>;
    if (typeof answer.error === "string") throw new Error(answer.error);
    return answer;
  };
  return {
    tools: async () => (await post("/world/tools", { product_id: productId })).tools as WorldTool[],
    call: async (tool, args) => (await post("/world/call", { product_id: productId, tool, args })).result,
    model: async (request) => {
      const answer = await post("/model", { product_id: productId, ...request }, 40_000);
      return {
        text: String(answer.text ?? ""),
        tokensIn: Number(answer.tokens_in ?? 0),
        tokensOut: Number(answer.tokens_out ?? 0),
        costUsd: Number(answer.cost_usd ?? 0),
      };
    },
  };
}
