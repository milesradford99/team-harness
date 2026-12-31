// Prometheus and Grafana (D-79): only queries are allowed, everything not listed is refused.
import type { ConnectorField } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { parseSystem, type Route, type SystemConfig } from './systems.ts';
import type { Template } from './templates.ts';

type Row = [path: string, query?: string, method?: string];

const SPAN = 'start end limit';
const PROMETHEUS: Row[] = [
  ['/query', 'query time timeout limit', 'GET POST'],
  ['/query_range', 'query start end step timeout limit', 'GET POST'],
  ['/series', `match[] ${SPAN}`, 'GET POST'],
  ['/labels', `match[] ${SPAN}`, 'GET POST'],
  ['/label/:name/values', `match[] ${SPAN}`],
  ['/metadata', 'metric limit limit_per_metric'],
  ['/rules', 'type'],
  ['/alerts'],
  ['/targets', 'state scrapePool'],
];
const GRAFANA: Row[] = [
  ['/search', 'query type tag folderUIDs limit page'],
  ['/folders', 'limit page'],
  ['/dashboards/uid/:uid'],
  ['/datasources'],
  ['/ds/query', '', 'POST'],
  ['/annotations', 'from to limit dashboardUID tags type'],
];

const FIELDS: ConnectorField[] = [
  { name: 'url', label: tr`Address`, example: 'https://grafana.corp' },
  {
    name: 'address',
    label: tr`Internal address`,
    example: '10.0.0.6:443',
    optional: true,
    hint: tr`Required when the domain resolves to an internal address; leave empty if it can be reached from the internet`,
  },
];

/** The address may contain a path, such as `https://ops.corp/grafana`. */
function site(value: string) {
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (!url || !/^https?:$/.test(url.protocol) || url.search || url.hash || url.username)
    throw new Error(tr`The address must be a complete URL, for example https://grafana.corp.`);
  return {
    host: url.host,
    base: url.pathname.replace(/\/+$/, ''),
    origin: url.origin,
    plain: url.protocol === 'http:',
  };
}

interface About {
  name: string;
  resource: string;
  /** The API prefix, appended to the address. */
  api: string;
  /** The address read when verifying the connection, appended to the prefix. */
  check: string;
  rows: Row[];
  about: (base: string) => string;
}

function system(a: About, v: Record<string, string>, key: string | undefined, sensitive: boolean): SystemConfig {
  const { host, base, origin, plain } = site(v.url ?? '');
  if (plain && key)
    throw new Error(
      tr`The address uses plain HTTP, and the gateway will not add a credential. Use HTTPS, or leave the credential empty.`,
    );
  const route = ([path, query, method]: Row): Route => ({
    path,
    resource: a.resource,
    ...(method ? { method: method.split(' '), access: 'read' } : {}),
    ...(query ? { query: query.split(' ') } : {}),
  });
  return parseSystem({
    name: a.name,
    category: 'monitor',
    about: a.about(`${origin}${base}`),
    hosts: [host, ...(v.address ? [v.address] : [])],
    api: `${base}${a.api}`,
    check: `${origin}${base}${a.api}${a.check}`,
    ...(key ? { keys: { read: key } } : {}),
    routes: a.rows.map(route),
    resources: sensitive ? [] : [a.resource],
    ...(sensitive ? { sensitive: [a.resource] } : {}),
  });
}

export const prometheus: Template = {
  category: 'monitor',
  vendor: 'Prometheus',
  about: tr`Queries metrics, alerting rules and scrape targets over HTTP, read-only.`,
  prepare: [
    tr`Make sure the machine running the service can reach Prometheus.`,
    tr`If there is an authenticating gateway in front, prepare a read-only Bearer token.`,
  ],
  key: 'prometheus',
  fields: [
    { ...(FIELDS[0] as ConnectorField), example: 'http://prometheus.corp:9090' },
    { ...(FIELDS[1] as ConnectorField), example: '10.0.0.7:9090' },
    {
      name: 'secret',
      label: tr`Token`,
      secret: true,
      optional: true,
      hint: tr`Leave empty if no authentication is needed`,
    },
  ],
  make: (v, sensitive) =>
    system(
      {
        name: 'prometheus',
        resource: 'metrics',
        api: '/api/v1',
        check: '/query?query=1',
        rows: PROMETHEUS,
        about: (base) => tr`Prometheus metrics: use curl to call query APIs such as ${base}/api/v1/query`,
      },
      v,
      v.secret ? 'prometheus' : undefined,
      sensitive,
    ),
};

export const grafana: Template = {
  category: 'monitor',
  vendor: 'Grafana',
  about: tr`Views dashboards over HTTP and queries data sources through Grafana, read-only.`,
  prepare: [
    tr`In Administration → Users and access → Service accounts, create a service account with the Viewer role and generate a token.`,
    tr`Use read-only accounts for the data sources themselves: through Grafana, the agent can run any query on them.`,
  ],
  key: 'grafana',
  fields: [...FIELDS, { name: 'secret', label: tr`Service account token`, secret: true, example: 'glsa_…' }],
  make: (v, sensitive) =>
    system(
      {
        name: 'grafana',
        resource: 'grafana',
        api: '/api',
        check: '/search?limit=1',
        rows: GRAFANA,
        about: (base) =>
          tr`Grafana dashboards and data sources: use curl to call ${base}/api/search, /api/dashboards/uid/ and /api/ds/query`,
      },
      v,
      'grafana',
      sensitive,
    ),
};
