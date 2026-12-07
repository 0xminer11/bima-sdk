import { getAddress } from "viem";
import { describe, expect, it } from "vitest";
import {
  loanDetailSchema,
  loanListItemSchema,
  type LoanListItem,
} from "../../src/accountable/schemas.js";
import {
  claimedAddressesOf,
  filterListRows,
  termDaysOf,
  vaultIdOf,
} from "../../src/registry/discovery.js";
import { parseVaultId } from "../../src/registry/registry.js";
import { isBimaError } from "../../src/errors/BimaError.js";
import { detailFixtures, listFixture } from "../helpers/fixtures.js";

function rows(env: "mainnet" | "testnet"): LoanListItem[] {
  const l = listFixture(env);
  return ["items", "featured_items", "pre_deposit_items", "private_items"]
    .flatMap((k) => l[k] ?? [])
    .map((r) => loanListItemSchema.parse(r));
}

const base = rows("mainnet")[0]!;
const row = (o: Partial<LoanListItem>): LoanListItem => ({ ...base, ...o }) as LoanListItem;

describe("filterListRows (recorded mainnet list)", () => {
  it("keeps the ~15 30-day Bima vaults by default and hides 360-day ones", () => {
    const r = filterListRows(rows("mainnet"), "mainnet", 31);
    expect(r.kept.length).toBeGreaterThanOrEqual(10);
    expect(r.kept.every((c) => c.termDays === undefined || c.termDays <= 31)).toBe(true);
    const longTerm = r.dropped.filter((d) => d.reason === "long-term");
    expect(longTerm.length).toBeGreaterThan(0);
    expect(longTerm.every((d) => (d.row.duration ?? 0) / 86400 > 31)).toBe(true);
    expect(r.dropped.filter((d) => d.reason === "placeholder").length).toBeGreaterThan(0);
    const chains = new Set(r.kept.map((c) => c.chainId));
    for (const c of [1, 8453, 56, 143]) expect(chains.has(c as never)).toBe(true);
  });

  it("maxTermDays: 400 shows every Bima vault including 360-day", () => {
    const all = filterListRows(rows("mainnet"), "mainnet", 400);
    const def = filterListRows(rows("mainnet"), "mainnet", 31);
    expect(all.kept.length).toBeGreaterThan(def.kept.length);
    expect(all.kept.some((c) => c.termDays === 360)).toBe(true);
    expect(all.dropped.some((d) => d.reason === "long-term")).toBe(false);
  });

  it("testnet keeps ad-hoc company names", () => {
    const r = filterListRows(rows("testnet"), "testnet", 31);
    expect(r.kept.length).toBeGreaterThanOrEqual(1);
    expect(r.kept.every((c) => c.chainId === 10143)).toBe(true);
  });

  it("contains the documented BNB test vector", () => {
    const r = filterListRows(rows("mainnet"), "mainnet", 31);
    expect(r.kept.map((c) => c.id)).toContain("56:0x80163a9ee622b34dcb038448735b5ece7ccf5510");
  });
});

describe("filterListRows rules", () => {
  const f = (rs: LoanListItem[], env: "mainnet" | "testnet" = "mainnet", max = 31) =>
    filterListRows(rs, env, max);

  it.each([
    ["id <= 0", { id: 0 }, "placeholder"],
    ["negative id", { id: -5 }, "placeholder"],
    ["zero address", { loan_address: "0x0000000000000000000000000000000000000000" }, "placeholder"],
    ["empty address", { loan_address: "" }, "placeholder"],
    ["garbage address", { loan_address: "0x1234" }, "placeholder"],
    ["invisible", { visible: false }, "placeholder"],
    ["other implementation", { loan_implementation: "VARIABLE" }, "wrong-implementation"],
    ["permissioned", { permissionLevel: 1 }, "permissioned"],
    ["other company", { company_name: "Acme Credit" }, "not-bima"],
    ["unknown chain", { chain_id: 43111 }, "unknown-chain"],
    ["testnet chain on mainnet", { chain_id: 10143 }, "wrong-environment"],
    ["360-day", { duration: 31_104_000 }, "long-term"],
  ])("drops %s", (_n, o, reason) => {
    const r = f([row(o as Partial<LoanListItem>)]);
    expect(r.kept).toHaveLength(0);
    expect(r.dropped[0]!.reason).toBe(reason);
  });

  it.each([" Bima ", "BIMA LABS", "bima labs", "Bima"])("accepts company %j on mainnet", (name) => {
    expect(f([row({ company_name: name })]).kept).toHaveLength(1);
  });

  it("does not filter by company on testnet", () => {
    expect(
      f([row({ company_name: "SiskinBimaTestVault5", chain_id: 10143 })], "testnet").kept,
    ).toHaveLength(1);
  });

  it("de-duplicates by chain + lowercase strategy", () => {
    const a = row({});
    const b = row({ loan_address: a.loan_address.toLowerCase() });
    const r = f([a, b]);
    expect(r.kept).toHaveLength(1);
    expect(r.dropped[0]!.reason).toBe("duplicate");
    expect(f([a, row({ chain_id: 1 })]).kept).toHaveLength(2);
  });

  it("keeps vaults with no duration; rounds term days", () => {
    expect(f([row({ duration: null })]).kept[0]!.termDays).toBeUndefined();
    expect(termDaysOf(2_592_000)).toBe(30);
    expect(termDaysOf(31 * 86400 + 40_000)).toBe(31);
    expect(termDaysOf(31 * 86400 + 50_000)).toBe(32);
    expect(termDaysOf(undefined)).toBeUndefined();
    expect(f([row({ duration: 31 * 86400 })]).kept).toHaveLength(1);
  });
});

describe("address mapping + ids", () => {
  it("maps detail addresses: vault = share (not strategy)", () => {
    const d = loanDetailSchema.parse(
      detailFixtures("mainnet").get("56-0x80163a9ee622b34dcb038448735b5ece7ccf5510"),
    );
    expect(claimedAddressesOf(d)).toEqual({
      vault: getAddress("0xe1f7c0B46c02374eF9A77E40a6cEC31ca5A15313"),
      escrow: getAddress("0x3d3dc976c116e43cc5cf1a6cf007185149bdd6aa"),
      collateral: getAddress("0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c"),
      loanToken: getAddress("0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d"),
    });
    const broken = { ...d, loan: { ...d.loan, escrow_address: "" } };
    expect(claimedAddressesOf(broken)).toBeNull();
  });

  it("vault ids are chain + lowercase strategy", () => {
    expect(vaultIdOf(56, "0x80163a9EE622B34Dcb038448735b5eCe7CCF5510")).toBe(
      "56:0x80163a9ee622b34dcb038448735b5ece7ccf5510",
    );
    expect(parseVaultId("56:0x80163a9EE622B34Dcb038448735b5eCe7CCF5510").id).toBe(
      "56:0x80163a9ee622b34dcb038448735b5ece7ccf5510",
    );
    for (const bad of [
      "",
      "56",
      "56:0x12",
      "999:0x80163a9EE622B34Dcb038448735b5eCe7CCF5510",
      "x:y",
    ]) {
      try {
        parseVaultId(bad);
        throw new Error("no throw");
      } catch (e) {
        expect(isBimaError(e, "VAULT_NOT_FOUND")).toBe(true);
      }
    }
  });
});
