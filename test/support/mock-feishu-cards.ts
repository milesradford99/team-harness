// Card entities in the Feishu mock: creating, updating as a whole and streaming text. The sequence number must grow,
// and streaming must be on.
/** A card entity. log is what happened in order: whole updates, or streamed text. */
export interface CardEntity {
  json: string;
  seq: number;
  streaming: boolean;
  log: string[];
  uuids: Set<string>;
}

/** What is chosen in a form, by the name of each field; a string is typed into its text box instead. */
export type Picked = Record<string, string[] | string>;

/**
 * What the client sends for a button: its callback value, and what was chosen in the form around it. The real client
 * gives a string for a single choice and a list where several are possible, and what is typed outside a form on its own.
 */
export function pressed(json: string | undefined, button: string, picked?: Picked) {
  let value: unknown;
  const form: Record<string, unknown> = {};
  let typed: unknown;
  JSON.parse(json ?? '{}', (k, v) => {
    if (k === 'value' && v?.th_button === button) value = v;
    if (v?.tag === 'input') {
      const words = picked?.[v.name.replace(/_typed$/, '')];
      if (v.behaviors) typed = words;
      else form[v.name] = typeof words === 'string' ? words : '';
      return v;
    }
    const chosen = picked?.[v?.name];
    if (Array.isArray(chosen) && v.tag === 'select_static') form[v.name] = chosen[0];
    if (Array.isArray(chosen) && v.tag === 'multi_select_static') form[v.name] = chosen;
    return v;
  });
  if (typeof typed === 'string') return { value, typed };
  return { value, ...(picked ? { form } : {}) };
}

export function cardkit(
  cards: Map<string, CardEntity>,
  newId: () => string,
  method: string,
  path: string,
  j: Record<string, unknown>,
) {
  const streaming = (json: string) =>
    (JSON.parse(json) as { config: { streaming_mode?: boolean } }).config.streaming_mode === true;
  if (method === 'POST') {
    const id = newId();
    const json = String(j.data);
    cards.set(id, { json, seq: 0, streaming: streaming(json), log: [json], uuids: new Set() });
    return { code: 0, data: { card_id: id } };
  }
  const [, id = '', element] = /cards\/([^/]+)(?:\/elements\/([^/]+)\/content)?$/.exec(path) ?? [];
  const card = cards.get(id);
  if (!card) return { code: 200740, msg: 'card not exist' };
  // Retries of one update share a uuid; one already done counts as a success.
  if (typeof j.uuid === 'string' && card.uuids.has(j.uuid)) return { code: 0, data: {} };
  if (Number(j.sequence) <= card.seq) return { code: 300317, msg: 'sequence number compare failed' };
  if (element) {
    if (!card.streaming) return { code: 300309, msg: 'streaming mode is closed' };
    let found = false;
    card.json = JSON.stringify(
      JSON.parse(card.json, (_k, v) => {
        if (v?.element_id !== element) return v;
        found = true;
        return { ...v, content: j.content };
      }),
    );
    if (!found) return { code: 300313, msg: 'element not found' };
    card.log.push(String(j.content));
  } else {
    card.json = (j.card as { data: string }).data;
    card.streaming = streaming(card.json);
    card.log.push(card.json);
  }
  card.seq = Number(j.sequence);
  card.uuids.add(String(j.uuid));
  return { code: 0, data: {} };
}

/** A card entity can only be sent once, and this is checked before the uuid (seen in a real group, 2026-12-30). */
export function sentAgain(content: string, messages: { body: { content: string } }[]) {
  if (!content.includes('"card_id"') || !messages.some((m) => m.body.content === content)) return undefined;
  const msg = 'Failed to create card content, ext=ErrCode: 200780; ErrMsg: card binding biz count over limit;';
  return { code: 230099, msg };
}
