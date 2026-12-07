import { type Address, type ContractFunctionParameters, getAddress } from "viem";
import { erc20Abi, escrowAbi, strategyAbi, vaultAbi } from "../abis/index.js";
import type { LoanDetail, LoanListItem } from "../accountable/schemas.js";
import type { ChainId, Environment } from "../config/chains.js";
import type { ChainClients, ReadResult } from "../rpc/clients.js";
import type { TokenRef, VaultId } from "../types.js";
import { sameAddress } from "../util/index.js";
import type { ClaimedAddresses } from "./discovery.js";

/** A registry entry whose addresses are bound to the strategy on-chain. */
export interface VerifiedVault {
  id: VaultId;
  environment: Environment;
  chainId: ChainId;
  accountableId: number;
  name: string;
  contracts: { strategy: Address; vault: Address; escrow: Address };
  collateral: TokenRef;
  loanToken: TokenRef;
  shareDecimals: number;
  /** `round(duration/86400)` from Accountable, when present. */
  listTermDays?: number;
  /** Display-only hints from Accountable. */
  hints: { isPaused: boolean; tvlUsd: number | null };
}

export interface VerifyCandidate {
  id: VaultId;
  chainId: ChainId;
  strategy: Address;
  row: LoanListItem;
  detail: LoanDetail;
  claimed: ClaimedAddresses;
  termDays: number | undefined;
}

export interface VerifyOutcome {
  verified: VerifiedVault[];
  rejected: { id: VaultId; reason: string }[];
}

const CALLS_PER_VAULT = 11;

function callsFor(c: VerifyCandidate): ContractFunctionParameters[] {
  const { strategy } = c;
  const { vault, escrow, collateral, loanToken } = c.claimed;
  return [
    { address: strategy, abi: strategyAbi, functionName: "vault" },
    { address: strategy, abi: strategyAbi, functionName: "escrow" },
    { address: strategy, abi: strategyAbi, functionName: "loanState" },
    { address: escrow, abi: escrowAbi, functionName: "strategy" },
    { address: escrow, abi: escrowAbi, functionName: "share" },
    { address: vault, abi: vaultAbi, functionName: "asset" },
    { address: vault, abi: vaultAbi, functionName: "decimals" },
    { address: collateral, abi: erc20Abi, functionName: "decimals" },
    { address: collateral, abi: erc20Abi, functionName: "symbol" },
    { address: loanToken, abi: erc20Abi, functionName: "decimals" },
    { address: loanToken, abi: erc20Abi, functionName: "symbol" },
  ];
}

/**
 * Pure check of one vault's verification reads (§D2). Reads were made against Accountable's
 * claimed addresses; every claimed address must equal the on-chain binding, so after the
 * checks pass the addresses used are the on-chain ones.
 */
export function checkVerification(
  c: VerifyCandidate,
  r: readonly ReadResult[],
  environment: Environment,
): { ok: true; vault: VerifiedVault } | { ok: false; reason: string } {
  const get = <T>(i: number, label: string): T => {
    const x = r[i];
    if (!x || x.status !== "success") throw new Error(`${label} reverted or failed`);
    return x.result as T;
  };
  try {
    const onVault = get<Address>(0, "strategy.vault()");
    const onEscrow = get<Address>(1, "strategy.escrow()");
    get<number>(2, "strategy.loanState()");
    if (!sameAddress(onVault, c.claimed.vault))
      return {
        ok: false,
        reason: `strategy.vault() ${onVault} != Accountable share ${c.claimed.vault}`,
      };
    if (!sameAddress(onEscrow, c.claimed.escrow))
      return {
        ok: false,
        reason: `strategy.escrow() ${onEscrow} != Accountable escrow ${c.claimed.escrow}`,
      };
    const escStrategy = get<Address>(3, "escrow.strategy()");
    if (!sameAddress(escStrategy, c.strategy))
      return { ok: false, reason: `escrow.strategy() ${escStrategy} != strategy ${c.strategy}` };
    const escShare = get<Address>(4, "escrow.share()");
    if (!sameAddress(escShare, onVault))
      return { ok: false, reason: `escrow.share() ${escShare} != strategy.vault() ${onVault}` };
    const asset = get<Address>(5, "vault.asset()");
    if (!sameAddress(asset, c.claimed.collateral))
      return {
        ok: false,
        reason: `vault.asset() ${asset} != Accountable collateral ${c.claimed.collateral}`,
      };
    const shareDecimals = Number(get<number>(6, "vault.decimals()"));
    const collDecimals = Number(get<number>(7, "collateral.decimals()"));
    const collSymbol = get<string>(8, "collateral.symbol()");
    const loanDecimals = Number(get<number>(9, "loanToken.decimals()"));
    const loanSymbol = get<string>(10, "loanToken.symbol()");
    const name =
      c.detail.loan.display_name?.trim() ||
      c.row.loan_name?.trim() ||
      c.detail.on_chain_loan.vault.name;
    return {
      ok: true,
      vault: {
        id: c.id,
        environment,
        chainId: c.chainId,
        accountableId: c.row.id,
        name,
        contracts: {
          strategy: getAddress(c.strategy),
          vault: getAddress(onVault),
          escrow: getAddress(onEscrow),
        },
        collateral: {
          address: getAddress(asset),
          symbol: collSymbol || c.detail.on_chain_loan.vault_asset?.symbol || "",
          decimals: collDecimals,
        },
        loanToken: {
          address: c.claimed.loanToken,
          symbol: loanSymbol || c.detail.on_chain_loan.loan_token.symbol,
          decimals: loanDecimals,
        },
        shareDecimals,
        ...(c.termDays !== undefined ? { listTermDays: c.termDays } : {}),
        hints: { isPaused: c.row.is_paused === true, tvlUsd: c.row.tvl_in_usd ?? null },
      },
    };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}

/** Verifies every candidate of one chain with a single block-pinned multicall. */
export async function verifyChain(
  clients: ChainClients,
  chainId: ChainId,
  candidates: readonly VerifyCandidate[],
  environment: Environment,
): Promise<VerifyOutcome> {
  if (candidates.length === 0) return { verified: [], rejected: [] };
  const block = await clients.latestBlock(chainId);
  const calls = candidates.flatMap(callsFor);
  const results = await clients.readMany(chainId, calls, block.number);
  const out: VerifyOutcome = { verified: [], rejected: [] };
  candidates.forEach((c, i) => {
    const slice = results.slice(i * CALLS_PER_VAULT, (i + 1) * CALLS_PER_VAULT);
    const res = checkVerification(c, slice, environment);
    if (res.ok) out.verified.push(res.vault);
    else out.rejected.push({ id: c.id, reason: res.reason });
  });
  return out;
}
