import { setComponentTemplate } from '@ember/component'
import { on } from '@ember/modifier'
import { precompileTemplate } from '@ember/template-compilation'
import Component from '@glimmer/component'
import { not } from '../format.js'
import type { Runner } from '../runner.js'

/** The last command of a page: its result, its events, and the buttons that send it again. */
export default class ResultPanel extends Component<{ Args: { runner: Runner } }> {
  sameId = (): void => void this.args.runner.repeat(true)
  newId = (): void => void this.args.runner.repeat(false)
}

setComponentTemplate(
  precompileTemplate(
    `<section class="result" aria-label="Last command" data-test-result data-test-runs={{@runner.runs}}>
  <h3>Last command</h3>
  {{#if @runner.busy}}
    <p class="muted">The command runs.</p>
  {{/if}}
  {{#let @runner.outcome as |outcome|}}
    {{#if outcome}}
      <p><strong>{{outcome.label}}</strong> <code>{{outcome.command}}</code></p>
      {{#if outcome.error}}
        <p class="status status--error" data-test-status="error">{{outcome.error}}</p>
      {{else}}
        <p class="status status--{{outcome.status}}" data-test-status={{outcome.status}}>
          {{outcome.status}}{{#if outcome.reason}}: <code data-test-reason>{{outcome.reason}}</code>{{/if}}
        </p>
        {{#if outcome.replayed}}
          <p class="replayed" data-test-replayed>Replayed. The server had this client ID, so it gave the first result again and wrote nothing.</p>
        {{/if}}
        {{#if outcome.events.length}}
          <p>Events: {{#each outcome.events as |type|}}<code class="event">{{type}}</code> {{/each}}</p>
        {{/if}}
      {{/if}}
      <p class="muted">Client ID <code>{{outcome.clientId}}</code>. {{outcome.ms}} ms.</p>
      <p class="buttons">
        <button type="button" class="secondary" disabled={{not @runner.canRepeat}} {{on "click" this.sameId}} data-test-same-id>Send again with the same client ID</button>
        <button type="button" class="secondary" disabled={{not @runner.canRepeat}} {{on "click" this.newId}} data-test-new-id>Send again with a new client ID</button>
      </p>
    {{else}}
      <p class="muted">No command yet.</p>
    {{/if}}
  {{/let}}
</section>`,
    { strictMode: true, scope: () => ({ on, not }) },
  ),
  ResultPanel,
)
