import { setComponentTemplate } from '@ember/component'
import { fn } from '@ember/helper'
import { on } from '@ember/modifier'
import { trackedObject } from '@ember/reactive/collections'
import { precompileTemplate } from '@ember/template-compilation'
import Component from '@glimmer/component'
import { entity } from '@ledger-ts/ember'
import {
  accountOf,
  Adjust,
  CloseAccount,
  ExtendExpiry,
  MEMBERS,
  PointsAccount,
  PROGRAM,
  Refund,
  ReinstateAccount,
  ReverseEarn,
  SuspendAccount,
  Transfer,
} from '../commands.js'
import { errorText, type Demo } from '../demo.js'
import { daysAfter, eq, formValues, minutesAfter, shortId, shortTime } from '../format.js'
import { Poll } from '../poll.js'
import { Runner } from '../runner.js'
import AccountSummary from './account-summary.js'
import ResultPanel from './result-panel.js'

interface BalanceRow {
  accountId: string
  status: string
  balance: number
  reserved: number
  debt: number
}

interface Month {
  month: string
  earned: number
  redeemed: number
  expired: number
  outstanding: number
}

/** The admin page: the accounts, the commands of support, a transfer, the clock and the liability. */
export default class Admin extends Component<{ Args: { demo: Demo } }> {
  readonly accounts = new Poll(this, () => (this.isAdmin ? this.args.demo.api.accounts() : Promise.resolve([])))
  readonly liability = new Poll(
    this,
    () => (this.isAdmin ? this.args.demo.api.view<{ months?: Month[] }>('rewards_liability', PROGRAM) : Promise.resolve(null)),
    2000,
  )
  readonly clock = new Poll(this, () => this.args.demo.api.clock(), 5000)
  readonly #notes = trackedObject<{ advanced: string | null }>({ advanced: null })
  readonly account = entity(this, PointsAccount, () => (this.isAdmin ? this.accountId : null))
  readonly runner = new Runner(this, this.args.demo.ledger)
  readonly memberAccounts = MEMBERS.map(accountOf)

  get isAdmin(): boolean {
    return this.args.demo.state.user === 'admin'
  }

  get accountId(): string {
    return this.args.demo.state.account
  }

  get rows(): BalanceRow[] {
    return (this.accounts.value ?? []) as BalanceRow[]
  }

  get months(): Month[] {
    return this.liability.value?.months ?? []
  }

  get accountIds(): string[] {
    return [...new Set([...this.memberAccounts, ...this.rows.map((row) => row.accountId)])].sort()
  }

  get errorText(): string {
    return errorText(this.account.error)
  }

  get context() {
    return { points_account: this.accountId }
  }

