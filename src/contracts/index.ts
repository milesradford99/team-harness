// Contracts between modules: modules only deal with each other through the types here (checked by
// scripts/governance/modules.ts).
// Changing any type here is up to the maintainer (see the section on who decides what in AGENTS.md).

export type {
  AccessDesk,
  JobDesk,
  JobRef,
  PressResult,
  Ticket,
  TicketNotice,
  TicketStatus,
  TurnStart,
} from './access.ts';
export type { BackgroundJob, BackgroundJobs, BackgroundState } from './background.ts';
export type {
  Attachment,
  Card,
  CardBox,
  CardButton,
  CardClick,
  CardFeedback,
  CardField,
  CardForm,
  CardPanel,
  CardTarget,
  CardTone,
  ChannelAdapter,
  ChannelHandlers,
  EarlierPage,
  HistoryMessage,
  HistoryPage,
  Identity,
  InboundMessage,
  Posted,
  SpaceInfo,
  ThreadRef,
} from './channel.ts';
export type {
  ComputerDesk,
  ComputerInfo,
  ComputerJob,
  ComputerPlace,
  ComputerPort,
  ComputerProcess,
  ComputerUseFrom,
  ModelAsk,
  ModelReply,
} from './computers.ts';
export type { Category, Connector, ConnectorField } from './connector.ts';
export type { EgressDecider, EgressRequest, EgressVerdict } from './egress.ts';
export type {
  Addition,
  Executor,
  LastContext,
  OutFile,
  PastEntry,
  PlanLimit,
  PlanWindow,
  Question,
  Step,
  Told,
  ToolField,
  TurnEvent,
  TurnModel,
  TurnRequest,
  TurnTool,
} from './executor.ts';
export type { HarnessRepo, HarnessRules, TextFile, Workspace } from './harness.ts';
export type { Inbox, InboxDetail, InboxItem, InboxKind, InboxOp, InboxRoom, InboxRun, TaskPageDesk } from './inbox.ts';
export type { Comparison, ComparisonSide, Harvest, Harvested, NoteBook, OpenedSession, SessionNote } from './notes.ts';
export type {
  Access,
  AccessRequest,
  AccessVerdict,
  ActionCall,
  Authorizer,
  Grounds,
  GroupKey,
  IdentityKey,
  Need,
  ResourceRef,
} from './policy.ts';
export type { LocalProjects, RepoShelf, SessionRepo } from './repos.ts';
export type { AttachedFile, Program, ToolIndex, ToolLogin, ToolOutcome, ToolProcess, ToolRunner } from './tools.ts';
export type { ChangeHead, ChangeRef, ChangeState, ChangeWatcher, Feedback } from './watch.ts';
