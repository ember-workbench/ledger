import { setComponentTemplate } from '@ember/component'
import { on } from '@ember/modifier'
import { precompileTemplate } from '@ember/template-compilation'
import Component from '@glimmer/component'
import { entity } from '@ledger-ts/ember'
import { OpenAccount, PointsAccount, Redeem } from '../commands.js'
import { errorText, type Demo } from '../demo.js'
import { formValues, shortId, shortTime, signed } from '../format.js'
import { Poll } from '../poll.js'
import { Runner } from '../runner.js'
import { accountFor } from '../state.js'
import AccountSummary from './account-summary.js'
import ResultPanel from './result-panel.js'

interface StatementRow {
  position: number
  time: string
  kind: string
  points: number
  reference: string | null
  balance: number
}

/** The wallet of a member: the account, a redeem form, and the statement view. */
export default class Wallet extends Component<{ Args: { demo: Demo } }> {
  readonly account = entity(this, PointsAccount, () => this.accountId)
  readonly runner = new Runner(this, this.args.demo.ledger)
  readonly statement = new Poll(this, () => this.args.demo.api.view<{ rows?: StatementRow[] }>('rewards_statement', this.accountId))

  get accountId(): string {
    return accountFor(this.args.demo.state)
  }

  get notOpen(): boolean {
    return this.account.current !== null && this.account.version === null
  }

  get errorText(): string {
    return errorText(this.account.error)
  }

  get rows(): StatementRow[] {
    return [...(this.statement.value?.rows ?? [])].reverse()
  }

  #after = async (): Promise<void> => {
    await Promise.all([this.account.refresh(), this.statement.reload()])
  }

  open = async (): Promise<void> => {
    await this.runner.run('Open the account', OpenAccount, {}, { points_account: this.accountId })
    await this.#after()
  }

  redeem = async (event: Event): Promise<void> => {
    const values = formValues(event)
    const args = { redemptionId: shortId('redeem'), points: Number(values['points']) }
    await this.runner.run('Redeem points', Redeem, args, { points_account: this.accountId })
    await this.#after()
  }
}

setComponentTemplate(
  precompileTemplate(
    `<section class="page" aria-labelledby="wallet-title">
  <h2 id="wallet-title">Wallet</h2>
  <p>The account <code data-test-account-id>{{this.accountId}}</code>. The page reads the presenter, then reads it again after each change of the entity.</p>
  {{#if this.account.error}}
    <p class="status status--error" role="alert">{{this.errorText}}</p>
  {{else if this.account.isLoading}}
    <p class="muted">The page reads the account.</p>
  {{else if this.notOpen}}
    <p>This account has no events.</p>
    <p><button type="button" {{on "click" this.open}} data-test-open>Open the account</button></p>
  {{else}}
    <AccountSummary @account={{this.account}} @accountId={{this.accountId}} />
    <form class="inline" {{on "submit" this.redeem}} data-test-redeem>
      <label>Points <input name="points" type="number" min="1" step="1" value="50" required /></label>
      <button type="submit">Redeem</button>
    </form>
    <h3>Statement</h3>
    <p class="muted">The view <code>rewards_statement</code>. It is async: a consumer writes its rows after the events, so it can be some events behind the account.</p>
    <table data-test-statement>
      <thead><tr><th scope="col">Time</th><th scope="col">Kind</th><th scope="col" class="number">Points</th><th scope="col">Reference</th><th scope="col" class="number">Balance</th></tr></thead>
      <tbody>
        {{#each this.rows as |row|}}
          <tr><td>{{shortTime row.time}}</td><td>{{row.kind}}</td><td class="number">{{signed row.points}}</td><td><code>{{row.reference}}</code></td><td class="number">{{row.balance}}</td></tr>
        {{else}}
          <tr><td colspan="5" class="muted">No rows yet.</td></tr>
        {{/each}}
      </tbody>
    </table>
  {{/if}}
  <ResultPanel @runner={{this.runner}} />
</section>`,
    { strictMode: true, scope: () => ({ on, AccountSummary, ResultPanel, shortTime, signed }) },
  ),
  Wallet,
)
