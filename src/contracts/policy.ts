// The contract for permissions (gateway and policy, D-54, D-55): the gateway translates a request into what it needs,
// and policy decides whether this turn has it.
// There is only one kind of permission: a system, a resource, and read or write. No platform's names or concepts appear
// here.
import type { Identity } from './channel.ts';

/** The only way to write an identity: `<channel>:<id in the channel>`, such as `feishu:on_xxx`. */
export type IdentityKey = string;

/**
 * The only way to write a group: `<channel>:<space>`, such as `feishu:oc_xxx`; a private chat with one person is
 * `<channel>:dm:<space>` (D-69).
 */
export type GroupKey = string;

export type Access = 'read' | 'write';

/** A resource in a system, such as shop/order-service in gitlab or order in logs. */
export interface ResourceRef {
  system: string;
  name: string;
}

/**
 * One write operation with explicit parameters (D-79): "Approve once" is only valid once for exactly these parameters,
 * and changing them needs a new request.
 */
export interface ActionCall {
  /** Such as `orders refund`, for people to read. */
  name: string;
  /** All parameters, listed one by one on the approval card. */
  params: { name: string; value: string }[];
  /** A digest of the operation, the resource and the parameters. */
  digest: string;
}

/** What a request needs: reading or writing a resource, or merely reading a public website without credentials. */
export type Need =
  { kind: 'resource'; ref: ResourceRef; access: Access; action?: ActionCall } | { kind: 'web'; host: string };

export interface AccessRequest {
  // Attribution: from the runner's channel, never from the request's content (INV-07).
  sessionKey: string;
  turnId: number;
  commander: Identity;
  /** This turn is read-only: writes are always refused, without opening a request. */
  readOnly?: boolean;
  need: Need;
  /** The request that caused it, for people to read, such as `POST git.corp/api/v4/projects/…`. */
  request: string;
}

/**
 * What allows this permission: which grant, given by whom, with the request id if it came from an approval. Recorded
 * with every outgoing request (INV-05).
 */
export interface Grounds {
  /** `channel:id`; `cli:<system user>` for commands typed on the machine. */
  by: string;
  ticket?: string;
}

/**
 * reason is passed to the model unchanged, so it must be understandable and say what to do next. Includes the id if an
 * approval request was opened.
 */
export type AccessVerdict =
  { decision: 'allow'; grounds?: Grounds } | { decision: 'deny'; reason: string; ticket?: string };

export interface Authorizer {
  /** Throwing means refusing. Checked anew for every request, so a revocation takes effect with the next one. */
  authorize(req: AccessRequest): AccessVerdict;
  /**
   * Only asks what allows this turn a permission; undefined if nothing does, without opening an approval request. When
   * the gateway issues a credential for requests whose resource cannot be seen (GraphQL), it uses this to decide which
   * repositories the credential covers.
   */
  grounds(req: Omit<AccessRequest, 'need' | 'request'>, ref: ResourceRef, access: Access): Grounds | undefined;
  /**
   * Whether a resource is registered. Public content that is not registered may be read without credentials, which the
   * gateway decides.
   */
  registered(ref: ResourceRef): boolean;
}
