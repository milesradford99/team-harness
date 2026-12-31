// Vendors that can be connected by filling in a form (D-79): the token is in a header, the method and address show
// whether it reads or writes, commands work directly in the sandbox, and the gateway adds the credential.
// To add one, write a template and register it here. Code hosting needs repositories to be chosen and has its own step
// instead.
import type { Connector, ConnectorField } from '../contracts/index.ts';
import { feishu } from './presets-feishu.ts';
import { grafana, prometheus } from './presets-monitor.ts';
import type { SystemConfig } from './systems.ts';

export interface Template extends Connector {
  /** The name the credential is stored under. */
  key: string;
  fields: ConnectorField[];
  /**
   * Builds connection settings from what was filled in and throws an explanation if it is wrong. sensitive: readable
   * only by chosen groups.
   */
  make(values: Record<string, string>, sensitive: boolean): SystemConfig;
}

/** The key is the system name after connecting. */
export const TEMPLATES: Record<string, Template> = { feishu, prometheus, grafana };
