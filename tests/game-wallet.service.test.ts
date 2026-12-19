import test from "node:test";
import assert from "node:assert/strict";
import { GameWalletService } from "../src/game-data/game-wallet.service.js";
import { GameWalletConflictError, InvalidGameWalletInputError } from "../src/game-data/game-wallet.types.js";
import type { GameWalletRepository, GameWalletCurrency, GameWalletBalance, GameWalletLedgerEntry } from "../src/game-data/game-wallet.types.js";
import type { AppId, AppUserId } from "../src/identity/identity.types.js";
import type { AppCapabilityChecker } from "../src/app-capabilities/app-capabilities.types.js";

const app = "wallet-test" as AppId;
const alice = "alice" as AppUserId;
const bob = "bob" as AppUserId;
const caps: AppCapabilityChecker = { async assertEnabled() {}, async isEnabled() { return true; } };

class MemoryWallet implements GameWalletRepository {
  currencies = new Map<string, GameWalletCurrency>();
  accounts = new Map<string, { id: string; owner: AppUserId | null; balance: bigint }>();
  keys = new Map<string, { hash: string; entry: GameWalletLedgerEntry }>();
  ledger: GameWalletLedgerEntry[] = [];
  private accountKey(appId: AppId, code: string, type: string, key: string) { return [appId, code, type, key].join(":"); }

  async registerCurrency(x: { appId: AppId; code: string; decimalPlaces: number; displayName: string; now: Date }): Promise<GameWalletCurrency> {
    const row = { appId: x.appId, code: x.code, decimalPlaces: x.decimalPlaces, displayName: x.displayName, createdAt: x.now };
    this.currencies.set(x.appId + x.code, row); return row;
  }
  async provisionSystemAccount(x: { appId: AppId; currencyCode: string; accountKey: string; accountId: string }) {
    const key = this.accountKey(x.appId, x.currencyCode, "system", x.accountKey);
    if (!this.accounts.has(key)) this.accounts.set(key, { id: x.accountId, owner: null, balance: 0n });
    return this.accounts.get(key)!.id;
  }
  async provisionPlayerAccount(x: { appId: AppId; appUserId: AppUserId; currencyCode: string; accountId: string }) {
    const key = this.accountKey(x.appId, x.currencyCode, "player", x.appUserId);
    if (!this.accounts.has(key)) this.accounts.set(key, { id: x.accountId, owner: x.appUserId, balance: 0n });
    return this.accounts.get(key)!.id;
  }
  async getSystemAccount(x: { appId: AppId; currencyCode: string; accountKey: string }) {
    const row = this.accounts.get(this.accountKey(x.appId, x.currencyCode, "system", x.accountKey));
    if (!row) throw new GameWalletConflictError("missing system account"); return row.id;
  }
  async balance(x: { appId: AppId; appUserId: AppUserId; currencyCode: string }): Promise<GameWalletBalance> {
    const row = this.accounts.get(this.accountKey(x.appId, x.currencyCode, "player", x.appUserId));
    return { ...x, balanceMinor: (row?.balance ?? 0n).toString(), updatedAt: new Date(0) };
  }
  async move(x: Parameters<GameWalletRepository["move"]>[0]): Promise<GameWalletLedgerEntry> {
    const key = x.appId + ":" + x.idempotencyKey, old = this.keys.get(key);
    if (old) { if (old.hash !== x.requestHash) throw new GameWalletConflictError("idempotency conflict"); return old.entry; }
    const source = [...this.accounts.values()].find(a => a.id === x.sourceAccountId)!;
    const dest = [...this.accounts.values()].find(a => a.id === x.destinationAccountId)!;
    if (source.owner !== null && source.balance < BigInt(x.amountMinor)) throw new GameWalletConflictError("insufficient funds");
    source.balance -= BigInt(x.amountMinor); dest.balance += BigInt(x.amountMinor);
    const entry: GameWalletLedgerEntry = { ledgerId: x.ledgerId, appId: x.appId, currencyCode: x.currencyCode, operation: x.kind, sourceAccountId: x.sourceAccountId, destinationAccountId: x.destinationAccountId, amountMinor: x.amountMinor, createdAt: x.now };
    this.keys.set(key, { hash: x.requestHash, entry }); this.ledger.push(entry); return entry;
  }
  async history(x: { appId: AppId; appUserId: AppUserId; currencyCode: string; limit: number }) {
    const ids = new Set([...this.accounts.values()].filter(a => a.owner === x.appUserId).map(a => a.id));
    return this.ledger.filter(l => l.appId === x.appId && l.currencyCode === x.currencyCode && (ids.has(l.sourceAccountId) || ids.has(l.destinationAccountId))).slice(-x.limit).reverse();
  }
}

