import { type Kysely, sql, type Transaction } from 'kysely'
import { DuplicateMessageIdError, ExpectedVersionError } from '../errors.js'
import { newMessage, type MessageData, type NewMessage } from '../message-data.js'
import type { Capability, MessageStore, MessageWriter, ReadCategoryOptions } from '../message-store.js'
import { cardinalIdOf, categoryOf, groupHash } from '../stream-name.js'
import { checkExpectedVersion } from './memory.js'

export type SqlDialect = 'postgres' | 'mysql' | 'sqlite'

export interface KyselyStoreOptions {
  dialect: SqlDialect
  /** The table of messages. The lock table is `<table>_locks`. */
  table?: string
}

const COLUMNS = ['global_position', 'message_id', 'stream_name', 'position', 'type', 'data', 'metadata'] as const

/**
 * A message store in one SQL table, through Kysely. It runs on PostgreSQL, MySQL and SQLite, on
 * the table of docs/sql-table.md, the same table as the Active Record and Django adapters.
 *
 * A write locks the category of its stream until its transaction ends, so a consumer does not
 * skip a message that commits late: `pg_advisory_xact_lock` on PostgreSQL, a row lock in the lock
 * table on MySQL. SQLite has one writer at a time.
 */
export class KyselyStore implements MessageStore {
  readonly capabilities: readonly Capability[]
  readonly dialect: SqlDialect
  readonly table: string

  constructor(
    readonly db: Kysely<any>,
    options: KyselyStoreOptions,
  ) {
    this.dialect = options.dialect
    this.table = options.table ?? 'ledger_messages'
    // Kysely gives SQLite one connection. A read then waits for an open transaction, so a write
    // cannot commit late, and the store suite case for it does not apply.
    this.capabilities = this.dialect === 'sqlite' ? ['consumer_groups'] : ['transaction', 'consumer_groups']
  }

  async write(messages: NewMessage[], streamName: string, options: { expectedVersion?: number | null } = {}) {
    return this.db.transaction().execute((trx) => this.#write(trx, messages, streamName, options.expectedVersion))
  }

  async transaction<T>(fn: (writer: MessageWriter) => Promise<T>): Promise<T> {
    return this.db.transaction().execute((trx) =>
      fn({
        db: trx,
        write: (messages, streamName, options = {}) => this.#write(trx, messages, streamName, options.expectedVersion),
        readCategory: (category, options = {}) => this.#readCategory(trx, category, options),
      }),
    )
  }

  async readStream(streamName: string, options: { position?: number; batchSize?: number } = {}) {
    const rows = await this.#select()
      .where('stream_name', '=', streamName)
      .where('position', '>=', options.position ?? 0)
      .orderBy('position')
      .limit(options.batchSize ?? 1000)
      .execute()
    return rows.map((row) => this.#row(row))
  }

  async readCategory(category: string, options: ReadCategoryOptions = {}) {
    return this.#readCategory(this.db, category, options)
  }

  async #readCategory(db: Kysely<any>, category: string, options: ReadCategoryOptions) {
    let query = this.#select(db)
      .where('category', '=', category)
      .where('global_position', '>=', options.position ?? 1)
    if (options.correlation != null) query = query.where('correlation', '=', options.correlation)
    if (options.consumerGroupSize != null) {
      // Integers in the SQL, not parameters: MySQL computes `%` with a string operand in floating
      // point, which is not exact for 64-bit hashes.
      const size = integer(options.consumerGroupSize)
      const member = integer(options.consumerGroupMember ?? 0)
      query = query.where(sql<boolean>`(ABS(group_hash) % ${sql.raw(String(size))}) = ${sql.raw(String(member))}`)
    }
    const rows = await query.orderBy('global_position').limit(options.batchSize ?? 1000).execute()
    return rows.map((row) => this.#row(row))
  }

  async lastMessage(streamName: string) {
    const row = await this.#select().where('stream_name', '=', streamName).orderBy('position', 'desc').limit(1).executeTakeFirst()
    return row ? this.#row(row) : null
  }

  async streamVersion(streamName: string) {
    return this.#version(this.db, streamName)
  }

  async messageById(id: string) {
    const row = await this.#select().where('message_id', '=', id).limit(1).executeTakeFirst()
    return row ? this.#row(row) : null
  }

  async readByCausation(id: string) {
    const rows = await this.#select().where('causation_id', '=', id).orderBy('global_position').execute()
    return rows.map((row) => this.#row(row))
  }

  async clear() {
    await this.db.deleteFrom(this.table).execute()
  }

  #select(db: Kysely<any> = this.db) {
    const time = this.dialect === 'sqlite' ? sql<string>`time` : this.dialect === 'mysql' ? sql<string>`CAST(time AS CHAR)` : sql<string>`CAST(time AS TEXT)`
    return db.selectFrom(this.table).select([...COLUMNS, time.as('time_text')])
  }

  #row(row: Record<string, any>): MessageData {
    return {
      id: row['message_id'],
      type: row['type'],
      streamName: row['stream_name'],
      position: Number(row['position']),
      globalPosition: Number(row['global_position']),
      data: parseJson(row['data']),
      metadata: parseJson(row['metadata']),
      time: new Date(`${String(row['time_text']).replace(' ', 'T')}Z`),
    }
  }

  async #version(db: Kysely<any>, streamName: string): Promise<number | null> {
    const row = await db
      .selectFrom(this.table)
      .select((eb) => eb.fn.max('position').as('version'))
      .where('stream_name', '=', streamName)
      .executeTakeFirst()
    return row?.['version'] === null || row?.['version'] === undefined ? null : Number(row['version'])
  }

