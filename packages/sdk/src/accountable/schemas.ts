/**
 * Accountable response schemas. Built with `zod/mini` (tree-shakable). Every object is a
 * `looseObject` (zod's passthrough: unknown keys are kept), so Accountable can add fields
 * without breaking parsing.
 */
import * as z from "zod/mini";

const nullableNumber = z.optional(z.nullable(z.number()));
const nullableString = z.optional(z.nullable(z.string()));
const nullableBool = z.optional(z.nullable(z.boolean()));
const numeric = z.union([z.string(), z.number()]);
const nullableNumeric = z.optional(z.nullable(numeric));
/** Upper bounds on untrusted arrays (defense in depth against oversized responses). */
const MAX_ROWS = 5_000;
const rows = () => z.array(z.unknown()).check(z.maxLength(MAX_ROWS));

/** A row of `GET /loan` (any of the four buckets). Lenient on display fields. */
export const loanListItemSchema = z.looseObject({
  id: z.number(),
  chain_id: z.number(),
  loan_address: z.string(),
  loan_name: nullableString,
  company_name: nullableString,
  company_logo: nullableString,
  loan_state: nullableNumber,
  permissionLevel: z.number(),
  loan_implementation: z.string(),
  visible: z.boolean(),
  asset_symbol: nullableString,
  asset_decimals: nullableNumber,
  asset_address: nullableString,
  loan_token_symbol: nullableString,
  loan_token_decimals: nullableNumber,
  loan_token_address: nullableString,
  tvl: nullableNumber,
  tvl_in_usd: nullableNumber,
  capacity: nullableNumber,
  debt_usd: nullableNumber,
  effective_ltv: nullableNumber,
  max_ltv: nullableNumber,
  can_deposit: z.optional(z.boolean()),
  is_paused: z.optional(z.boolean()),
  deposit_closes_at: nullableNumber,
  matures_at: nullableNumber,
  duration: nullableNumber,
});
export type LoanListItem = z.infer<typeof loanListItemSchema>;

/** Envelope of `GET /loan`. Rows are validated one by one so a single bad row is dropped, not fatal. */
export const loanListResponseSchema = z.looseObject({
  items: rows(),
  featured_items: z._default(rows(), []),
  pre_deposit_items: z._default(rows(), []),
  private_items: z._default(rows(), []),
  total_count: z.optional(z.number()),
});

/** `GET /loan/{chainId}/{strategy}` */
export const loanDetailSchema = z.looseObject({
  loan: z.looseObject({
    id: z.number(),
    chain_id: z.number(),
    loan_address: z.string(),
    escrow_address: z.string(),
    company_name: nullableString,
    display_name: nullableString,
    loan_implementation: z.string(),
    visible: z.boolean(),
  }),
  loan_computed: z.looseObject({
    tvl: nullableNumber,
    tvl_in_usd: nullableNumber,
    lenders_addresses: z._default(z.array(z.string()).check(z.maxLength(100_000)), []),
    can_deposit: z.optional(z.boolean()),
  }),
  on_chain_loan: z.looseObject({
    loan: z.looseObject({
      loanState: z.number(),
      loan: z.looseObject({
        depositPeriod: numeric,
        duration: numeric,
        maxCapacity: numeric,
        minDeposit: numeric,
        startTime: numeric,
        termsSetTime: numeric,
      }),
    }),
    loan_token: z.looseObject({ address: z.string(), decimals: z.number(), symbol: z.string() }),
    vault: z.looseObject({
      asset: z.string(),
      name: z.string(),
      share: z.string(),
      symbol: z.optional(z.string()),
      totalSupply: z.optional(numeric),
    }),
    vault_asset: z.optional(z.looseObject({ decimals: z.number(), symbol: z.string() })),
  }),
});
export type LoanDetail = z.infer<typeof loanDetailSchema>;

/** `GET /loan/{id}/overview?user_address=` */
export const overviewSchema = z.looseObject({
  total_invested: nullableNumeric,
  total_invested_in_usd: nullableNumber,
  realized_pnl_usd: nullableNumber,
  unrealized_pnl_usd: nullableNumber,
  total_pnl_usd: nullableNumber,
  value_is_current: nullableBool,
});
export type Overview = z.infer<typeof overviewSchema>;

/** `GET /loan/{id}/escrow/position?user_address=` */
export const escrowPositionSchema = z.looseObject({
  shares_held: nullableNumeric,
  shares_decimals: nullableNumber,
  loan_claimed: nullableNumeric,
  /** NOTE: 0 on loans that are borrowed but unpaid — this is not "owed". */
  pending_loan: nullableNumeric,
  loan_token_decimals: nullableNumber,
  can_claim: nullableBool,
  can_repay: nullableBool,
  reclaimed: nullableBool,
});
export type EscrowPosition = z.infer<typeof escrowPositionSchema>;

/** `GET /loan/{id}/escrow/phases?user_address=` */
export const escrowPhasesSchema = z.looseObject({
  loan_token_decimals: nullableNumber,
  phases: z
    .array(
      z.looseObject({
        key: z.string(),
        status: z.enum(["DONE", "IN_PROGRESS", "UPCOMING"]),
        date: nullableNumber,
        your_share: nullableNumeric,
        amount: nullableNumeric,
        amount_owed: nullableNumeric,
      }),
    )
    .check(z.maxLength(50)),
});
export type EscrowPhases = z.infer<typeof escrowPhasesSchema>;
