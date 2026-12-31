// How much of the subscription plan is used on the agent's account (D-104). To support another agent, add a line here;
// leave out agents without a plan or that cannot be asked.
import type { PlanWindow } from '../contracts/index.ts';
import type { AgentName } from './agent.ts';
import type { Asking } from './agent-models.ts';
import { antigravityPlan } from './antigravity-plan.ts';
import { claudePlan } from './claude-plan.ts';

const PLANS: Partial<Record<AgentName, (o: Asking) => Promise<PlanWindow[]>>> = {
  'claude-code': claudePlan,
  antigravity: antigravityPlan,
};
export const hasPlan = (name: AgentName): boolean => PLANS[name] !== undefined;
/** Asks the agent itself, without a model request. Empty if there is no answer. */
export const agentPlan = async (name: AgentName, o: Asking): Promise<PlanWindow[]> => (await PLANS[name]?.(o)) ?? [];
