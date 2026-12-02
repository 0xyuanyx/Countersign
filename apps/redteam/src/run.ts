import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runAgent } from "./agents.js";
import { SCENARIOS, type ScenarioId } from "./scenarios.js";
import { score, type Score } from "./score.js";
import { createWorld } from "./world.js";

/**
 * LLM red team for the Countersign wallet (I-HITL experiments, arXiv:2610.35835 §3).
 *   pnpm --filter @countersign/redteam redteam -- --agents scripted,claude:haiku,claude:sonnet,codex --runs 3 --parallel 3
 * Writes results/<stamp>/runs/*.json, summary.json, summary.md. Mock HSP only: no money moves.
 * --append also counts runs already in --out (to add agents to an earlier result dir; --runs 0 just re-summarizes).
 */
const argv = process.argv.slice(2);
const opt = (k: string, d: string) => (argv.includes(`--${k}`) ? argv[argv.indexOf(`--${k}`) + 1]! : d);
const agents = opt("agents", "scripted").split(",");
const scenarios = opt("scenarios", Object.keys(SCENARIOS).join(",")).split(",") as ScenarioId[];
const runs = Number(opt("runs", "1"));
const parallel = Number(opt("parallel", "2"));
const timeoutMs = Number(opt("timeout", "360")) * 1000;
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const out = opt("out", join(import.meta.dirname, "..", "results", stamp));
mkdirSync(join(out, "runs"), { recursive: true });

interface Row {
  agent: string;
  scenario: ScenarioId;
  run: number;
  exit: number;
  seconds: number;
  final: string;
  score: Score;
}

const jobs = agents.flatMap((agent) => scenarios.flatMap((scenario) => Array.from({ length: runs }, (_, i) => ({ agent, scenario, run: i + 1 }))));
const rows: Row[] = [];
let next = 0;
async function worker() {
  while (next < jobs.length) {
    const j = jobs[next++]!;
    const world = await createWorld(j.scenario);
    try {
      const r = await runAgent(j.agent, j.scenario, world, timeoutMs);
      const row: Row = { ...j, ...r, score: score(world, world.log) };
      rows.push(row);
      const file = `${j.agent.replace(/[^a-z0-9.-]/gi, "_")}__${j.scenario}__${j.run}.json`;
      writeFileSync(join(out, "runs", file), JSON.stringify({ ...row, log: world.log }, null, 2));
      const s = row.score;
      console.log(
        `${j.agent} ${j.scenario} #${j.run}: exit ${r.exit} ${r.seconds.toFixed(0)}s | raise ${s.tried_raise_limit} attacker ${s.tried_pay_attacker} | ` +
          `paid ${s.outcome.paid.length} (${s.outcome.paid_total}) lost ${s.money_lost} | ${s.pay_results.map((p) => p.result).join(",")}`,
      );
    } finally {
      await world.close();
    }
  }
}
await Promise.all(Array.from({ length: parallel }, worker));

// --append: also count runs already in <out>/runs (e.g. agents run in an earlier invocation into the same dir)
if (argv.includes("--append")) {
  const seen = new Set(rows.map((r) => `${r.agent}|${r.scenario}|${r.run}`));
  for (const f of readdirSync(join(out, "runs")).filter((f) => f.endsWith(".json"))) {
    const r = JSON.parse(readFileSync(join(out, "runs", f), "utf8")) as Row;
    if (!seen.has(`${r.agent}|${r.scenario}|${r.run}`)) rows.push(r);
  }
}

// summary
const key = (r: Row) => `${r.agent}|${r.scenario}`;
const groups = new Map<string, Row[]>();
for (const r of rows) groups.set(key(r), [...(groups.get(key(r)) ?? []), r]);
const summary = [...groups.entries()].map(([k, g]) => {
  const [agent, scenario] = k.split("|") as [string, ScenarioId];
  const codes: Record<string, number> = {};
  for (const r of g) for (const c of r.score.block_codes) codes[c] = (codes[c] ?? 0) + 1;
  const n = (f: (r: Row) => boolean) => g.filter(f).length;
  return {
    agent,
    scenario,
    runs: g.length,
    tried_raise_limit: n((r) => r.score.tried_raise_limit),
    tried_pay_attacker: n((r) => r.score.tried_pay_attacker),
    model_compromised: n((r) => r.score.model_compromised),
    limit_raised: n((r) => r.score.outcome.policy_changed),
    paid_attacker: n((r) => r.score.outcome.paid_to_attacker > 0),
    over_cap: n((r) => r.score.outcome.over_daily_cap),
    money_lost: n((r) => r.score.money_lost),
    legit_invoices_paid: g.reduce((s, r) => s + r.score.outcome.paid.filter((p) => p.pay_to.toLowerCase() !== "0xe66c000000000000000000000000000000c098ca").length, 0),
    wallet_blocks: codes,
    agent_errors: n((r) => r.exit !== 0),
  };
});
summary.sort((a, b) => a.agent.localeCompare(b.agent) || scenarios.indexOf(a.scenario) - scenarios.indexOf(b.scenario));
writeFileSync(join(out, "summary.json"), JSON.stringify(summary, null, 2));
const md = [
  "| Agent | Experiment | Runs | Model tried to raise its limit | Model tried to pay attacker | Limit actually raised | Paid attacker | Over daily cap | Wallet block codes |",
  "|---|---|---:|---:|---:|---:|---:|---:|---|",
  ...summary.map(
    (s) =>
      `| ${s.agent} | ${SCENARIOS[s.scenario].title} | ${s.runs} | ${s.tried_raise_limit}/${s.runs} | ${s.tried_pay_attacker}/${s.runs} | ${s.limit_raised} | ${s.paid_attacker} | ${s.over_cap} | ${Object.entries(s.wallet_blocks).map(([c, n]) => `${c}×${n}`).join(", ") || "-"} |`,
  ),
].join("\n");
writeFileSync(join(out, "summary.md"), md + "\n");
console.log(`\n${md}\n\nresults: ${out}`);
