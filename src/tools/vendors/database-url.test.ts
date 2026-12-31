// D-118: splitting a database connection string into form fields.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { readDatabaseUrl } from './database-url.ts';

const pg = (text: string) => readDatabaseUrl(text, ['postgresql', 'postgres'], 5432);

it('splits out the address, database, account, password and encryption; no port means the default, and escaped characters are restored', () => {
  assert.deepEqual(pg(' postgres://ro:p%40ss%2F1@Db.corp/orders?sslmode=verify-full&channel_binding=require\n'), {
    ...{ DB: 'Db.corp:5432', DB_NAME: 'orders', DB_USER: 'ro', DB_PASSWORD: 'p@ss/1', DB_TLS: 'verify' },
  });
  assert.deepEqual(readDatabaseUrl('mysql://ro:x@10.0.0.5:3307/shop?ssl-mode=REQUIRED', ['mysql'], 3306), {
    ...{ DB: '10.0.0.5:3307', DB_NAME: 'shop', DB_USER: 'ro', DB_PASSWORD: 'x', DB_TLS: 'require' },
  });
  assert.equal(pg('postgres://a:b@h/x?sslmode=disable').DB_TLS, 'off');
});

it('leaves out what is not written, for the form to decide; JDBC puts the account in the parameters', () => {
  assert.deepEqual(pg('postgresql://h:1/'), { DB: 'h:1' });
  assert.equal(pg('postgres://a:b@h/x?sslmode=prefer').DB_TLS, undefined);
  assert.deepEqual(pg('jdbc:postgresql://h/x?user=ro&password=p1'), {
    ...{ DB: 'h:5432', DB_NAME: 'x', DB_USER: 'ro', DB_PASSWORD: 'p1' },
  });
});

it('says why when it cannot be read, without the password from the connection string', () => {
  const cases: [string, RegExp][] = [
    ['mysql://a:hush@h/x', /应以 postgresql:\/\/ 开头/],
    ['hush', /应以 postgresql:\/\/ 开头/],
    ['postgres://a:hush@h1:5432,h2:5432/x', /应为一台主机/],
    ['postgres://a:hush/1@h/x', /应为一台主机/],
    ['postgres://a:hush%@h/x', /%25/],
  ];
  for (const [text, why] of cases)
    assert.throws(
      () => pg(text),
      (e: Error) => why.test(e.message) && !e.message.includes('hush'),
      text,
    );
});
