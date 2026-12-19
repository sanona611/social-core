import type { AppId, AppUserId } from "../identity/identity.types.js";

export interface GameWalletCurrency { readonly appId:AppId; readonly code:string; readonly decimalPlaces:number; readonly displayName:string; readonly createdAt:Date }
export interface GameWalletBalance { readonly appId:AppId; readonly appUserId:AppUserId; readonly currencyCode:string; readonly balanceMinor:string; readonly updatedAt:Date }
export interface GameWalletLedgerEntry { readonly ledgerId:string; readonly appId:AppId; readonly currencyCode:string; readonly operation:"credit"|"debit"|"transfer"; readonly sourceAccountId:string; readonly destinationAccountId:string; readonly amountMinor:string; readonly createdAt:Date }
export interface GameWalletRepository {
 registerCurrency(x:{appId:AppId;code:string;decimalPlaces:number;displayName:string;now:Date}):Promise<GameWalletCurrency>;
 provisionSystemAccount(x:{appId:AppId;currencyCode:string;accountKey:string;accountId:string}):Promise<string>;\n provisionPlayerAccount(x:{appId:AppId;appUserId:AppUserId;currencyCode:string;accountId:string}):Promise<string>;\n getSystemAccount(x:{appId:AppId;currencyCode:string;accountKey:string}):Promise<string>;
 balance(x:{appId:AppId;appUserId:AppUserId;currencyCode:string}):Promise<GameWalletBalance>;
 move(x:{appId:AppId;currencyCode:string;sourceAccountId:string;destinationAccountId:string;amountMinor:string;kind:"credit"|"debit"|"transfer";idempotencyKey:string;requestHash:string;metadata:Readonly<Record<string,unknown>>;ledgerId:string;now:Date}):Promise<GameWalletLedgerEntry>;
 history(x:{appId:AppId;appUserId:AppUserId;currencyCode:string;limit:number}):Promise<readonly GameWalletLedgerEntry[]>;
}
export class GameWalletConflictError extends Error { readonly code="GAME_WALLET_CONFLICT"; constructor(message="Wallet operation conflicts with current state."){super(message);this.name="GameWalletConflictError";} }
export class InvalidGameWalletInputError extends Error { readonly code="INVALID_GAME_WALLET_INPUT"; constructor(message:string){super(message);this.name="InvalidGameWalletInputError";} }
