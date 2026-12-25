import type { WebStep } from './web-flow.js';
export interface Project {
  id: string;
  name: string;
  environment: string;
  owner: string;
  url: string;
  authProfileId?: string;
  sandboxNames?: string[];
  archived: boolean;
  revision: number;
}
export interface LibraryCase {
  id: string;
  projectId: string;
  title: string;
  group: string;
  enabled: boolean;
  steps: string;
  expected: string;
  webSteps?: WebStep[];
  sandbox?: string;
  path?: string;
  revision: number;
}
export type RegressionMode = 'current' | 'retest';
export interface Regression {
  project: Project;
  mode: RegressionMode;
  definitions: LibraryCase[];
  defectId?: string;
}
export type DefectStatus = 'discovered' | 'confirmed' | 'fixing' | 'ready' | 'closed' | 'reopened';
export interface Defect {
  id: string;
  projectId: string;
  caseId: string;
  title: string;
  status: DefectStatus;
  owner: string;
  revision: number;
  sourceRunId: string;
  occurredAt: string;
  events: Array<{ at: string; message: string; runId?: string }>;
}
export interface Catalog {
  projects: Project[];
  cases: LibraryCase[];
  defects: Defect[];
}
export const defectLabels: Record<DefectStatus, string> = {
  discovered: '待确认',
  confirmed: '已确认',
  fixing: '待修复',
  ready: '待复测',
  closed: '已关闭',
  reopened: '已重开',
};
export const modeLabels: Record<RegressionMode, string> = {
  current: '日常回归',
  retest: '修复复测',
};
