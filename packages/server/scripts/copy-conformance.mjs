// The conformance runner finds the suites next to the package. The repository root has the source.
import { cpSync, rmSync } from 'node:fs'

rmSync('conformance', { recursive: true, force: true })
cpSync('../../conformance', 'conformance', { recursive: true })
