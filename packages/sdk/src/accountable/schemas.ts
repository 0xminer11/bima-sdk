import { z } from "zod";

const nullableNumber = z.number().nullable().optional();
const nullableString = z.string().nullable().optional();
const numeric = z.union([z.string(), z.number()]);

/** A row of `GET /loan` (any of the four buckets). Lenient on display fields. */
export const loanListItemSchema = z
  .object({
    id: z.number(),
    chain_id: z.number(),
    loan_address: z.string(),
    loan_name: z.string().nullable().optional(),
    company_name: z.string().nullable().optional(),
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
    can_deposit: z.boolean().optional(),
    is_paused: z.boolean().optional(),
    deposit_closes_at: nullableNumber,
    matures_at: nullableNumber,
    duration: nullableNumber,
  })
  .passthrough();
export type LoanListItem = z.infer<typeof loanListItemSchema>;

/** Envelope of `GET /loan`. Rows are validated one by one so a single bad row is dropped, not fatal. */
export const loanListResponseSchema = z
  .object({
    items: z.array(z.unknown()),
    featured_items: z.array(z.unknown()).optional().default([]),
    pre_deposit_items: z.array(z.unknown()).optional().default([]),
    private_items: z.array(z.unknown()).optional().default([]),
    total_count: z.number().optional(),
  })
  .passthrough();

/** `GET /loan/{chainId}/{strategy}` */
export const loanDetailSchema = z
  .object({
    loan: z
      .object({
        id: z.number(),
        chain_id: z.number(),
        loan_address: z.string(),
        escrow_address: z.string(),
        company_name: z.string().nullable().optional(),
        display_name: nullableString,
        loan_implementation: z.string(),
        visible: z.boolean(),
      })
      .passthrough(),
    loan_computed: z
      .object({
        tvl: nullableNumber,
        tvl_in_usd: nullableNumber,
        lenders_addresses: z.array(z.string()).optional().default([]),
        can_deposit: z.boolean().optional(),
      })
      .passthrough(),
    on_chain_loan: z
      .object({
        loan: z
          .object({
            loanState: z.number(),
            loan: z
              .object({
                depositPeriod: numeric,
                duration: numeric,
                maxCapacity: numeric,
                minDeposit: numeric,
                startTime: numeric,
                termsSetTime: numeric,
              })
              .passthrough(),
          })
          .passthrough(),
        loan_token: z
          .object({ address: z.string(), decimals: z.number(), symbol: z.string() })
          .passthrough(),
        vault: z
          .object({
            asset: z.string(),
            name: z.string(),
            share: z.string(),
            symbol: z.string().optional(),
            totalSupply: numeric.optional(),
          })
          .passthrough(),
        vault_asset: z
          .object({ decimals: z.number(), symbol: z.string() })
          .passthrough()
          .optional(),
      })
      .passthrough(),
  })
  .passthrough();
export type LoanDetail = z.infer<typeof loanDetailSchema>;

const usd = z.number().nullable().optional();

/** `GET /loan/{id}/overview?user_address=` */
export const overviewSchema = z
  .object({
    total_invested: numeric.nullable().optional(),
    total_invested_in_usd: usd,
    realized_pnl_usd: usd,
    unrealized_pnl_usd: usd,
    total_pnl_usd: usd,
    value_is_current: z.boolean().nullable().optional(),
  })
  .passthrough();
export type Overview = z.infer<typeof overviewSchema>;

/** `GET /loan/{id}/escrow/position?user_address=` */
export const escrowPositionSchema = z
  .object({
    shares_held: numeric.nullable().optional(),
    shares_decimals: nullableNumber,
    loan_claimed: numeric.nullable().optional(),
    /** NOTE: 0 on loans that are borrowed but unpaid — this is not "owed". */
    pending_loan: numeric.nullable().optional(),
    loan_token_decimals: nullableNumber,
    can_claim: z.boolean().nullable().optional(),
    can_repay: z.boolean().nullable().optional(),
    reclaimed: z.boolean().nullable().optional(),
  })
  .passthrough();
export type EscrowPosition = z.infer<typeof escrowPositionSchema>;

/** `GET /loan/{id}/escrow/phases?user_address=` */
export const escrowPhasesSchema = z
  .object({
    loan_token_decimals: nullableNumber,
    phases: z.array(
      z
        .object({
          key: z.string(),
          status: z.enum(["DONE", "IN_PROGRESS", "UPCOMING"]),
          date: z.number().nullable().optional(),
          your_share: numeric.nullable().optional(),
          amount: numeric.nullable().optional(),
          amount_owed: numeric.nullable().optional(),
        })
        .passthrough(),
    ),
  })
  .passthrough();
export type EscrowPhases = z.infer<typeof escrowPhasesSchema>;
