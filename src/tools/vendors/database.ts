// PostgreSQL and MySQL: not HTTP, so read-only query programs written by the platform connect to them (D-79).

import { tr } from '../../lang/index.ts';
import type { Param } from '../manifest.ts';
import { type Builtin, builtin, program } from './builtin.ts';
import { readDatabaseUrl } from './database-url.ts';

const text = (description: string, more: Partial<Param> = {}): Param => ({ type: 'string', description, ...more });
const count = (description: string): Param => ({ type: 'number', description, optional: true });

const database = (vendor: string, port: number, file: string, schemes: string[]): Builtin =>
  builtin({
    category: 'database',
    vendor,
    about: tr`Lists tables and columns and runs read-only SQL with CSV results. Rows and time are limited.`,
    prepare: [
      tr`Create a read-only account in the database. Every SQL statement runs in a read-only transaction, but functions with side effects can only be limited by the permissions of the account.`,
      tr`Make sure the machine running the service can connect to the database.`,
    ],
    program: program(file),
    paste: {
      label: tr`Connection string`,
      example: tr`${schemes[0]}://readonly:password@orders-db.corp:${port}/orders`,
      read: (text) => readDatabaseUrl(text, schemes, port),
      name: 'DB_NAME',
    },
    fields: [
      { where: 'connect', name: 'DB', label: tr`Address`, example: `orders-db.corp:${port}` },
      { where: 'env', name: 'DB_NAME', label: tr`Database name`, example: 'orders' },
      { where: 'env', name: 'DB_USER', label: tr`User name`, example: 'readonly' },
      { where: 'keys', name: 'DB_PASSWORD', label: tr`Password` },
      {
        where: 'env',
        name: 'DB_TLS',
        label: tr`Encryption`,
        optional: true,
        options: [
          ['off', tr`Not encrypted`],
          ['require', tr`Encrypted, certificate not checked`],
          ['verify', tr`Encrypted, certificate checked`],
        ],
      },
    ],
    check: ['schema'],
    actions: {
      query: {
        description: tr`Runs a read-only SQL statement and outputs CSV with the column names in the first row`,
        access: 'read',
        input: {
          sql: text(tr`One SQL statement`),
          limit: count(tr`The most rows to return, 200 by default, 10000 at most`),
        },
      },
      schema: {
        description: tr`Lists all tables; with --table, lists the columns of that table`,
        access: 'read',
        input: { table: text(tr`The table name, possibly with a schema, such as public.orders`, { optional: true }) },
      },
    },
  });

export const postgres = database('PostgreSQL', 5432, '../builtin/postgres.ts', ['postgresql', 'postgres']);
export const mysql = database('MySQL', 3306, '../builtin/mysql.ts', ['mysql', 'mariadb']);
