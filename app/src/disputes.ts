// Typed wrapper around the DisputeResolver Intelligent Contract.
// Shared by the browser UI (src/main.ts) and the scripted end-to-end run
// (scripts/e2e.ts), so the scripted cycle exercises the same code path.
import { createClient } from "genlayer-js";
import { studionet } from "genlayer-js/chains";
import { TransactionStatus } from "genlayer-js/types";

export const CONTRACT_ADDRESS = "0xB5A0e74224Ed07d81974fC36491FF1520B0656C0" as const;
export const EXPLORER = "https://explorer-studio.genlayer.com";
export const CHAIN = studionet;

export type Client = ReturnType<typeof createClient>;
export type Hex = `0x${string}`;
export type Status = "awaiting_respondent" | "evidence" | "ruled" | "cancelled";
export type Outcome = "" | "CLAIMANT" | "RESPONDENT" | "SPLIT" | "VOID";

export interface Evidence {
  party: "claimant" | "respondent";
  url: string;
  note: string;
}

export interface Dispute {
  id: string;
  claimant: string;
  respondent: string;
  title: string;
  terms: string;
  claim: string;
  response: string;
  stake: bigint; // wei, per party
  window: number; // seconds
  evidence_deadline: number; // unix seconds, 0 until the respondent joins
  status: Status;
  evidence: Evidence[];
  ready_claimant: boolean;
  ready_respondent: boolean;
  outcome: Outcome;
  claimant_share: number; // % of the pot
  rationale: string;
  reachable: boolean[];
  ruled_at: number;
}

export interface Ruling {
  outcome: Outcome;
  claimant_share: number;
  rationale: string;
  reachable: boolean[];
}

/** Read-only client: talks straight to the studionet RPC, no wallet needed. */
export function readClient(): Client {
  return createClient({ chain: studionet });
}

const toObj = (v: unknown): Record<string, any> =>
  v instanceof Map ? Object.fromEntries(v as Map<string, unknown>) : (v as any);

function normDispute(raw: unknown): Dispute {
  const d = toObj(raw);
  return {
    id: String(d.id),
    claimant: String(d.claimant),
    respondent: String(d.respondent),
    title: String(d.title),
    terms: String(d.terms),
    claim: String(d.claim),
    response: String(d.response ?? ""),
    stake: BigInt(d.stake),
    window: Number(d.window),
    evidence_deadline: Number(d.evidence_deadline),
    status: d.status,
    evidence: Array.from(d.evidence ?? []).map((e) => {
      const o = toObj(e);
      return { party: o.party, url: String(o.url), note: String(o.note ?? "") };
    }),
    ready_claimant: !!d.ready_claimant,
    ready_respondent: !!d.ready_respondent,
    outcome: (d.outcome ?? "") as Outcome,
    claimant_share: Number(d.claimant_share ?? 0),
    rationale: String(d.rationale ?? ""),
    reachable: Array.from(d.reachable ?? []).map(Boolean),
    ruled_at: Number(d.ruled_at ?? 0),
  };
}

async function read(c: Client, functionName: string, args: any[] = []) {
  return c.readContract({ address: CONTRACT_ADDRESS, functionName, args });
}

export async function getDispute(c: Client, id: string): Promise<Dispute> {
  return normDispute(await read(c, "get_dispute", [id]));
}

export async function disputeCount(c: Client): Promise<number> {
  return Number(await read(c, "dispute_count"));
}

/** All disputes, newest first, read in pages of 50. */
export async function listDisputes(c: Client): Promise<Dispute[]> {
  const n = await disputeCount(c);
  const out: Dispute[] = [];
  for (let start = 0; start < n; start += 50) {
    const page = Array.from((await read(c, "list_disputes", [start, 50])) as any[]);
    out.push(...page.map(normDispute));
  }
  return out.reverse();
}

export async function getCredit(c: Client, account: string): Promise<bigint> {
  return BigInt((await read(c, "get_credit", [account])) as any);
}

/** Can the ruling be requested now? (mirrors the contract's rule) */
export const canRule = (d: Dispute, nowSec = Date.now() / 1000) =>
  d.status === "evidence" && ((d.ready_claimant && d.ready_respondent) || nowSec > d.evidence_deadline);

/** Payout split of the pot for a ruled dispute. */
export function payouts(d: Dispute) {
  const pot = d.stake * 2n;
  const toClaimant = (pot * BigInt(d.claimant_share)) / 100n;
  return { pot, toClaimant, toRespondent: pot - toClaimant };
}

// ------------------------------------------------------------------ writes
export interface WriteResult {
  hash: Hex;
  receipt: any;
  ok: boolean; // execution finished without a contract error
}

async function write(
  c: Client,
  functionName: string,
  args: any[],
  value: bigint = 0n,
  onHash?: (h: Hex) => void,
): Promise<WriteResult> {
  let fees: any;
  try {
    fees = await c.estimateTransactionFees();
  } catch {
    fees = undefined; // studionet may not enforce a fee policy
  }
  const hash = (await c.writeContract({
    address: CONTRACT_ADDRESS,
    functionName,
    args,
    value,
    ...(fees ? { fees: { distribution: fees.distribution, feeValue: fees.feeValue } } : {}),
  })) as Hex;
  onHash?.(hash);
  // A ruling fetches every evidence page and runs an LLM on each validator:
  // allow several minutes.
  const receipt = await c.waitForTransactionReceipt({
    hash: hash as any,
    status: TransactionStatus.ACCEPTED,
    interval: 5000,
    retries: 150,
  });
  const exec = (receipt as any)?.txExecutionResultName;
  return { hash, receipt, ok: exec === "FINISHED_WITH_RETURN" };
}

export interface OpenParams {
  respondent: string;
  title: string;
  terms: string;
  claim: string;
  windowSeconds: number;
  stakeWei: bigint;
}

export const openDispute = (c: Client, p: OpenParams, onHash?: (h: Hex) => void) =>
  write(c, "open_dispute", [p.respondent, p.title, p.terms, p.claim, p.windowSeconds], p.stakeWei, onHash);

export const joinDispute = (c: Client, id: string, response: string, stakeWei: bigint, onHash?: (h: Hex) => void) =>
  write(c, "join_dispute", [id, response], stakeWei, onHash);

export const cancelDispute = (c: Client, id: string, onHash?: (h: Hex) => void) =>
  write(c, "cancel_dispute", [id], 0n, onHash);

export const submitEvidence = (c: Client, id: string, url: string, note: string, onHash?: (h: Hex) => void) =>
  write(c, "submit_evidence", [id, url, note], 0n, onHash);

export const closeEvidence = (c: Client, id: string, onHash?: (h: Hex) => void) =>
  write(c, "close_evidence", [id], 0n, onHash);

/** The AI step: validators fetch the evidence and must agree on the outcome. */
export const requestRuling = (c: Client, id: string, onHash?: (h: Hex) => void) =>
  write(c, "request_ruling", [id], 0n, onHash);

export const withdraw = (c: Client, onHash?: (h: Hex) => void) => write(c, "withdraw", [], 0n, onHash);

export const fmtGen = (wei: bigint) => {
  const s = (Number(wei) / 1e18).toLocaleString("en-US", { maximumFractionDigits: 4 });
  return `${s} GEN`;
};
