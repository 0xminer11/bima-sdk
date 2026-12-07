/**
 * Reference UI for a wallet integrating Bima vaults: list with the four filters, deposit,
 * claim, repay and redeem. Deliberately plain: the point is the integration, not the styling.
 *
 * Partner-checklist items are marked "CHECKLIST" below.
 */
import {
  formatAmount,
  type PlanWarning,
  type TxPlan,
  type VaultFilter,
  type VaultSummary,
} from "@bima/vaults-sdk";
import { useBimaExecute, useBimaPlan, useBimaVault, useBimaVaults } from "@bima/vaults-sdk-react";
import { useState } from "react";
import type { Address } from "viem";
import { useAccount, useConnect, useDisconnect } from "wagmi";

const FILTERS: VaultFilter[] = ["deposit-open", "loan-not-accepted", "claim-open", "redeem-open"];
const fmt = (v: bigint | undefined, d: number) =>
  v === undefined ? "-" : formatAmount(v, d, { maxFractionDigits: 6 });
const when = (s?: number) => (s ? new Date(s * 1000).toLocaleString() : "-");

const WARNING_TEXT: Record<PlanWarning, string> = {
  CLAIM_LOCKS_ALL_SHARES:
    "Claiming moves ALL vault shares in your wallet into the escrow until you repay the loan.",
  RECLAIM_DEADLINE:
    "The borrower has repaid. Repay before the reclaim deadline, or your locked shares can be taken.",
  REDEEM_NOT_OPEN_YET:
    "Redemption isn't open yet: this plan only repays your loan. Redeem once the borrower repays.",
  PRICE_DISPLAY_ONLY:
    "USD values are indicative (from Accountable) and not used for the transaction.",
};

