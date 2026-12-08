/**
 * HSK 메인넷 따라 기록기. 테스트넷 EvidenceRegistry에 새 증거가 생기면 메인넷 EvidenceRegistry에 같은 호출을 다시 보낸다.
 *   COUNTERSIGN_MAINNET_MIRROR=1 일 때만 돈다 (끄려면 이 프로세스를 끄거나 값을 빼고 다시 띄움).
 *   보통은 apps/demo/mainnet-mirror.sh start|stop|status|logs 로 띄운다.
 * 키: OURYN_DEPLOYER_KEY (메인넷 레지스트리 owner). 환경변수 → <COUNTERSIGN_MIRROR_HOME>/.env → 맥 키체인 순서. 값은 출력하지 않는다.
 * 환경변수(선택):
 *   COUNTERSIGN_EVIDENCE_REGISTRY   원본(테스트넷 133) 레지스트리, 기본 0xb811…4290
 *   COUNTERSIGN_MAINNET_REGISTRY    대상(메인넷 177) 레지스트리, 기본 0x32FB…1097
 *   COUNTERSIGN_MIRROR_INTERVAL_MS  확인 주기, 기본 15000
 *   COUNTERSIGN_MIRROR_FROM_BLOCK   처음 볼 테스트넷 블록 (커서 파일이 없을 때). 기본 최근 약 하루
 *   COUNTERSIGN_MIRROR_MAX_GWEI     메인넷 가스 값 상한, 넘으면 이번 바퀴는 보내지 않음. 기본 2000
 *   COUNTERSIGN_MIRROR_HOME         커서 파일 폴더, 기본 ~/.config/countersign
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { KNOWN_EXPLORER, rpcUrlFor } from "@countersign/hsp";
import { createPublicClient, createWalletClient, formatEther, getAddress, http, parseAbi, parseGwei, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { REGISTRY_ABI } from "./evidence.js";
import { loadSecret } from "./keysource.js";
import { MirrorCursor, pollOnce, type SourceCall, type SourcePort, type TargetPort } from "./mainnet-mirror.js";

const SOURCE_CHAIN = 133;
const TARGET_CHAIN = 177;
const OWNER_ABI = parseAbi(["function owner() view returns (address)"]);

function addr(v: string | undefined, fallback: string): Address {
  const s = v || fallback;
  if (!/^0x[0-9a-fA-F]{40}$/.test(s)) throw new Error(`주소 형식이 아님: ${s}`);
  return getAddress(s);
}

async function main(): Promise<void> {
  if (process.env.COUNTERSIGN_MAINNET_MIRROR !== "1") {
    console.log("mainnet-mirror: 꺼짐 (COUNTERSIGN_MAINNET_MIRROR=1 일 때만 돈다)");
    return;
  }
  delete process.env.OURYN_DEV_MNEMONIC; // 이 프로세스는 개발 니모닉을 쓰지 않는다
  const sourceReg = addr(process.env.COUNTERSIGN_EVIDENCE_REGISTRY, "0xb811f8bD9C6D6987009f56bc4796fE794a744290");
  const targetReg = addr(process.env.COUNTERSIGN_MAINNET_REGISTRY, "0x32FBAD79912e4B0e7465bD63E06A536F1f841097");
  const intervalMs = Number(process.env.COUNTERSIGN_MIRROR_INTERVAL_MS || 15_000);
  const maxFee = parseGwei(process.env.COUNTERSIGN_MIRROR_MAX_GWEI || "2000");
  const home = process.env.COUNTERSIGN_MIRROR_HOME || join(homedir(), ".config", "countersign");

  const srcUrl = rpcUrlFor(SOURCE_CHAIN)!;
  const dstUrl = rpcUrlFor(TARGET_CHAIN)!;
  const src = createPublicClient({ transport: http(srcUrl, { timeout: 15_000 }) });
  const dst = createPublicClient({ transport: http(dstUrl, { timeout: 15_000 }) });
  if ((await src.getChainId()) !== SOURCE_CHAIN) throw new Error("원본 RPC가 HSK 테스트넷(133)이 아님");
  if ((await dst.getChainId()) !== TARGET_CHAIN) throw new Error("대상 RPC가 HSK 메인넷(177)이 아님");

  const account = privateKeyToAccount(loadSecret("OURYN_DEPLOYER_KEY", { cwd: home }) as Hex);
  const owner = await dst.readContract({ address: targetReg, abi: OWNER_ABI, functionName: "owner" });
  if (getAddress(owner) !== account.address) throw new Error(`배포 키 주소 ${account.address}가 메인넷 레지스트리 owner(${owner})가 아님`);
  const chain = { id: TARGET_CHAIN, name: "HashKey Chain", nativeCurrency: { name: "HSK", symbol: "HSK", decimals: 18 }, rpcUrls: { default: { http: [dstUrl] } } } as const;
  const wallet = createWalletClient({ account, chain, transport: http(dstUrl, { timeout: 15_000 }) });

  const source: SourcePort = {
    latestBlock: () => src.getBlockNumber(),
    async calls(from, to) {
      const logs = await src.getLogs({ address: sourceReg, fromBlock: from, toBlock: to });
      const seen = new Map<Hex, SourceCall>();
      for (const l of logs) {
        if (seen.has(l.transactionHash)) continue;
        const tx = await src.getTransaction({ hash: l.transactionHash });
        if (!tx.to || getAddress(tx.to) !== sourceReg) continue; // 레지스트리로 직접 간 거래만
        seen.set(l.transactionHash, { hash: l.transactionHash, block: l.blockNumber, index: l.transactionIndex, input: tx.input });
      }
      return [...seen.values()].sort((a, b) => (a.block === b.block ? a.index - b.index : a.block < b.block ? -1 : 1));
    },
  };

  const send = async (request: Parameters<typeof wallet.writeContract>[0]): Promise<Hex> => {
    const fees = await dst.estimateFeesPerGas();
    if ((fees.maxFeePerGas ?? 0n) > maxFee) throw new Error(`메인넷 가스 값이 상한(${formatEther(maxFee, "gwei")} gwei)보다 높음, 다음 바퀴에 다시`);
    const hash = await wallet.writeContract(request);
    const r = await dst.waitForTransactionReceipt({ hash, timeout: 120_000 });
    if (r.status !== "success") throw new Error(`메인넷 거래 실패 ${hash}`);
    return hash;
  };
  const target: TargetPort = {
    recorded: (h) => dst.readContract({ address: targetReg, abi: REGISTRY_ABI, functionName: "recorded", args: [h] }),
    policyHashOf: (a) => dst.readContract({ address: targetReg, abi: REGISTRY_ABI, functionName: "policyHashOf", args: [a] }),
    async registerAgent(agent, ph) {
      const { request } = await dst.simulateContract({ account, chain, address: targetReg, abi: REGISTRY_ABI, functionName: "registerAgent", args: [agent, ph] });
      return send(request);
    },
    async record(args) {
      const { request } = await dst.simulateContract({ account, chain, address: targetReg, abi: REGISTRY_ABI, functionName: "record", args });
      return send(request);
    },
  };

  const cursor = new MirrorCursor(join(home, "mainnet-mirror.json"));
  const fromEnv = process.env.COUNTERSIGN_MIRROR_FROM_BLOCK;
  const startBlock = (latest: bigint) => (fromEnv ? BigInt(fromEnv) : latest > 43_200n ? latest - 43_200n : 0n);
  const explorer = KNOWN_EXPLORER[TARGET_CHAIN];
  const bal = await dst.getBalance({ address: account.address });
  console.log(`mainnet-mirror: 켬 — 테스트넷 ${sourceReg} → 메인넷 ${targetReg}, 보내는 계정 ${account.address} (잔액 ${formatEther(bal)} HSK), ${intervalMs / 1000}초마다`);

  let stopping = false;
  for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => { stopping = true; console.log("mainnet-mirror: 끔"); process.exit(0); });
  while (!stopping) {
    try {
      const r = await pollOnce({
        source,
        target,
        cursor,
        startBlock,
        onEvent: (e) => {
          if (e.kind === "sent") console.log(`${new Date().toISOString()} 메인넷 ${e.method} ${e.key} ← 테스트넷 ${e.source}  ${explorer}/tx/${e.tx}`);
          else if (e.reason !== "already") console.log(`${new Date().toISOString()} 건너뜀 ${e.method} (${e.reason}) ${e.source}`);
        },
      });
      if (r.sent > 0) console.log(`${new Date().toISOString()} 이번 바퀴 보냄 ${r.sent}, 건너뜀 ${r.skipped}, 다음 블록 ${r.next}`);
    } catch (e) {
      // 결제와 무관한 부가 기록: 실패는 기록만 하고 다음 바퀴에 다시 (커서는 끝난 구간까지만 넘어가 있다)
      console.error(`${new Date().toISOString()} mainnet-mirror 오류: ${e instanceof Error ? (e as { shortMessage?: string }).shortMessage ?? e.message : String(e)}`);
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

main().catch((e) => {
  console.error(`mainnet-mirror: 시작 실패: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
