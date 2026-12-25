export type RunStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'blocked';
export type IssueStatus = 'confirmed' | 'suspected' | 'blocked';
export interface RunConfig {
  name: string;
  target: 'web' | 'android' | 'ios';
  url?: string;
  authProfileId?: string;
  appId?: string;
  deviceId?: string;
  requirements: string;
  maxSteps: number;
  maxDurationSeconds: number;
  mobileFlow?: string;
  mobilePlan?: MobilePlan;
}
export interface Step {
  id: string;
  action: 'navigate' | 'click' | 'assert' | 'mobile';
  description: string;
  url?: string;
  selector?: string;
  status: 'passed' | 'failed' | 'blocked';
  durationMs: number;
  screenshot?: string;
  timestamp: string;
}
export interface TestCase {
  durationMs?:number;
  id: string;
  title: string;
  precondition: string;
  steps: string[];
  expected: string;
  actual: string;
  status: 'passed' | 'failed' | 'blocked' | 'pending';
  replayPath?: Array<{ action: 'navigate' | 'click'; url?: string; selector?: string }>;
  evidence: string[];
}
export interface Issue {
  id: string;
  title: string;
  type: 'javascript' | 'network' | 'http' | 'blank-page' | 'interaction' | 'environment' | 'assertion';
  severity: 'high' | 'medium' | 'low';
  status: IssueStatus;
  expected: string;
  actual: string;
  url: string;
  steps: string[];
  evidence: string[];
  occurrences: number;
  verification: string;
}
export interface PageState {
  id: string;
  url: string;
  title: string;
  elementCount: number;
  screenshot?: string;
}
export interface RunLog { timestamp: string; level: 'info' | 'warn' | 'error'; message: string }
export interface RunRecord {
  regression?: import("./regression").Regression;
  id: string;
  config: RunConfig;
  status: RunStatus;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  planner: 'rules' | 'llm';
  steps: Step[];
  cases: TestCase[];
  issues: Issue[];
  states: PageState[];
  logs: RunLog[];
  artifacts: string[];
  error?: string;
  reportUrl?: string;
  casesUrl?: string;
  parentRunId?: string;
}
export interface SystemCapabilities {
  browser: boolean;
  android: boolean;
  ios: boolean;
  diagnostics?: CapabilityDiagnostic[];
  devices?: DeviceInfo[];
  llm: boolean;
  feishu: boolean;
  demoUrl: string;
  model?: string;
}
export interface RunnerContext {
  run: RunRecord;
  artifactsDir: string;
  signal: AbortSignal;
  update: (patch: Partial<RunRecord>) => void;
  log: (message: string, level?: RunLog['level']) => void;
}
export interface MobilePlan { title: string; cases: TestCase[]; flow: string; source: 'rules' | 'llm'; notes: string[] }

export interface CapabilityDiagnostic { id: string; label: string; status: 'ready' | 'configured' | 'blocked' | 'missing'; message: string }
export interface DeviceInfo { id: string; name: string; platform: 'android' | 'ios'; state: string }
export interface AuthProfile { id: string; name: string; origin: string; createdAt: string }