export function App() {
  const { address, isConnected } = useAccount();
  const { connect, connectors } = useConnect();
  const { disconnect } = useDisconnect();
  const [filters, setFilters] = useState<VaultFilter[]>([]);
  const [onlyMine, setOnlyMine] = useState(false);
  const [selected, setSelected] = useState<string>();

  const vaults = useBimaVaults({
    filter: filters,
    ...(address ? { account: address } : {}),
    onlyMine: onlyMine && !!address,
  });

  return (
    <main
      style={{
        fontFamily: "system-ui, sans-serif",
        maxWidth: 1100,
        margin: "24px auto",
        padding: 16,
      }}
    >
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h1 style={{ fontSize: 22 }}>Bima vaults (Monad testnet)</h1>
        {isConnected ? (
          <span>
            {address} <button onClick={() => disconnect()}>Disconnect</button>
          </span>
        ) : (
          connectors.map((c) => (
            <button key={c.uid} onClick={() => connect({ connector: c })}>
              Connect {c.name}
            </button>
          ))
        )}
      </header>

      <section style={{ display: "flex", gap: 16, margin: "12px 0", flexWrap: "wrap" }}>
        {FILTERS.map((f) => (
          <label key={f}>
            <input
              type="checkbox"
              checked={filters.includes(f)}
              onChange={(e) =>
                setFilters((xs) => (e.target.checked ? [...xs, f] : xs.filter((x) => x !== f)))
              }
            />{" "}
            {f}
          </label>
        ))}
        <label>
          <input
            type="checkbox"
            checked={onlyMine}
            disabled={!address}
            onChange={(e) => setOnlyMine(e.target.checked)}
          />{" "}
          only mine
        </label>
      </section>

      {vaults.error && (
        <p style={{ color: "crimson" }}>
          {vaults.error.code}: {vaults.error.message}
        </p>
      )}
      {vaults.isLoading && <p>Loading vaults…</p>}
      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead>
          <tr style={{ textAlign: "left" }}>
            <th>Vault</th>
            <th>Collateral</th>
            <th>Status</th>
            <th>Actions</th>
            <th>Your shares</th>
          </tr>
        </thead>
        <tbody>
          {vaults.data?.map((v) => (
            <tr
              key={v.id}
              onClick={() => setSelected(v.id)}
              style={{ cursor: "pointer", background: v.id === selected ? "#eef" : undefined }}
            >
              <td>{v.name}</td>
              <td>{v.collateral.symbol}</td>
              <td>
                {v.status}
                {v.redeemReason ? ` (${v.redeemReason})` : ""}
                {v.stale ? " · stale registry" : ""}
              </td>
              <td>
                {Object.entries(v.can)
                  .filter(([, ok]) => ok)
                  .map(([k]) => k)
                  .join(", ") || "-"}
              </td>
              <td>
                {v.user ? fmt(v.user.walletShares + v.user.lockedShares, v.shareDecimals) : "-"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {selected && <VaultPanel id={selected} account={address} />}
    </main>
  );
}

function VaultPanel({ id, account }: { id: string; account: Address | undefined }) {
  const vault = useBimaVault(id, { account });
  const v = vault.data;
  if (!v) return <p>{vault.error ? `${vault.error.code}: ${vault.error.message}` : "Loading…"}</p>;
  const u = v.user;
  return (
    <section style={{ marginTop: 24, padding: 16, border: "1px solid #ccc", borderRadius: 8 }}>
      <h2 style={{ fontSize: 18 }}>
        {v.name} · {v.status}
      </h2>
      <p>
        Term {v.terms.termDays} days · LTV {v.terms.ltvBps / 100}% · min deposit{" "}
        {fmt(v.terms.minDeposit, v.collateral.decimals)} {v.collateral.symbol} · filled{" "}
        {fmt(v.capacity.filled, v.collateral.decimals)} /{" "}
        {fmt(v.capacity.max, v.collateral.decimals)}
      </p>
      <p>
        Deposits close {when(v.deadlines.depositClosesAt)} · accept by {when(v.deadlines.acceptBy)}{" "}
        · matures {when(v.deadlines.maturesAt)}
        {/* CHECKLIST: show the reclaim deadline once the borrower has repaid */}
        {v.deadlines.reclaimAfter && (
          <strong style={{ color: "crimson" }}>
            {" "}
            · reclaim after {when(v.deadlines.reclaimAfter)}
          </strong>
        )}
      </p>
      {u && (
        <p>
          Wallet {fmt(u.walletShares, v.shareDecimals)} · locked{" "}
          {fmt(u.lockedShares, v.shareDecimals)} · claimable{" "}
          {fmt(u.claimable, v.loanToken.decimals)} · owed {fmt(u.owed, v.loanToken.decimals)}{" "}
          {v.loanToken.symbol} · loan {u.loanStatus}
          {/* CHECKLIST: USD values are display-only */}
          {u.valueUsd.value !== null && ` · ≈ $${u.valueUsd.value.toFixed(2)} (indicative)`}
        </p>
      )}
      {!account ? (
        <p>Connect a wallet to act.</p>
      ) : (
        <div style={{ display: "grid", gap: 16 }}>
          {v.can.deposit && <DepositAction v={v} account={account} />}
          {v.can.claim && (
            <SimpleAction v={v} account={account} action="claim" label="Claim loan" />
          )}
          {v.can.repay && (u?.owed ?? 0n) > 0n && (
            <SimpleAction v={v} account={account} action="repay" label="Repay" />
          )}
          {(v.can.redeem || v.can.repay) && (
            <SimpleAction v={v} account={account} action="redeem" label="Get collateral back" />
          )}
        </div>
      )}
    </section>
  );
}

function DepositAction({ v, account }: { v: VaultSummary; account: Address }) {
  const [amount, setAmount] = useState("");
  const plan = useBimaPlan("deposit", amount ? { vaultId: v.id, account, amount } : undefined);
  return (
    <div>
      <h3 style={{ fontSize: 16 }}>Deposit {v.collateral.symbol}</h3>
      <input
        placeholder={`amount in ${v.collateral.symbol}`}
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
      />
      <PlanView plan={plan.data} error={plan.error} building={plan.isFetching} />
    </div>
  );
}

function SimpleAction({
  v,
  account,
  action,
  label,
}: {
  v: VaultSummary;
  account: Address;
  action: "claim" | "repay" | "redeem";
  label: string;
}) {
  const [open, setOpen] = useState(false);
  const plan = useBimaPlan(action, open ? { vaultId: v.id, account } : undefined);
  return (
    <div>
      <h3 style={{ fontSize: 16 }}>
        {label} <button onClick={() => setOpen((o) => !o)}>{open ? "hide" : "prepare"}</button>
      </h3>
      {open && <PlanView plan={plan.data} error={plan.error} building={plan.isFetching} />}
    </div>
  );
}

function PlanView({
  plan,
  error,
  building,
}: {
  plan?: TxPlan;
  error: { code: string; message: string } | null;
  building: boolean;
}) {
  const exec = useBimaExecute();
  const [ack, setAck] = useState(false);
  if (error)
    return (
      <p style={{ color: "crimson" }}>
        {error.code}: {error.message}
      </p>
    );
  if (!plan) return building ? <p>Building plan…</p> : null;
  // CHECKLIST: CLAIM_LOCKS_ALL_SHARES must be shown (and acknowledged) before signing
  const needsAck = plan.warnings.includes("CLAIM_LOCKS_ALL_SHARES");
  return (
    <div style={{ background: "#fafafa", padding: 12, borderRadius: 6 }}>
      {plan.warnings.map((w) => (
        <p key={w} style={{ color: w === "PRICE_DISPLAY_ONLY" ? "#555" : "#b45309" }}>
          ⚠ {WARNING_TEXT[w]}
        </p>
      ))}
      <ol>
        {plan.steps.map((s, i) => (
          <li key={i}>
            {s.description} <code style={{ fontSize: 11 }}>→ {s.to}</code>
          </li>
        ))}
      </ol>
      {needsAck && (
        <label>
          <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> I
          understand all my wallet shares will be locked
        </label>
      )}
      <div>
        <button
          disabled={exec.status === "pending" || (needsAck && !ack)}
          onClick={() => void exec.execute(plan).catch(() => {})}
        >
          {exec.status === "pending"
            ? `Sending… (${exec.step}/${plan.steps.length} confirmed)`
            : "Sign & send"}
        </button>
      </div>
      {exec.status === "success" && (
        <p style={{ color: "green" }}>Done: {exec.hashes.join(", ")}</p>
      )}
      {exec.error && (
        <p style={{ color: "crimson" }}>
          {exec.error.code}: {exec.error.message}
        </p>
      )}
    </div>
  );
}