  #after = async (): Promise<void> => {
    await Promise.all([this.account.refresh(), this.accounts.reload(), this.liability.reload()])
  }

  choose = (accountId: string): void => {
    this.args.demo.state.account = accountId
  }

  chooseFrom = (event: Event): void => this.choose((event.target as HTMLSelectElement).value)

  adjust = async (event: Event): Promise<void> => {
    const values = formValues(event)
    const points = Number(values['points'])
    const args: { adjustmentId: string; points: number; reasonCode: string; expiryTime?: string } = {
      adjustmentId: shortId('adjust'),
      points,
      reasonCode: values['reasonCode'] ?? 'goodwill',
    }
    if (points > 0) args.expiryTime = daysAfter(await this.args.demo.api.clock(), 365)
    await this.runner.run('Adjust points', Adjust, args, this.context)
    await this.#after()
  }

  /** The expiry example: 100 points that expire in 12 hours. "1 day later" then expires them. Not exactly
   * one day: the clock ticks at times rounded down to its interval, so it can run a few minutes early. */
  expiryExample = async (): Promise<void> => {
    const args = {
      adjustmentId: shortId('adjust'),
      points: 100,
      reasonCode: 'goodwill',
      expiryTime: minutesAfter(await this.args.demo.api.clock(), 12 * 60),
    }
    await this.runner.run('Give 100 points that expire in 12 hours', Adjust, args, this.context)
    await this.#after()
  }

  reverse = async (event: Event): Promise<void> => {
    const values = formValues(event)
    await this.runner.run('Reverse an earn', ReverseEarn, { reference: values['reference'] ?? '' }, this.context)
    await this.#after()
  }

  refund = async (event: Event): Promise<void> => {
    const values = formValues(event)
    await this.runner.run('Refund a redemption', Refund, { redemptionId: values['redemptionId'] ?? '' }, this.context)
    await this.#after()
  }

  extend = async (event: Event): Promise<void> => {
    const values = formValues(event)
    const expiryTime = daysAfter(await this.args.demo.api.clock(), Number(values['days']))
    await this.runner.run('Extend the expiry', ExtendExpiry, { expiryTime }, this.context)
    await this.#after()
  }

  status = async (action: 'suspend' | 'reinstate' | 'close'): Promise<void> => {
    const [label, command] =
      action === 'suspend'
        ? ['Suspend the account', SuspendAccount]
        : action === 'reinstate'
          ? ['Reinstate the account', ReinstateAccount]
          : ['Close the account', CloseAccount]
    await this.runner.run(label, command, {}, this.context)
    await this.#after()
  }

  transfer = async (event: Event): Promise<void> => {
    const values = formValues(event)
    const args = {
      transferId: shortId('transfer'),
      sourceId: values['sourceId'] ?? '',
      targetId: values['targetId'] ?? '',
      points: Number(values['points']),
    }
    await this.runner.run('Transfer points', Transfer, args, {})
    await this.#after()
  }

  get advanced(): string | null {
    return this.#notes.advanced
  }

  advance = async (days: number): Promise<void> => {
    try {
      const { sent } = await this.args.demo.api.advance(days)
      this.#notes.advanced = `The time moved ${days} ${days === 1 ? 'day' : 'days'}. The clocks sent ${sent} ${sent === 1 ? 'command' : 'commands'}.`
    } catch (error) {
      this.#notes.advanced = error instanceof Error ? error.message : String(error)
    }
    await Promise.all([this.clock.reload(), this.#after()])
  }
}

setComponentTemplate(
  precompileTemplate(
    `<section class="page" aria-labelledby="admin-title">
  <h2 id="admin-title">Admin</h2>
  {{#if this.isAdmin}}
    <h3>Accounts</h3>
    <p class="muted">The view <code>rewards_balances</code>. It is inline: the handler writes its row with the events.</p>
    <table data-test-accounts>
      <thead><tr><th scope="col">Account</th><th scope="col">Status</th><th scope="col" class="number">Balance</th><th scope="col" class="number">On hold</th><th scope="col" class="number">Debt</th><th scope="col"><span class="visually-hidden">Choose</span></th></tr></thead>
      <tbody>
        {{#each this.rows as |row|}}
          <tr aria-current={{if (eq row.accountId this.accountId) "true"}}>
            <td><code>{{row.accountId}}</code></td><td>{{row.status}}</td><td class="number">{{row.balance}}</td><td class="number">{{row.reserved}}</td><td class="number">{{row.debt}}</td>
            <td><button type="button" class="secondary" {{on "click" (fn this.choose row.accountId)}}>Choose</button></td>
          </tr>
        {{else}}
          <tr><td colspan="6" class="muted">No accounts. A member opens an account on the wallet page.</td></tr>
        {{/each}}
      </tbody>
    </table>

    <h3>The account <code>{{this.accountId}}</code></h3>
    <label>Account
      <select {{on "change" this.chooseFrom}} data-test-choose-account>
        {{#each this.accountIds as |id|}}<option value={{id}} selected={{eq id this.accountId}}>{{id}}</option>{{/each}}
      </select>
    </label>
    {{#if this.account.error}}
      <p class="status status--error" role="alert">{{this.errorText}}</p>
    {{else}}
      <AccountSummary @account={{this.account}} @accountId={{this.accountId}} />
    {{/if}}
    <div class="forms">
      <form {{on "submit" this.adjust}} data-test-adjust>
        <h4>Adjust points</h4>
        <label>Points, plus or minus <input name="points" type="number" step="1" value="500" required /></label>
        <label>Reason <select name="reasonCode"><option value="goodwill">Goodwill</option><option value="correction">Correction</option></select></label>
        <button type="submit">Adjust</button>
      </form>
      <form {{on "submit" this.reverse}}>
        <h4>Reverse an earn</h4>
        <label>Reference <input name="reference" placeholder="order-..." required /></label>
        <button type="submit">Reverse</button>
      </form>
      <form {{on "submit" this.refund}}>
        <h4>Refund a redemption</h4>
        <label>Redemption ID <input name="redemptionId" placeholder="redeem-..." required /></label>
        <button type="submit">Refund</button>
      </form>
      <form {{on "submit" this.extend}}>
        <h4>Extend the expiry</h4>
        <label>Days from now <input name="days" type="number" min="1" step="1" value="90" required /></label>
        <button type="submit">Extend</button>
      </form>
      <div>
        <h4>Status</h4>
        <p class="buttons">
          <button type="button" class="secondary" {{on "click" (fn this.status "suspend")}} data-test-suspend>Suspend</button>
          <button type="button" class="secondary" {{on "click" (fn this.status "reinstate")}}>Reinstate</button>
          <button type="button" class="secondary" {{on "click" (fn this.status "close")}}>Close</button>
        </p>
      </div>
    </div>
    <ResultPanel @runner={{this.runner}} />

    <h3>Transfer points</h3>
    <p class="muted"><code>points.transfer</code> starts a process. The process sends a command to each account, and ends the transfer when both answer.</p>
    <form class="inline" {{on "submit" this.transfer}} data-test-transfer>
      <label>From <select name="sourceId">{{#each this.accountIds as |id|}}<option value={{id}}>{{id}}</option>{{/each}}</select></label>
      <label>To <select name="targetId">{{#each this.accountIds as |id|}}<option value={{id}} selected={{eq id "ben+cafe"}}>{{id}}</option>{{/each}}</select></label>
      <label>Points <input name="points" type="number" min="1" step="1" value="100" required /></label>
      <button type="submit">Transfer</button>
    </form>

    <h3>Clock</h3>
    <p>The time of the demo: <strong data-test-clock>{{shortTime this.clock.value}} UTC</strong>. Move it to see points expire and holds end. The clock <code>rewards_expiry</code> runs at the new time.</p>
    <p>To see an expiry: give the account points that expire in 12 hours, then move the clock 1 day. The statement of the member then has an <code>expired</code> row.</p>
    <p class="buttons">
      <button type="button" {{on "click" this.expiryExample}} data-test-expiry-example>Give 100 points that expire in 12 hours</button>
      <button type="button" class="secondary" {{on "click" (fn this.advance 1)}} data-test-advance-day>1 day later</button>
      <button type="button" class="secondary" {{on "click" (fn this.advance 30)}}>30 days later</button>
      <button type="button" class="secondary" {{on "click" (fn this.advance 366)}} data-test-advance-year>366 days later</button>
    </p>
    {{#if this.advanced}}<p data-test-advanced>{{this.advanced}}</p>{{/if}}

    <h3>Liability of the program <code>cafe</code></h3>
    <p class="muted">The view <code>rewards_liability</code>, one row for each month. It is async.</p>
    <table data-test-liability>
      <thead><tr><th scope="col">Month</th><th scope="col" class="number">Earned</th><th scope="col" class="number">Redeemed</th><th scope="col" class="number">Expired</th><th scope="col" class="number">Outstanding</th></tr></thead>
      <tbody>
        {{#each this.months as |month|}}
          <tr><td>{{month.month}}</td><td class="number">{{month.earned}}</td><td class="number">{{month.redeemed}}</td><td class="number">{{month.expired}}</td><td class="number">{{month.outstanding}}</td></tr>
        {{else}}
          <tr><td colspan="5" class="muted">No rows yet.</td></tr>
        {{/each}}
      </tbody>
    </table>
  {{else}}
    <p>This page is for the admin. Choose the user <strong>Admin</strong> at the top of the page.</p>
    <p class="muted">The server checks the policy of each command and each read. A member who sends an admin command gets <code>403</code>.</p>
  {{/if}}
</section>`,
    { strictMode: true, scope: () => ({ on, fn, eq, shortTime, AccountSummary, ResultPanel }) },
  ),
  Admin,
)
