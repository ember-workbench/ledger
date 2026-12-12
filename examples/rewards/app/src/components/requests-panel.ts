import { setComponentTemplate } from '@ember/component'
import { precompileTemplate } from '@ember/template-compilation'
import Component from '@glimmer/component'
import { requests } from '../backend.js'

/** The command requests of the page, last first: the HTTP status and the result in the answer. */
export default class RequestsPanel extends Component {
  get requests() {
    return requests
  }
}

setComponentTemplate(
  precompileTemplate(
    `<section class="requests" aria-label="Command requests">
  <h2>Command requests</h2>
  <p class="muted">Each <code>POST /scribe/command-runs</code>, and the result in its answer. An async command answers <code>pending</code>; the client then waits for the result.</p>
  <table>
    <thead><tr><th scope="col">Time</th><th scope="col">Command</th><th scope="col">HTTP</th><th scope="col">Result</th></tr></thead>
    <tbody>
      {{#each this.requests as |entry|}}
        <tr data-test-request>
          <td>{{entry.at}}</td>
          <td><code>{{entry.command}}</code></td>
          <td>{{entry.status}}</td>
          <td>{{entry.result}}{{#if entry.replayed}} (replayed){{/if}}</td>
        </tr>
      {{else}}
        <tr><td colspan="4" class="muted">No requests yet.</td></tr>
      {{/each}}
    </tbody>
  </table>
</section>`,
    { strictMode: true },
  ),
  RequestsPanel,
)
