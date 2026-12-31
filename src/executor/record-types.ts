// An entry in a transcript, common to all agents, and small helpers for taking values out of JSON: agents write the
// transcripts, so any type is possible.
import { tr } from '../lang/index.ts';

interface Base {
  at: string;
  /** Of a subagent. */
  inner?: boolean;
}

export interface ToolEntry extends Base {
  kind: 'tool';
  id: string;
  name: string;
  input: Record<string, unknown>;
  /** If missing, it is still running or was interrupted. */
  result?: { at: string; text: string; error: boolean };
  /** What the subagent it started did. */
  inside?: RecordEntry[];
}

export type RecordEntry =
  /** What it was sent, including the context added by the service. */
  | (Base & { kind: 'received'; text: string })
  /** Not said by anyone, but it sees this too: system prompt, rules, description of the environment. */
  | (Base & { kind: 'background'; title: string; text: string })
  | (Base & { kind: 'said' | 'thought'; text: string })
  /** The summary that replaces earlier content when a conversation gets too long. */
  | (Base & { kind: 'summary'; text: string })
  | ToolEntry;

/**
 * A tool's result is on a line of its own and is joined to its call after reading. child is the subagent it started.
 */
export type RecordPiece =
  RecordEntry | (Base & { kind: 'result'; id: string; text: string; error: boolean; child?: string });

export type Json = Record<string, unknown>;

export const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
export const list = (v: unknown): Json[] => (Array.isArray(v) ? v.map(obj) : []);
export const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The content of a message: a piece of text or a list of blocks. */
export const blocks = (content: unknown): Json[] =>
  typeof content === 'string' ? [{ type: 'text', text: content }] : list(content);
export const textOf = (content: unknown): string =>
  blocks(content)
    .map((b) => (b.type === 'image' ? tr`(image)` : str(b.text)))
    .filter(Boolean)
    .join('\n');
