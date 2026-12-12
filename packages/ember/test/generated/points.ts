// Written by ledger-ember-types from points-contract.json. Do not edit.
// @ledger-ts/server 0.1.0, contract format 1.
import { commandRef, presenterRef } from '../../src/client/index.js'

/** The data of `points.credit_rejected`, schema version 1. */
export interface PointsCreditRejectedData {
  accountId?: string
  creditId?: string
  points?: number
  reason: string
}

/** The data of `points.credited`, schema version 1. */
export interface PointsCreditedData {
  accountId: string
  creditId: string
  points: number
}

/** The data of `points.debit_rejected`, schema version 1. */
export interface PointsDebitRejectedData {
  accountId?: string
  debitId?: string
  points?: number
  reason: string
}

/** The data of `points.debited`, schema version 1. */
export interface PointsDebitedData {
  accountId: string
  debitId: string
  points: number
}

/** The data of `points.opened`, schema version 1. */
export interface PointsOpenedData {
  accountId: string
  owner: string
}

/** The data type of each event type. Use it with `eventData<LedgerEvents, ...>()`. */
export interface LedgerEvents {
  "points.credit_rejected": PointsCreditRejectedData
  "points.credited": PointsCreditedData
  "points.debit_rejected": PointsDebitRejectedData
  "points.debited": PointsDebitedData
  "points.opened": PointsOpenedData
}

/** Open a points account. Mode: direct. */
export const PointsOpen = commandRef<{
  accountId: string
  owner: string
}, Record<string, string>, never>("points.open")

/** Credit points. Mode: direct. */
export const PointsCredit = commandRef<{
  creditId: string
  points: number
}, { points_account: string }, "duplicate_reference" | "not_open">("points.credit")

/** Debit points. Mode: async. */
export const PointsDebit = commandRef<{
  debitId: string
  points: number
}, { points_account: string }, "insufficient_points" | "not_open">("points.debit")

/** The presenter `points_account` of the category `points`. */
export const PointsAccount = presenterRef<{
  balance?: number
  status?: string
}>("points_account", "points")
