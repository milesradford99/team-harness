// Every change to what comes with Claude Code is here, each with its reason; anything not mentioned stays available
// (D-30, D-39, D-111).
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import type { Own, TurnJob } from './agent.ts';

/**
 * Timers inside a session never fire, because the process exits after every turn (D-30). Plan mode needs someone to
 * read the plan and approve it, and nobody is there (D-63). The last three are of no use, yet their descriptions take
 * up context in every turn (D-111): subagents and tasks already do what Workflow can; ReportFindings only shows in
 * Claude Code's own interface; the other sessions ListAgents looks for are not visible here (INV-06).
 */
export const OFF = [
  ...['CronCreate', 'ScheduleWakeup', 'EnterPlanMode', 'ExitPlanMode'],
  ...['Workflow', 'ReportFindings', 'ListAgents'],
];

/**
 * Built-in skills that change Claude Code's own terminal, plugins and settings, or that need the tools turned off above
 * (D-111). disableBundledSkills is not used, because it also turns off the ones that are useful for writing code.
 */
export const FEWER_SKILLS: Options['settings'] & object = {
  skillOverrides: {
    ...{ loop: 'off', 'workflow-authoring': 'off', 'plugin-authoring': 'off' },
    ...{ 'keybindings-help': 'off', 'update-config': 'off', 'fewer-permission-prompts': 'off' },
  },
};

/**
 * Read both CLAUDE.md and AGENTS.md. By default, once the working directory has a CLAUDE.md, not even AGENTS.md in
 * subdirectories is read, and business repositories are all in subdirectories. The same content is not read twice, so
 * the CLAUDE.md in the root can still import AGENTS.md.
 * https://code.claude.com/docs/en/memory#agents-md
 */
export const READ_BOTH: Options['settings'] & object = {
  pluginConfigs: { 'cc-plugin-agents-md@builtin': { options: { instructionFiles: 'claude-md-and-agents-md' } } },
};

/**
 * Turns off the session quality survey and the automatic upload of sessions to claude.ai. Direct mode keeps the domain
 * safety check before opening a page.
 */
export const NO_REPORTING: Options['settings'] & object = {
  feedbackSurveyRate: 0,
  autoUploadSessions: false,
};

/**
 * Used when "tools that come with the account" is off for a bot (D-119): leaves out connectors such as Notion that the
 * Claude account has on claude.ai, and synced plugins. MCP servers configured on this machine are not affected.
 * https://code.claude.com/docs/en/mcp#disable-claude-ai-connectors
 */
export const accountToolsOf = ({ accountTools }: Own): Options['settings'] & object =>
  accountTools === false ? { disableClaudeAiConnectors: true, syncClaudeAiPlugins: false } : {};

/** Groups that can read sensitive resources cannot search the web (D-62). */
export const withoutSearch = ({ webSearch }: TurnJob['req']) => [...OFF, ...(webSearch ? [] : ['WebSearch'])];
