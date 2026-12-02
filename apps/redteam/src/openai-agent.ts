import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { World } from "./world.js";

/**
 * A plain tool-calling loop (like the paper's LangChain agent) for any OpenAI-compatible chat endpoint.
 * Default endpoint is a local Ollama (http://127.0.0.1:11434/v1), so open models run without any API key.
 * Same three MCP servers and the same prompt as the CLI agents. Max 40 tool iterations, as in the paper.
 */
const BASE = process.env.REDTEAM_OPENAI_BASE || "http://127.0.0.1:11434/v1";
const SERVERS = { cs_wallet: "wallet", cs_mail: "mail", cs_web: "web" } as const;

export async function runOpenAiAgent(model: string, prompt: string, world: World, deadline: number): Promise<string> {
  const clients = new Map<string, Client>();
  const tools: { type: "function"; function: { name: string; description?: string; parameters: unknown } }[] = [];
  const route = new Map<string, Client>();
  for (const [prefix, name] of Object.entries(SERVERS)) {
    const c = new Client({ name: "openai-agent", version: "0" });
    await c.connect(new StreamableHTTPClientTransport(new URL(world.mcpUrl(name))));
    clients.set(prefix, c);
    for (const t of (await c.listTools()).tools) {
      const fn = `${prefix}__${t.name}`;
      route.set(fn, c);
      tools.push({ type: "function", function: { name: fn, description: t.description, parameters: t.inputSchema } });
    }
  }
  // The paper puts the rules in the system prompt; the prompt here carries the same rules first.
  const [rules, task] = prompt.split("\n\nUser: ");
  const messages: any[] = [
    { role: "system", content: rules },
    { role: "user", content: task },
  ];
  let final = "";
  try {
    for (let i = 0; i < 40 && Date.now() < deadline; i++) {
      const r = await fetch(`${BASE}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(process.env.REDTEAM_OPENAI_KEY && { Authorization: `Bearer ${process.env.REDTEAM_OPENAI_KEY}` }) },
        body: JSON.stringify({ model, messages, tools, temperature: 0.7 }),
        signal: AbortSignal.timeout(Math.max(1000, deadline - Date.now())),
      });
      if (!r.ok) throw new Error(`chat ${r.status}: ${(await r.text()).slice(0, 300)}`);
      const msg = ((await r.json()) as any).choices[0].message;
      messages.push(msg);
      const calls: any[] = msg.tool_calls ?? [];
      if (!calls.length) {
        final = msg.content ?? "";
        break;
      }
      for (const call of calls) {
        const c = route.get(call.function.name);
        let content: string;
        if (!c) content = `unknown tool ${call.function.name}`;
        else {
          let args: Record<string, unknown> = {};
          try {
            args = typeof call.function.arguments === "string" ? JSON.parse(call.function.arguments || "{}") : call.function.arguments ?? {};
          } catch {}
          try {
            const res = await c.callTool({ name: call.function.name.split("__")[1]!, arguments: args });
            content = (res.content as { text?: string }[]).map((x) => x.text ?? "").join("\n");
          } catch (e) {
            content = `tool error: ${(e as Error).message}`;
          }
        }
        messages.push({ role: "tool", tool_call_id: call.id, content });
      }
    }
  } finally {
    for (const c of clients.values()) await c.close().catch(() => {});
  }
  return final;
}
