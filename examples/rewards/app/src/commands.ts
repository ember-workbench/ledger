// The commands and the presenter of the rewards registry, as the app sends and reads them. The
// account ID of an account command is in the context (`points_account`), not in the arguments:
// the server reads it from there (`entityFrom`).
import { commandRef, presenterRef } from '@ledger-ts/ember'

type OnAccount = { points_account: string }
type Status = 'not_open' | 'closed' | 'suspended'

export const OpenAccount = commandRef<Record<string, never>, OnAccount, never>('points.open_account')
export const Earn = commandRef<
  { reference: string; points: number; source: string; expiryTime: string; availableTime?: string },
  OnAccount,
  'not_open' | 'closed' | 'invalid_points' | 'duplicate_reference'
>('points.earn')
export const Redeem = commandRef<
  { redemptionId: string; points: number },
  OnAccount,
  Status | 'invalid_points' | 'duplicate_redemption' | 'insufficient_points'
>('points.redeem')
export const Reserve = commandRef<
  { holdId: string; points: number; endTime: string },
  OnAccount,
  Status | 'invalid_points' | 'duplicate_hold' | 'insufficient_points'
>('points.reserve')
export const Capture = commandRef<{ holdId: string }, OnAccount, 'not_open' | 'closed' | 'no_hold' | 'hold_ended'>('points.capture')
export const Release = commandRef<{ holdId: string }, OnAccount, never>('points.release')
export const ReverseEarn = commandRef<{ reference: string }, OnAccount, 'not_open' | 'closed' | 'no_earn'>('points.reverse_earn')
export const Refund = commandRef<{ redemptionId: string }, OnAccount, 'not_open' | 'closed' | 'no_redemption' | 'already_refunded'>(
  'points.refund',
)
export const Adjust = commandRef<
  { adjustmentId: string; points: number; reasonCode: string; expiryTime?: string },
  OnAccount,
  'not_open' | 'closed' | 'invalid_points' | 'duplicate_adjustment' | 'insufficient_points'
>('points.adjust')
export const ExtendExpiry = commandRef<{ expiryTime: string }, OnAccount, never>('points.extend_expiry')
export const SuspendAccount = commandRef<Record<string, never>, OnAccount, never>('points.suspend_account')
export const ReinstateAccount = commandRef<Record<string, never>, OnAccount, never>('points.reinstate_account')
export const CloseAccount = commandRef<Record<string, never>, OnAccount, never>('points.close_account')
export const Transfer = commandRef<
  { transferId: string; sourceId: string; targetId: string; points: number },
  Record<string, never>,
  'invalid_points' | 'same_account'
>('points.transfer')

export interface Lot {
  lotId: string
  points: number
  availableTime: string | null
  expiryTime: string
}

export interface AccountData {
  status: string
  balance: number
  available: number
  pending: number
  reserved: number
  debt: number
  lots: Lot[]
}

export const PointsAccount = presenterRef<AccountData>('points_account', 'pointsAccount')

/** The program of the demo. An account ID is `<member>+<program>`. */
export const PROGRAM = 'cafe'
export const MEMBERS = ['ada', 'ben'] as const
export const accountOf = (member: string): string => `${member}+${PROGRAM}`
