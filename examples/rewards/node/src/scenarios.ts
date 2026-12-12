// The scenarios of the demo (../../scenarios). Node only: it reads the files.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'

/** The scenarios of the demo, next to this package or in the repository. */
export function scenariosDir(): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (;;) {
    const candidate = join(dir, 'scenarios')
    try {
      if (statSync(candidate).isDirectory()) return candidate
    } catch {
      // Not here: look in the parent.
    }
    const parent = dirname(dir)
    if (parent === dir) throw new Error('No scenarios directory was found')
    dir = parent
  }
}

export interface Scenario {
  name: string
  steps: Record<string, any>[]
}

/** The scenarios of the demo (../../scenarios). */
export function scenarios(): Scenario[] {
  const dir = scenariosDir()
  return readdirSync(dir)
    .filter((file) => file.endsWith('.yaml'))
    .sort()
    .flatMap((file) => (parse(readFileSync(join(dir, file), 'utf8')) as { cases: Scenario[] }).cases)
}
