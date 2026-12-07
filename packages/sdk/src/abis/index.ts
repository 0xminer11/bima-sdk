import { erc20Abi } from "./erc20.js";
import { escrowAbi } from "./escrow.js";
import { strategyAbi } from "./strategy.js";
import { vaultAbi } from "./vault.js";

export { erc20Abi, escrowAbi, strategyAbi, vaultAbi };
export { LoanState, type LoanStateValue } from "./strategy.js";

/** Every ABI item the SDK knows, used to decode reverts and events. */
export const allAbis = [...vaultAbi, ...escrowAbi, ...strategyAbi, ...erc20Abi] as const;
