// The common description of connecting a vendor (D-79): whether requests go through the gateway or commands run on the
// service's side, categories, preparation steps and fields all have the same form.
// Each vendor is declared in gateway or tools, and the admin console builds pages and forms from that, with nothing
// written for a particular vendor.

/** Categories: collaboration, code hosting, cloud, monitoring, databases, public information, internal systems. */
export type Category = 'chat' | 'code' | 'cloud' | 'monitor' | 'database' | 'public' | 'internal';

/** A field for the admin to fill in. */
export interface ConnectorField {
  name: string;
  label: string;
  example?: string;
  hint?: string;
  optional?: boolean;
  /** A credential: never shown, and stored only on this machine. */
  secret?: boolean;
  /** Must be one of these; the first is the default. */
  options?: [value: string, label: string][];
}

export interface Connector {
  category: Category;
  /** The vendor, such as "Feishu" or "Alibaba Cloud". */
  vendor: string;
  /** Tells several connections of the same vendor apart, such as "Docs". */
  part?: string;
  /** One sentence on what the agent can do with it. */
  about: string;
  /** How to prepare a dedicated account with the vendor, one step per item; text in backquotes is shown as code. */
  prepare: string[];
  /** The vendor's admin page to open for preparing the account. */
  site?: string;
  /** Limits that must be known before connecting. */
  caution?: string;
  /**
   * Supports signing in (D-97): the preparation before clicking sign in, one step per item; prepare then explains how
   * to get the token to paste. Without this, only credentials can be entered.
   */
  login?: {
    /** When to sign in and when to paste a token, shown while choosing between them. */
    about: { login: string; token: string };
    prepare: string[];
    caution?: string;
  };
}
