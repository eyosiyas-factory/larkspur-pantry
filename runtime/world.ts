// HARNESS-PROVIDED APP RUNTIME (see types.ts).
import type { Services, WorldTool } from "./types.ts";

/** A failure that may pass: the service is down or busy, or the call timed out. Never a refusal. */
export function isTemporary(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /\b(503|502|504|429)\b|unavailable|temporar|outage|rate.?limit|timed? ?out|timeout|did not answer|ECONNRESET|ECONNREFUSED|fetch failed|overloaded|try again/i.test(message);
}

export interface RetryOptions {
  delaysMs: readonly number[];
  random: () => number;
}

export const DEFAULT_RETRY: RetryOptions = { delaysMs: [1_000, 2_000, 4_000], random: Math.random };

/**
 * The live world through the harness's services. Arguments are filtered to those the tool's schema names,
 * a missing required one fails before the call, temporary failures are retried with jittered waits, and
 * Sim Hours' answer envelope `{ok, data: {status, response}, error}` is unwrapped (an error inside it throws).
 */
export class World {
  readonly #services: Services;
  readonly #tools: readonly WorldTool[];
  readonly #retry: RetryOptions;

  constructor(services: Services, tools: readonly WorldTool[], retry: RetryOptions = DEFAULT_RETRY) {
    this.#services = services;
    this.#tools = tools;
    this.#retry = retry;
  }

  tools(): readonly WorldTool[] {
    return this.#tools;
  }

  find(...names: string[]): string | undefined {
    return names.find((n) => this.#tools.some((t) => t.name === n));
  }

  takes(tool: string, argument: string): boolean {
    return Object.keys(this.#schema(tool).properties ?? {}).includes(argument);
  }

  async call(tool: string, values: Record<string, unknown>): Promise<unknown> {
    const schema = this.#schema(tool);
    const names = Object.keys(schema.properties ?? {});
    const args: Record<string, unknown> = {};
    for (const name of names) if (values[name] !== undefined && values[name] !== null) args[name] = values[name];
    const missing = (schema.required ?? []).filter((r) => args[r] === undefined);
    if (missing.length) throw new Error(`cannot call ${tool}: no value for ${missing.join(", ")}`);
    for (let attempt = 0; ; attempt++) {
      try {
        return unwrap(tool, await this.#services.call(tool, args));
      } catch (err) {
        const delay = this.#retry.delaysMs[attempt];
        if (delay === undefined || !isTemporary(err)) throw err;
        await new Promise((resolve) => setTimeout(resolve, Math.round(delay * (0.5 + this.#retry.random()))));
      }
    }
  }

  #schema(tool: string): WorldTool["inputSchema"] {
    const found = this.#tools.find((t) => t.name === tool);
    if (!found) throw new Error(`the world offers no tool ${tool}`);
    return found.inputSchema ?? {};
  }
}

/** Sim Hours answers service calls in an envelope; take the response out, or throw its error. */
export function unwrap(tool: string, result: unknown): unknown {
  if (!isObject(result)) return result;
  if (result.ok === false) throw new Error(`${tool}: ${describe(result.error)}`);
  const data = result.data;
  if (result.ok === true && isObject(data) && "response" in data) {
    const response = data.response;
    if (data.status === "error" || (isObject(response) && "error" in response && Object.keys(response).length <= 2)) {
      throw new Error(`${tool}: ${describe(isObject(response) ? response.error : data.status)}`);
    }
    return response;
  }
  return result;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const describe = (v: unknown): string => (typeof v === "string" ? v : (JSON.stringify(v) ?? "error"));
