import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { Kysely, MysqlDialect, PostgresDialect, SqliteDialect } from 'kysely'
import { createPool } from 'mysql2'
import pg from 'pg'
import { afterAll, beforeAll, describe } from 'vitest'
import { createLedgerTables, dropLedgerTables, KyselyStore, type SqlDialect } from '../src/stores/kysely.js'
import { runtimeSuite, storeSuite } from './support/suites.js'

// SQLite always runs. PostgreSQL runs when LEDGER_DATABASE_URL is set, and MySQL when
// LEDGER_MYSQL_URL is set (mysql://user:password@host:port/database).
const databases: [string, SqlDialect, () => Kysely<any>][] = [
  [
    'sqlite',
    'sqlite',
    () => new Kysely({ dialect: new SqliteDialect({ database: new Database(join(mkdtempSync(join(tmpdir(), 'ledger-')), 'ledger.sqlite3')) }) }),
  ],
]
const postgres = process.env['LEDGER_DATABASE_URL']
if (postgres) {
  databases.push(['postgres', 'postgres', () => new Kysely({ dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: postgres, max: 25 }) }) })])
}
const mysql = process.env['LEDGER_MYSQL_URL']
if (mysql) {
  // A local test server with no TLS: MySQL 8.4 (caching_sha2_password) sends its key, and mysql2 3.26 refuses that by default.
  databases.push([
    'mysql',
    'mysql',
    () => new Kysely({ dialect: new MysqlDialect({ pool: createPool({ uri: mysql, connectionLimit: 25, allowPublicKeyRetrieval: true }) }) }),
  ])
}

for (const [name, dialect, connect] of databases) {
  describe(`kysely on ${name}`, () => {
    const db = connect()
    const store = new KyselyStore(db, { dialect, table: 'ledger_messages_node' })

    beforeAll(async () => {
      await dropLedgerTables(db, { table: store.table })
      await createLedgerTables(db, { dialect, table: store.table })
    })
    afterAll(() => db.destroy())

    storeSuite(() => store)
    runtimeSuite(() => store)
  })
}
