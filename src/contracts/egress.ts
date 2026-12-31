// The contract for outgoing requests (executor and gateway): every request leaving the sandbox is decided here first.
// Only the method, address and headers are looked at, never the body (D-54).
import type { Identity } from './channel.ts';

export interface EgressRequest {
  // Attribution: decided by which runner's channel the request came through, never by its content (INV-07).
  sessionKey: string;
  turnId: number;
  commander: Identity;
  /**
   * This turn is read-only (a temporary session for comparisons): all writes are refused. Like the attribution, this
   * comes from the service and not from the request.
   */
  readOnly?: boolean;
  /**
   * The bot whose session this is, not set for the first (D-88). Also from the service: it decides the address and key
   * of model requests (INV-19).
   */
  bot?: string;
  // The request itself
  method: string;
  url: string;
  headers: Record<string, string>;
}

export type EgressVerdict =
  | { action: 'allow'; setHeaders?: [string, string][]; removeHeaders?: string[] }
  | { action: 'deny'; reason: string; status?: number };

export interface EgressDecider {
  /**
   * Hosts explicitly written in the settings (`host:port`). The sandbox agrees to connect to them, and internal
   * addresses only if they are listed here;
   * for all others it only connects to public domains on ports 80 and 443. Every request still goes through decide.
   */
  readonly reachableHosts: string[];
  /** Throwing means refusing. */
  decide(req: EgressRequest): Promise<EgressVerdict>;
}
