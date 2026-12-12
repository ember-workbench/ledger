import { setComponentTemplate } from '@ember/component'
import { fn } from '@ember/helper'
import { on } from '@ember/modifier'
import { precompileTemplate } from '@ember/template-compilation'
import Component from '@glimmer/component'
import { entity } from '@ledger-ts/ember'
import { Capture, Earn, PointsAccount, Release, Reserve } from '../commands.js'
import { errorText, type Demo } from '../demo.js'
import { daysAfter, minutesAfter, shortId, shortTime } from '../format.js'
import { Poll } from '../poll.js'
import { Runner } from '../runner.js'
import { accountFor } from '../state.js'
import ResultPanel from './result-panel.js'

export interface Item {
  name: string
  cents: number
  /** The points that a purchase earns: 10 for each dollar. */
  earns: number
  /** The points that pay for the item: 100 for each dollar. */
  costs: number
}

const item = (name: string, cents: number): Item => ({ name, cents, earns: Math.floor(cents / 10), costs: cents })

export const ITEMS: Item[] = [item('Coffee', 450), item('Sandwich', 900), item('Beans, 1 kg', 2400)]

interface Hold {
  holdId: string
  points: number
  endTime: string
}

const dollars = (cents: number): string => `$${(cents / 100).toFixed(2)}`

/**
 * The checkout of the cafe. A purchase with a card earns points: `points.earn` is async, so the
 * client waits for the result on the topic. A purchase with points holds the points first
 * (`points.reserve`), then captures or releases the hold.
 */
export default class Checkout extends Component<{ Args: { demo: Demo } }> {
  readonly items = ITEMS
  readonly account = entity(this, PointsAccount, () => this.accountId)
  readonly runner = new Runner(this, this.args.demo.ledger)
  readonly expiring = new Poll(this, () => this.args.demo.api.view<{ holds?: Hold[] }>('rewards_expiring_lots', this.accountId))

  get accountId(): string {
    return accountFor(this.args.demo.state)
  }

  get context() {
    return { points_account: this.accountId }
  }

  get holds(): Hold[] {
    return this.expiring.value?.holds ?? []
  }

  get errorText(): string {
    return errorText(this.account.error)
  }

  #after = async (): Promise<void> => {
    await Promise.all([this.account.refresh(), this.expiring.reload()])
  }

  buy = async (item: Item): Promise<void> => {
    const now = await this.args.demo.api.clock()
    const args = { reference: shortId('order'), points: item.earns, source: 'checkout', expiryTime: daysAfter(now, 365) }
    await this.runner.run(`Earn for ${item.name}`, Earn, args, this.context)
    await this.#after()
  }

  hold = async (item: Item): Promise<void> => {
    const now = await this.args.demo.api.clock()
    const args = { holdId: shortId('hold'), points: item.costs, endTime: minutesAfter(now, 15) }
    await this.runner.run(`Hold points for ${item.name}`, Reserve, args, this.context)
    await this.#after()
  }

  capture = async (hold: Hold): Promise<void> => {
    await this.runner.run('Capture the hold', Capture, { holdId: hold.holdId }, this.context)
    await this.#after()
  }

  release = async (hold: Hold): Promise<void> => {
    await this.runner.run('Release the hold', Release, { holdId: hold.holdId }, this.context)
    await this.#after()
  }
}

setComponentTemplate(
  precompileTemplate(
    `<section class="page" aria-labelledby="checkout-title">
  <h2 id="checkout-title">Checkout</h2>
  <p>The account <code>{{this.accountId}}</code>.
    {{#if this.account.value}}Available: <strong data-test-checkout-available>{{this.account.value.available}}</strong> points.{{/if}}
  </p>
  {{#if this.account.error}}
    <p class="status status--error" role="alert">{{this.errorText}}</p>
  {{/if}}
  <table class="items">
    <thead><tr><th scope="col">Item</th><th scope="col" class="number">Price</th><th scope="col" class="number">Earns</th><th scope="col" class="number">Or costs</th><th scope="col"><span class="visually-hidden">Actions</span></th></tr></thead>
    <tbody>
      {{#each this.items as |item|}}
        <tr>
          <td>{{item.name}}</td>
          <td class="number">{{dollars item.cents}}</td>
          <td class="number">{{item.earns}} points</td>
          <td class="number">{{item.costs}} points</td>
          <td class="buttons">
            <button type="button" disabled={{this.runner.busy}} {{on "click" (fn this.buy item)}} data-test-buy={{item.name}}>Pay with a card</button>
            <button type="button" class="secondary" disabled={{this.runner.busy}} {{on "click" (fn this.hold item)}} data-test-hold={{item.name}}>Pay with points</button>
          </td>
        </tr>
      {{/each}}
    </tbody>
  </table>
  <p class="muted">A card payment sends <code>points.earn</code>. It is an async command: a consumer handles it, and the client waits for the result. The order ID is the reference of the earn, so the same order cannot earn two times.</p>
  <h3>Holds</h3>
  <p class="muted">A payment with points holds the points for 15 minutes. Capture the hold to pay, or release it. The clock ends a hold that nobody captures.</p>
  <table data-test-holds>
    <thead><tr><th scope="col">Hold</th><th scope="col" class="number">Points</th><th scope="col">Ends</th><th scope="col"><span class="visually-hidden">Actions</span></th></tr></thead>
    <tbody>
      {{#each this.holds as |hold|}}
        <tr>
          <td><code>{{hold.holdId}}</code></td>
          <td class="number">{{hold.points}}</td>
          <td>{{shortTime hold.endTime}}</td>
          <td class="buttons">
            <button type="button" disabled={{this.runner.busy}} {{on "click" (fn this.capture hold)}} data-test-capture>Capture</button>
            <button type="button" class="secondary" disabled={{this.runner.busy}} {{on "click" (fn this.release hold)}} data-test-release>Release</button>
          </td>
        </tr>
      {{else}}
        <tr><td colspan="4" class="muted">No open holds.</td></tr>
      {{/each}}
    </tbody>
  </table>
  <ResultPanel @runner={{this.runner}} />
</section>`,
    { strictMode: true, scope: () => ({ on, fn, ResultPanel, dollars, shortTime }) },
  ),
  Checkout,
)
