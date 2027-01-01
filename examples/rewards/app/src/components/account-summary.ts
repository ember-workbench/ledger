import { setComponentTemplate } from '@ember/component'
import templateOnly from '@ember/component/template-only'
import { precompileTemplate } from '@ember/template-compilation'
import type { EntityResource } from '@ledger-ts/ember'
import type { AccountData } from '../commands.js'
import { shortTime } from '../format.js'

/** The figures and the lots of an account, from the points_account presenter. */
const AccountSummary = templateOnly<{ Args: { account: EntityResource<AccountData>; accountId: string } }>()

setComponentTemplate(
  precompileTemplate(
    `{{#let @account.value as |account|}}
  {{#if account}}
    <dl class="figures">
      <div><dt>Balance</dt><dd data-test-balance>{{account.balance}}</dd></div>
      <div><dt>Available</dt><dd data-test-available>{{account.available}}</dd></div>
      <div><dt>Not yet available</dt><dd>{{account.pending}}</dd></div>
      <div><dt>On hold</dt><dd data-test-reserved>{{account.reserved}}</dd></div>
      <div><dt>Debt</dt><dd>{{account.debt}}</dd></div>
      <div><dt>Status</dt><dd data-test-account-status>{{account.status}}</dd></div>
    </dl>
    <p class="muted">The presenter <code>points_account</code>, at version {{@account.version}} of the stream <code>pointsAccount-{{@accountId}}</code>.</p>
    <table class="lots">
      <caption>Lots with points, in the order of use</caption>
      <thead><tr><th scope="col">Lot</th><th scope="col" class="number">Points</th><th scope="col">Available from</th><th scope="col">Expires</th></tr></thead>
      <tbody>
        {{#each account.lots as |lot|}}
          <tr><td><code>{{lot.lotId}}</code></td><td class="number">{{lot.points}}</td><td>{{shortTime lot.availableTime}}</td><td>{{shortTime lot.expiryTime}}</td></tr>
        {{else}}
          <tr><td colspan="4" class="muted">No lots.</td></tr>
        {{/each}}
      </tbody>
    </table>
  {{/if}}
{{/let}}`,
    { strictMode: true, scope: () => ({ shortTime }) },
  ),
  AccountSummary,
)

export default AccountSummary
