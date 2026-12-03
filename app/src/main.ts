import { createClient, createAccount, generatePrivateKey } from "genlayer-js";
import * as D from "./disputes";

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const short = (a: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");
const same = (a: string, b: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
const txLink = (h: string) => `<a class="mono" target="_blank" rel="noopener" href="${D.EXPLORER}/tx/${h}">${short(h)}</a>`;
const toWei = (gen: number) => BigInt(Math.round(gen * 1e6)) * 10n ** 12n;

const reader = D.readClient();
let writer: D.Client | null = null;
let me = "";
let mode: "demoA" | "demoB" | "metamask" | "" = "";
let busy = false;

// ------------------------------------------------------------------ wallet
// Two throwaway demo parties so one person can play both sides of a dispute.
const DEMO_KEYS = { demoA: "gl-court-demo-a", demoB: "gl-court-demo-b" } as const;
const LAST = "gl-court-last";

async function fund(addr: string) {
  // studionet faucet RPC (test GEN only)
  await fetch(D.CHAIN.rpcUrls.default.http[0], {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sim_fundAccount", params: [addr, 10 ** 20] }),
  });
}

function demoAccount(which: "demoA" | "demoB") {
  let k = localStorage.getItem(DEMO_KEYS[which]) as `0x${string}` | null;
  const fresh = !k;
  if (!k) {
    k = generatePrivateKey();
    localStorage.setItem(DEMO_KEYS[which], k);
  }
  return { acct: createAccount(k), fresh };
}

async function useDemo(which: "demoA" | "demoB") {
  const { acct, fresh } = demoAccount(which);
  writer = createClient({ chain: D.CHAIN, account: acct });
  me = acct.address;
  mode = which;
  localStorage.setItem(LAST, which);
  if (fresh) await fund(me);
  await renderWallet();
  await loadDisputes();
}

async function useMetaMask() {
  const eth = (window as any).ethereum;
  if (!eth) return alert("MetaMask not found. Use a demo party instead.");
  const [addr] = await eth.request({ method: "eth_requestAccounts" });
  writer = createClient({ chain: D.CHAIN, account: addr, provider: eth } as any);
  await writer.connect("studionet"); // adds / switches to the GenLayer Studio network
  me = addr;
  mode = "metamask";
  localStorage.removeItem(LAST);
  await renderWallet();
  await loadDisputes();
}

const modeName = () => (mode === "demoA" ? "Demo party A" : mode === "demoB" ? "Demo party B" : "MetaMask");

async function renderWallet() {
  const w = $("#wallet");
  if (!me) {
    w.innerHTML = `<b>Connect to open, join or rule</b>
      <div class="btns"><button id="mm">MetaMask</button><button id="da" class="ghost">Demo party A</button><button id="db" class="ghost">Demo party B</button></div>
      <span class="small">Demo parties are throwaway studionet keys kept in this browser and auto-funded with test GEN, so you can play both sides.</span>`;
    $("#mm").onclick = () => useMetaMask().catch(err);
    $("#da").onclick = () => useDemo("demoA").catch(err);
    $("#db").onclick = () => useDemo("demoB").catch(err);
    return;
  }
  const [bal, credit] = await Promise.all([
    reader.getBalance({ address: me as D.Hex }).catch(() => 0n),
    D.getCredit(reader, me).catch(() => 0n),
  ]);
  const other = mode === "demoA" ? "demoB" : mode === "demoB" ? "demoA" : null;
  w.innerHTML = `<div><b>${modeName()}</b> <span class="mono">${esc(me)}</span></div>
    <div>Balance: <b>${D.fmtGen(bal)}</b> · Claimable: <b>${D.fmtGen(credit)}</b></div>
    <div class="btns">
      <button id="wd" ${credit > 0n ? "" : "disabled"}>Withdraw ${credit > 0n ? D.fmtGen(credit) : ""}</button>
      ${other ? `<button id="sw" class="ghost">Switch to ${other === "demoA" ? "party A" : "party B"}</button>` : ""}
      ${mode !== "metamask" ? `<button id="fund" class="ghost">Top up test GEN</button>` : ""}
      <button id="out" class="ghost">Disconnect</button>
    </div><div class="status" id="wallet-status"></div>
    <span class="small">Each write pays a small studionet fee in test GEN. Withdrawn GEN reaches your balance when the tx finalizes (a few minutes).</span>`;
  $("#out").onclick = () => { me = ""; writer = null; mode = ""; localStorage.removeItem(LAST); renderWallet(); loadDisputes(); };
  if (other) $("#sw").onclick = () => useDemo(other).catch(err);
  if (mode !== "metamask") $("#fund").onclick = async () => { await fund(me); renderWallet(); };
  $("#wd").onclick = () => run($("#wallet-status"), "Withdrawing", (cb) => D.withdraw(writer!, cb));
}

function err(e: unknown) {
  console.error(e);
  alert(String((e as Error)?.message ?? e).slice(0, 400));
}

/** Run a write, streaming tx hash + outcome into a status element, then refresh. */
async function run(el: HTMLElement, label: string, fn: (cb: (h: string) => void) => Promise<D.WriteResult>, slow = false) {
  if (!writer) return err("Connect a wallet first");
  if (busy) return;
  busy = true;
  const locked = Array.from(document.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
  locked.forEach((b) => (b.disabled = true));
  el.className = "status";
  el.innerHTML = mode === "metamask" ? `${label}… confirm in MetaMask` : `${label}… signing with the demo key`;
  try {
    const r = await fn((h) =>
      (el.innerHTML = `${label}… tx ${txLink(h)} sent, waiting for validator consensus${slow ? " — every validator is fetching the evidence and judging it, this takes a few minutes" : ""}`));
    el.className = `status ${r.ok ? "ok" : "err"}`;
    el.innerHTML = `${r.ok ? "Done" : "Contract rejected it"} — tx ${txLink(r.hash)}${r.ok ? "" : " (see the explorer for the reason)"}`;
  } catch (e) {
    el.className = "status err";
    el.textContent = String((e as Error)?.message ?? e).slice(0, 300);
  } finally {
    busy = false;
    locked.forEach((b) => (b.disabled = false));
    const msg = el.innerHTML, cls = el.className, id = el.id;
    await renderWallet().catch(() => {});
    await loadDisputes().catch(() => {});
    const again = document.getElementById(id); // card may have re-rendered
    if (again) { again.innerHTML = msg; again.className = cls; }
  }
}

// ---------------------------------------------------------------- disputes
const STATUS_LABEL: Record<D.Status, string> = {
  awaiting_respondent: "awaiting respondent",
  evidence: "evidence",
  ruled: "ruled",
  cancelled: "cancelled",
};

async function loadDisputes() {
  const box = $("#disputes");
  let list: D.Dispute[];
  try {
    try {
      list = await D.listDisputes(reader);
    } catch {
      await new Promise((r) => setTimeout(r, 2500)); // studionet reads can fail transiently
      list = await D.listDisputes(reader);
    }
  } catch (e) {
    box.innerHTML = `<p class="status err">Could not read the contract: ${esc(String((e as Error).message ?? e))}</p>`;
    return;
  }
  const onlyMine = $<HTMLInputElement>("#only-mine").checked;
  const shown = list.filter((d) => !onlyMine || same(d.claimant, me) || same(d.respondent, me));
  if (!shown.length) {
    box.innerHTML = `<p class="small">${onlyMine ? "You are not a party to any dispute yet." : "No disputes yet. Open the first one below."}</p>`;
    return;
  }
  const now = Date.now() / 1000;
  box.innerHTML = shown.map((d) => card(d, now)).join("");
  shown.forEach((d) => wire(d));
}

function evidenceList(d: D.Dispute) {
  if (!d.evidence.length) return `<p class="small">No evidence submitted yet.</p>`;
  return `<ol class="evidence">${d.evidence
    .map((e, i) => {
      const r = d.status === "ruled" && d.reachable.length === d.evidence.length
        ? d.reachable[i] ? `<span class="mark y" title="fetched by the leader">✓ read</span>` : `<span class="mark n" title="could not be fetched">✗ unreachable</span>`
        : "";
      return `<li><span class="who ${e.party}">E${i + 1} · ${e.party}</span>
        <a href="${esc(e.url)}" target="_blank" rel="noopener noreferrer">${esc(e.url)}</a> ${r}
        ${e.note ? `<div class="small">${esc(e.note)}</div>` : ""}</li>`;
    })
    .join("")}</ol>`;
}

function rulingBox(d: D.Dispute) {
  const p = D.payouts(d);
  const head: Record<string, string> = {
    CLAIMANT: "Ruled for the claimant",
    RESPONDENT: "Ruled for the respondent",
    SPLIT: `Split: ${d.claimant_share}% to the claimant / ${100 - d.claimant_share}% to the respondent`,
    VOID: "Void: evidence could not decide it, stakes refunded",
  };
  return `<div class="ruling ${d.outcome.toLowerCase()}">
    <div class="ruling-head"><b>${head[d.outcome] ?? d.outcome}</b><span class="small">validators' consensus ruling</span></div>
    <p>${esc(d.rationale)}</p>
    <div class="meta"><span>Claimant <span class="mono">${short(d.claimant)}</span> ← <b>${D.fmtGen(p.toClaimant)}</b></span>
      <span>Respondent <span class="mono">${short(d.respondent)}</span> ← <b>${D.fmtGen(p.toRespondent)}</b></span></div>
  </div>`;
}

function actions(d: D.Dispute, now: number) {
  const isC = same(d.claimant, me), isR = same(d.respondent, me);
  if (d.status === "awaiting_respondent") {
    if (isR)
      return `<div class="act"><label>Your side of the story <textarea id="resp-${d.id}" rows="2" minlength="10" maxlength="1500" placeholder="Why the agreement was met…"></textarea></label>
        <button id="join-${d.id}">Match ${D.fmtGen(d.stake)} &amp; join</button></div>`;
    if (isC) return `<div class="act"><span class="small">Waiting for the respondent to join.</span> <button id="cancel-${d.id}" class="ghost">Cancel &amp; refund</button></div>`;
    return me ? `<span class="small">Only the named respondent can join.</span>` : "";
  }
  if (d.status === "evidence") {
    const mineReady = isC ? d.ready_claimant : isR ? d.ready_respondent : true;
    const open = now <= d.evidence_deadline;
    const mineCount = d.evidence.filter((e) => (isC && e.party === "claimant") || (isR && e.party === "respondent")).length;
    let html = "";
    if ((isC || isR) && !mineReady && open) {
      html += mineCount < 3
        ? `<div class="act"><div class="inline"><input id="url-${d.id}" placeholder="https://public-link-to-evidence" />
            <input id="note-${d.id}" maxlength="280" placeholder="What it shows (optional)" />
            <button id="ev-${d.id}">Submit evidence</button></div>
            <span class="small">${3 - mineCount} of 3 evidence slots left for you.</span></div>`
        : `<span class="small">You used all 3 evidence slots.</span>`;
      html += `<div class="act"><button id="done-${d.id}" class="ghost">I'm done submitting evidence</button></div>`;
    }
    if (D.canRule(d, now))
      html += `<div class="act"><button id="rule-${d.id}" class="primary">Request AI ruling</button>
        <span class="small">${open ? "Both parties are done." : "Evidence window closed."} Anyone can trigger the ruling.</span></div>`;
    else
      html += `<span class="small">Ruling unlocks when both parties are done or at ${new Date(d.evidence_deadline * 1000).toLocaleString()}.
        Claimant ${d.ready_claimant ? "✓ done" : "… still adding"} · Respondent ${d.ready_respondent ? "✓ done" : "… still adding"}</span>`;
    return html;
  }
  return "";
}

function card(d: D.Dispute, now: number) {
  const role = same(d.claimant, me) ? "you are the claimant" : same(d.respondent, me) ? "you are the respondent" : "";
  return `<article class="card">
    <div class="card-top"><h3>#${d.id} · ${esc(d.title)}</h3><span class="pill ${d.status}">${STATUS_LABEL[d.status]}</span></div>
    <div class="meta"><span>Stake <b>${D.fmtGen(d.stake)}</b> each · pot <b>${D.fmtGen(d.stake * 2n)}</b></span>
      <span>Claimant <span class="mono">${short(d.claimant)}</span></span>
      <span>Respondent <span class="mono">${short(d.respondent)}</span></span>
      ${d.evidence_deadline ? `<span>Evidence until ${new Date(d.evidence_deadline * 1000).toLocaleString()}</span>` : `<span>Window ${Math.round(d.window / 60)} min after joining</span>`}
      ${role ? `<span class="you">${role}</span>` : ""}</div>
    <details open><summary>Agreement</summary><p class="terms">${esc(d.terms)}</p></details>
    <div class="statements">
      <div><b>Claimant:</b> ${esc(d.claim)}</div>
      <div><b>Respondent:</b> ${d.response ? esc(d.response) : `<span class="small">not joined yet</span>`}</div>
    </div>
    ${d.status !== "awaiting_respondent" && d.status !== "cancelled" ? `<div><b class="small">Evidence</b>${evidenceList(d)}</div>` : ""}
    ${d.status === "ruled" ? rulingBox(d) : ""}
    ${actions(d, now)}
    <div class="status" id="st-${d.id}"></div>
  </article>`;
}

function wire(d: D.Dispute) {
  const st = () => $(`#st-${d.id}`);
  const on = (id: string, fn: () => void) => {
    const el = document.getElementById(`${id}-${d.id}`);
    if (el) el.onclick = fn;
  };
  on("join", () => {
    const r = (document.getElementById(`resp-${d.id}`) as HTMLTextAreaElement).value.trim();
    if (r.length < 10) return err("Write at least 10 characters for your side");
    run(st(), "Joining", (cb) => D.joinDispute(writer!, d.id, r, d.stake, cb));
  });
  on("cancel", () => run(st(), "Cancelling", (cb) => D.cancelDispute(writer!, d.id, cb)));
  on("ev", () => {
    const url = (document.getElementById(`url-${d.id}`) as HTMLInputElement).value.trim();
    const note = (document.getElementById(`note-${d.id}`) as HTMLInputElement).value.trim();
    if (!/^https:\/\/\S+$/.test(url)) return err("Evidence must be a public https:// link");
    run(st(), "Submitting evidence", (cb) => D.submitEvidence(writer!, d.id, url, note, cb));
  });
  on("done", () => run(st(), "Closing your evidence", (cb) => D.closeEvidence(writer!, d.id, cb)));
  on("rule", () => run(st(), "Requesting the AI ruling", (cb) => D.requestRuling(writer!, d.id, cb), true));
}

// -------------------------------------------------------------------- open
$<HTMLFormElement>("#open-form").onsubmit = (ev) => {
  ev.preventDefault();
  const f = new FormData(ev.target as HTMLFormElement);
  const respondent = String(f.get("respondent")).trim();
  if (same(respondent, me)) return err("The respondent must be a different address");
  run($("#open-status"), "Opening dispute", (cb) =>
    D.openDispute(writer!, {
      respondent,
      title: String(f.get("title")).trim(),
      terms: String(f.get("terms")).trim(),
      claim: String(f.get("claim")).trim(),
      windowSeconds: Math.max(10, Number(f.get("minutes"))) * 60,
      stakeWei: toWei(Number(f.get("stake"))),
    }, cb),
  );
};

$("#use-other").onclick = () => {
  const other = mode === "demoB" ? "demoA" : "demoB";
  const { acct, fresh } = demoAccount(other);
  $<HTMLInputElement>("[name=respondent]").value = acct.address;
  if (fresh) fund(acct.address);
};
$("#refresh").onclick = () => loadDisputes();
$<HTMLInputElement>("#only-mine").onchange = () => loadDisputes();
const cl = $<HTMLAnchorElement>("#contract-link");
cl.href = `${D.EXPLORER}/address/${D.CONTRACT_ADDRESS}`;
cl.textContent = short(D.CONTRACT_ADDRESS);
(async () => {
  const last = localStorage.getItem(LAST) as "demoA" | "demoB" | null;
  if (last) await useDemo(last).catch(() => renderWallet());
  else { await renderWallet(); await loadDisputes(); }
})();
