// Scripted open -> join -> evidence -> AI ruling -> withdraw cycle on studionet,
// using the same src/disputes.ts functions the web app calls.
//
//   CLAIMANT_KEY_FILE=... RESPONDENT_KEY_FILE=... npm run e2e
//
// Key files hold throwaway studionet private keys (never commit them).
import { readFileSync, writeFileSync } from "node:fs";
import { createClient, createAccount } from "genlayer-js";
import * as D from "../src/disputes";

const RAW = "https://raw.githubusercontent.com/kashyapjii/genlayer-dispute-resolver/main/examples/quickstart-case";
const key = (f: string) => {
  const k = readFileSync(f, "utf8").trim();
  return (k.startsWith("0x") ? k : `0x${k}`) as `0x${string}`;
};
const claimant = createAccount(key(process.env.CLAIMANT_KEY_FILE!));
const respondent = createAccount(key(process.env.RESPONDENT_KEY_FILE!));
const log: Record<string, any> = { claimant: claimant.address, respondent: respondent.address, txs: {} };
const save = () =>
  writeFileSync(process.env.OUT ?? "e2e-result.json", JSON.stringify(log, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));

const fund = (a: string) =>
  fetch("https://studio.genlayer.com/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sim_fundAccount", params: [a, 10 ** 20] }),
  });

const asC = createClient({ chain: D.CHAIN, account: claimant });
const asR = createClient({ chain: D.CHAIN, account: respondent });
const reader = D.readClient();

async function step(name: string, p: Promise<D.WriteResult>) {
  const r = await p;
  log.txs[name] = { hash: r.hash, ok: r.ok, exec: r.receipt?.txExecutionResultName, consensus: r.receipt?.result_name };
  console.log(name, r.ok ? "ok" : "FAILED", r.hash);
  save();
  if (!r.ok) throw new Error(`${name} failed`);
  return r;
}

async function main() {
  await fund(claimant.address);
  await fund(respondent.address);
  const stake = 10n ** 17n; // 0.1 GEN each
  const before = await D.disputeCount(reader);

  await step("open", D.openDispute(asC, {
    respondent: respondent.address,
    title: "Quickstart guide delivered without a troubleshooting section",
    terms:
      "The writer delivers a Quickstart guide for the open-source tinyq CLI. The guide must contain " +
      "(1) the install command, (2) at least two usage examples, and (3) a 'Troubleshooting' section " +
      "covering at least two common errors. Each party stakes the same amount.",
    claim: "The delivered guide has no troubleshooting section at all, so requirement (3) was not met.",
    windowSeconds: 3600,
    stakeWei: stake,
  }));
  const id = String(before);
  log.disputeId = id;

  await step("join", D.joinDispute(asR, id, "I delivered the full guide on time as agreed and the client confirmed receipt.", stake));
  await step("evidence_claimant", D.submitEvidence(asC, id, `${RAW}/delivered-quickstart.md`, "The guide exactly as delivered"));
  await step("evidence_respondent_1", D.submitEvidence(asR, id, `${RAW}/delivery-note.md`, "My delivery note"));
  await step("evidence_respondent_2", D.submitEvidence(asR, id, `${RAW}/missing-file.md`, "Client's approval (link)"));
  await step("close_claimant", D.closeEvidence(asC, id));
  await step("close_respondent", D.closeEvidence(asR, id));
  await step("ruling", D.requestRuling(asR, id)); // anyone may trigger; here the respondent does

  const d = await D.getDispute(reader, id);
  log.ruling = { outcome: d.outcome, claimant_share: d.claimant_share, rationale: d.rationale, reachable: d.reachable, status: d.status };
  console.log("ruling", log.ruling);
  save();

  for (const [who, c, acct] of [["claimant", asC, claimant], ["respondent", asR, respondent]] as const) {
    const credit = await D.getCredit(reader, acct.address);
    log[`credit_${who}`] = credit;
    if (credit > 0n) await step(`withdraw_${who}`, D.withdraw(c));
    log[`credit_${who}_after`] = await D.getCredit(reader, acct.address);
  }
  save();
  console.log(JSON.stringify(log, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));
}
main().catch((e) => {
  log.error = String(e?.message ?? e);
  save();
  console.error(e);
  process.exit(1);
});