  async #write(trx: Transaction<any>, input: NewMessage[], streamName: string, expectedVersion: number | null | undefined) {
    const messages = input.map(newMessage)
    const category = categoryOf(streamName)
    try {
      await this.#lock(trx, category)
      const current = await this.#version(trx, streamName)
      checkExpectedVersion(expectedVersion, current, streamName)
      const ids = messages.map((message) => message.id)
      const existing = ids.length ? await trx.selectFrom(this.table).select('message_id').where('message_id', 'in', ids).execute() : []
      if (new Set(ids).size !== ids.length || existing.length > 0) {
        throw new DuplicateMessageIdError('A message ID is already in the message store')
      }
      const time = sqlTime(new Date())
      const hash = groupHash(cardinalIdOf(streamName) ?? '').toString()
      let position = current ?? -1
      const rows = messages.map((message) => {
        position += 1
        const correlation = message.metadata['correlationStreamName']
        const causation = message.metadata['causationMessageId']
        return {
          message_id: message.id,
          stream_name: streamName,
          category,
          position,
          type: message.type,
          data: JSON.stringify(message.data),
          metadata: JSON.stringify(message.metadata),
          time,
          group_hash: hash,
          correlation: typeof correlation === 'string' ? categoryOf(correlation) : null,
          causation_id: typeof causation === 'string' ? causation : null,
        }
      })
      if (rows.length) await trx.insertInto(this.table).values(rows).execute()
      return position
    } catch (error) {
      throw mapUniqueError(error, streamName)
    }
  }

  async #lock(trx: Transaction<any>, category: string) {
    if (this.dialect === 'postgres') {
      await sql`SELECT pg_advisory_xact_lock(${groupHash(category).toString()}::bigint)`.execute(trx)
    } else if (this.dialect === 'mysql') {
      // The upsert takes an exclusive lock on the row of the category until the transaction ends.
      await sql`INSERT INTO ${sql.table(`${this.table}_locks`)} (category) VALUES (${category}) ON DUPLICATE KEY UPDATE category = category`.execute(trx)
    }
  }
}

function integer(value: number): number {
  if (!Number.isInteger(value)) throw new TypeError(`${value} is not an integer`)
  return value
}

const parseJson = (value: unknown): Record<string, unknown> =>
  (typeof value === 'string' ? JSON.parse(value) : (value ?? {})) as Record<string, unknown>

/** A UTC time with microseconds, with no zone: `2026-12-12 01:59:44.192000`. */
const sqlTime = (date: Date): string => `${date.toISOString().replace('T', ' ').replace('Z', '')}000`

function mapUniqueError(error: unknown, streamName: string): unknown {
  if (error instanceof ExpectedVersionError || error instanceof DuplicateMessageIdError) return error
  const text = `${(error as { code?: string }).code ?? ''} ${(error as Error).message ?? ''} ${(error as { constraint?: string }).constraint ?? ''}`
  const unique = /23505|ER_DUP_ENTRY|SQLITE_CONSTRAINT|UNIQUE constraint|Duplicate entry|duplicate key/i.test(text)
  if (!unique) return error
  if (text.includes('message_id')) return new DuplicateMessageIdError((error as Error).message)
  return new ExpectedVersionError(`A write to ${streamName} had a version conflict`)
}

/** Creates the tables of docs/sql-table.md. Use it in a migration, or in tests. */
export async function createLedgerTables(db: Kysely<any>, options: KyselyStoreOptions): Promise<void> {
  const table = options.table ?? 'ledger_messages'
  const { dialect } = options
  let create = db.schema.createTable(table)
  if (dialect === 'postgres') create = create.addColumn('global_position', 'bigserial', (column) => column.primaryKey())
  else if (dialect === 'mysql') create = create.addColumn('global_position', 'bigint', (column) => column.autoIncrement().primaryKey())
  else create = create.addColumn('global_position', 'integer', (column) => column.primaryKey().autoIncrement())
  const json = dialect === 'sqlite' ? 'text' : 'json'
  await create
    .addColumn('message_id', 'varchar(64)', (column) => column.notNull())
    .addColumn('stream_name', 'varchar(255)', (column) => column.notNull())
    .addColumn('category', 'varchar(255)', (column) => column.notNull())
    .addColumn('position', 'bigint', (column) => column.notNull())
    .addColumn('type', 'varchar(255)', (column) => column.notNull())
    .addColumn('data', json, (column) => column.notNull())
    .addColumn('metadata', json, (column) => column.notNull())
    .addColumn('time', sql.raw(dialect === 'postgres' ? 'timestamp(6)' : dialect === 'mysql' ? 'datetime(6)' : 'datetime(6)'), (column) =>
      column.notNull(),
    )
    .addColumn('group_hash', 'bigint', (column) => column.notNull())
    .addColumn('correlation', 'varchar(255)')
    .addColumn('causation_id', 'varchar(64)')
    .execute()
  await db.schema.createIndex(`${table}_message_id`).on(table).column('message_id').unique().execute()
  await db.schema.createIndex(`${table}_stream_position`).on(table).columns(['stream_name', 'position']).unique().execute()
  await db.schema.createIndex(`${table}_category`).on(table).columns(['category', 'global_position']).execute()
  await db.schema.createIndex(`${table}_causation_id`).on(table).column('causation_id').execute()
  await db.schema
    .createTable(`${table}_locks`)
    .addColumn('category', 'varchar(255)', (column) => column.notNull().primaryKey())
    .execute()
}

export async function dropLedgerTables(db: Kysely<any>, options: { table?: string } = {}): Promise<void> {
  const table = options.table ?? 'ledger_messages'
  await db.schema.dropTable(table).ifExists().execute()
  await db.schema.dropTable(`${table}_locks`).ifExists().execute()
}