test("wallet credits, debits and transfers use integer minor units and replay idempotently", async () => {
  const repo = new MemoryWallet(), service = new GameWalletService(repo, caps, () => new Date("2026-01-01T00:00:00Z"));
  await service.registerCurrency({ appId: app, code: "COIN", decimalPlaces: 0, displayName: "Coins" });
  await service.provisionSystemAccount({ appId: app, currencyCode: "COIN", accountKey: "treasury" });
  const credit = { appId: app, appUserId: alice, currencyCode: "COIN", amountMinor: "1000", idempotencyKey: "credit-alice-001", systemAccountKey: "treasury" };
  const first = await service.credit(credit), replay = await service.credit(credit);
  assert.equal(first.ledgerId, replay.ledgerId);
  assert.equal((await service.balance({ appId: app, appUserId: alice, currencyCode: "COIN" })).balanceMinor, "1000");
  await service.debit({ ...credit, amountMinor: "250", idempotencyKey: "debit-alice-001" });
  await service.transfer({ appId: app, fromUserId: alice, toUserId: bob, currencyCode: "COIN", amountMinor: "300", idempotencyKey: "transfer-alice-bob-001" });
  assert.equal((await service.balance({ appId: app, appUserId: alice, currencyCode: "COIN" })).balanceMinor, "450");
  assert.equal((await service.balance({ appId: app, appUserId: bob, currencyCode: "COIN" })).balanceMinor, "300");
  assert.equal((await service.history({ appId: app, appUserId: alice, currencyCode: "COIN" })).length, 3);
});

test("wallet rejects invalid amounts, keys, metadata, self transfers and insufficient funds", async () => {
  const repo = new MemoryWallet(), service = new GameWalletService(repo, caps);
  await service.registerCurrency({ appId: app, code: "COIN", decimalPlaces: 0, displayName: "Coins" });
  await service.provisionSystemAccount({ appId: app, currencyCode: "COIN", accountKey: "treasury" });
  const base = { appId: app, appUserId: alice, currencyCode: "COIN", amountMinor: "0", idempotencyKey: "invalid-key-001", systemAccountKey: "treasury" };
  await assert.rejects(() => service.credit(base), InvalidGameWalletInputError);
  await assert.rejects(() => service.credit({ ...base, amountMinor: "1", idempotencyKey: "short" }), InvalidGameWalletInputError);
  await assert.rejects(() => service.credit({ ...base, amountMinor: "1", metadata: { bad: "x".repeat(5000) } }), InvalidGameWalletInputError);
  await assert.rejects(() => service.credit({ ...base, amountMinor: "1", metadata: { _rewardCode: "daily.login" } }), InvalidGameWalletInputError);
  await assert.rejects(() => service.creditReward({ ...base, amountMinor: "1", metadata: { _rewardCode: "daily.login" } }, Symbol("forged") as never), InvalidGameWalletInputError);
  await assert.rejects(() => service.transfer({ appId: app, fromUserId: alice, toUserId: alice, currencyCode: "COIN", amountMinor: "1", idempotencyKey: "self-transfer-001" }), InvalidGameWalletInputError);
  await assert.rejects(() => service.debit({ ...base, amountMinor: "1", idempotencyKey: "debit-empty-001" }), GameWalletConflictError);
  assert.equal(repo.ledger.length, 0);
});

test("wallet rejects idempotency key reuse with a different payload", async () => {
  const repo = new MemoryWallet(), service = new GameWalletService(repo, caps);
  await service.registerCurrency({ appId: app, code: "COIN", decimalPlaces: 0, displayName: "Coins" });
  await service.provisionSystemAccount({ appId: app, currencyCode: "COIN", accountKey: "treasury" });
  const base = { appId: app, appUserId: alice, currencyCode: "COIN", amountMinor: "50", idempotencyKey: "same-wallet-key-001", systemAccountKey: "treasury" };
  await service.credit(base);
  await assert.rejects(() => service.credit({ ...base, amountMinor: "51" }), GameWalletConflictError);
  assert.equal(repo.ledger.length, 1);
});
