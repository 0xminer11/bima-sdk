import { parseAbi } from "viem";

/** Vault: holds the collateral and is itself the ERC-20 share token (shares minted 1:1). */
export const vaultAbi = parseAbi([
  "function deposit(uint256 assets, address receiver) returns (uint256 shares)",
  "function previewDeposit(uint256 assets) view returns (uint256 shares)",
  "function maxDeposit(address controller) view returns (uint256 maxAssets)",
  "function asset() view returns (address)",
  "function requestRedeem(uint256 shares, address controller, address owner) returns (uint256 requestId)",
  "function redeem(uint256 shares, address receiver, address controller) returns (uint256 assets)",
  "function maxRedeem(address controller) view returns (uint256 maxShares)",
  "function maxWithdraw(address controller) view returns (uint256 maxAssets)",
  "function convertToAssets(uint256 shares) view returns (uint256)",
  "function balanceOf(address account) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 value) returns (bool)",
  "function decimals() view returns (uint8)",
  "event Deposit(address indexed sender, address indexed owner, uint256 assets, uint256 shares)",
  "event Withdraw(address indexed sender, address indexed receiver, address indexed owner, uint256 assets, uint256 shares)",
  "error RedeemNotAllowed()",
  "error ExceedsMaxRedeem()",
  "error InsufficientShares()",
  "error InsufficientAmount()",
  "error InsufficientLiquidity()",
  "error ExceedsRedeemLimit()",
  "error NoRedeemRequest()",
  "error SharesNotTransferable()",
] as const);
