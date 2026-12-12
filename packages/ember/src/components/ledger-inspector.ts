import { setComponentTemplate } from '@ember/component'
import { fn } from '@ember/helper'
import { on } from '@ember/modifier'
import { getOwner, type default as Owner } from '@ember/owner'
import { precompileTemplate } from '@ember/template-compilation'
import Component from '@glimmer/component'
import { LedgerHttpError } from '../client/client.js'
import { InspectorModel } from '../ember/inspector-model.js'
import type LedgerService from '../ember/service.js'

export interface LedgerInspectorSignature {
  Args: {
    /** The streams to show. The default is the streams of the entities that the page watches. */
    streams?: string[]
    /** The most messages to read from a stream. The default is 1000. */
    limit?: number
  }
  Element: HTMLElement
}

/**
 * The streams of a page, and the entity of a stream at each version. It reads the inspect routes
 * of the server, so the `inspectAllowed` policy of the server decides who can use it.
 *
 *   import LedgerInspector from '@ledger-ts/ember/components/ledger-inspector'
 *
 *   <LedgerInspector />                                  the streams of the page
 *   <LedgerInspector @streams={{array "points-a1"}} />   the streams that you give
 */
export default class LedgerInspector extends Component<LedgerInspectorSignature> {
  readonly model: InspectorModel

  constructor(owner: Owner, args: LedgerInspectorSignature['Args']) {
    super(owner, args)
    this.model = new InspectorModel(() => this.#ledger.client, args.limit === undefined ? {} : { limit: args.limit })
  }

  get #ledger(): LedgerService {
    return getOwner(this)!.lookup('service:ledger') as LedgerService
  }

  get streams(): string[] {
    return this.args.streams ?? this.#ledger.streamsOnPage
  }

  get errorText(): string {
    const error = this.model.error
    if (error instanceof LedgerHttpError && error.status === 403) return 'You cannot inspect the streams.'
    return error instanceof Error ? error.message : 'The stream was not read.'
  }

  isCurrent = (stream: string): boolean => stream === this.model.stream

  select = (stream: string): void => {
    void this.model.select(stream)
  }
}

setComponentTemplate(
  precompileTemplate(
    `<section class="ledger-inspector" aria-label="Ledger inspector" ...attributes>
  <nav class="ledger-inspector__streams" aria-label="Streams">
    {{#each this.streams as |stream|}}
      <button type="button" aria-pressed={{if (this.isCurrent stream) "true" "false"}} {{on "click" (fn this.select stream)}}>{{stream}}</button>
    {{else}}
      <p>The page shows no entities.</p>
    {{/each}}
  </nav>
  {{#if this.model.error}}
    <p class="ledger-inspector__error" role="alert">{{this.errorText}}</p>
  {{/if}}
  {{#if this.model.document}}
    <div class="ledger-inspector__body">
      <ol class="ledger-inspector__messages" aria-label="Messages">
        {{#each this.model.rows as |row|}}
          <li aria-current={{if row.selected "true"}}>
            <button type="button" {{on "click" (fn this.model.choose row.index)}}>
              <span class="ledger-inspector__position">{{row.position}}</span>
              <span class="ledger-inspector__type">{{row.type}}</span>
            </button>
          </li>
        {{/each}}
      </ol>
      {{#if this.model.selected}}
        <div class="ledger-inspector__detail">
          <p>
            <button type="button" {{on "click" this.model.previous}}>Previous</button>
            <button type="button" {{on "click" this.model.next}}>Next</button>
            <button type="button" {{on "click" this.model.reload}}>Read again</button>
          </p>
          <dl>
            <dt>Type</dt><dd>{{this.model.selected.type}}</dd>
            <dt>Position</dt><dd>{{this.model.selected.position}}</dd>
            <dt>Global position</dt><dd>{{this.model.selected.globalPosition}}</dd>
            <dt>Time</dt><dd>{{this.model.selected.time}}</dd>
            <dt>ID</dt><dd>{{this.model.selected.id}}</dd>
          </dl>
          <h3>Data</h3>
          <pre class="ledger-inspector__data">{{this.model.dataJson}}</pre>
          <h3>Metadata</h3>
          <pre class="ledger-inspector__metadata">{{this.model.metadataJson}}</pre>
          {{#if this.model.entityJson}}
            <h3>Entity after this message</h3>
            {{#if this.model.changes.length}}
              <ul class="ledger-inspector__changes">
                {{#each this.model.changes as |change|}}
                  <li><code>{{change.key}}</code>: {{change.before}} to {{change.after}}</li>
                {{/each}}
              </ul>
            {{/if}}
            <pre class="ledger-inspector__entity">{{this.model.entityJson}}</pre>
          {{/if}}
        </div>
      {{/if}}
    </div>
  {{/if}}
</section>`,
    { strictMode: true, scope: () => ({ on, fn }) },
  ),
  LedgerInspector,
)
