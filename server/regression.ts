import { sandboxFor, sandboxNames } from './web-sandbox.js';
import { webDefinition, webSchema, caseUrl } from './web-flow.js';
import { startRecording, stopRecording, getRecording } from './recorder.js';
export { caseUrl } from './web-flow.js';
import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { RunConfig, RunRecord } from '../src/shared/types.js';
import {
  defectLabels,
  modeLabels,
  type Project,
  type Defect,
  type DefectStatus,
  type LibraryCase,
  type Regression,
} from '../src/shared/regression.js';
import { db, getRun, saveRun } from './store.js';
import { validateTargetUrl } from './policy.js';
import { loadAuthState } from './auth.js';

type Tables = { projects: Project; library: LibraryCase; defects: Defect };
type Table = keyof Tables;
function list<T extends Table>(table: T): Tables[T][] {
  return db
    .prepare('SELECT data FROM ' + table + ' ORDER BY rowid')
    .all()
    .map((row) => JSON.parse(String(row.data)));
}
function get<T extends Table>(table: T, id: string): Tables[T] {
  const row = db.prepare('SELECT data FROM ' + table + ' WHERE id=?').get(id);
  if (!row) throw Object.assign(Error('记录不存在'), { status: 404 });
  return JSON.parse(String(row.data));
}
function save<T extends Table>(table: T, item: Tables[T]) {
  db.prepare(
    'INSERT INTO ' + table + ' (id,data) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data',
  ).run(item.id, JSON.stringify(item));
  return item;
}
function transaction(action: () => void) {
  db.exec('BEGIN IMMEDIATE');
  try {
    action();
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
function conflict(message: string): never {
  throw Object.assign(Error(message), { status: 409 });
}
function checkRevision(item: { revision: number }, revision?: number) {
  if (item.revision !== revision) conflict('记录已更新，请刷新后重试');
}
function initCatalog() {
  transaction(() => {
    for (const table of ['projects', 'library', 'defects'])
      db.exec('CREATE TABLE IF NOT EXISTS ' + table + ' (id TEXT PRIMARY KEY,data TEXT NOT NULL)');
  });
}
const now = () => new Date().toISOString();
const projectInput = z.object({
  name: z.string().trim().min(1).max(60),
  environment: z.string().trim().min(1).max(60),
  owner: z.string().trim().max(60).default(''),
  url: z.string().trim().max(2048),
  authProfileId: z.uuid().optional(),
  archived: z.boolean().default(false),
  revision: z.number().int().optional(),
});
const caseInput = z.object({
  title: z.string().trim().min(1).max(120),
  group: z.string().trim().min(1).max(60),
  enabled: z.boolean(),
  path: z.string().trim().max(1024).optional(),
  expected: z.string().optional(),
  webSteps: webSchema.optional(),
  sandbox: z.string().trim().min(1).max(80).optional(),
  revision: z.number().int().optional(),
});
export function activeProject(id: string) {
  const p = get('projects', id);
  if (p.archived) conflict('请先恢复已归档的项目');
  return p;
}
type Enqueue = (config: RunConfig, parent?: RunRecord, regression?: Regression) => RunRecord;
export function regressionApi(enqueue: Enqueue) {
  initCatalog();
  const api = Router();
  api.get('/', (_req, res) =>
    res.json({
      projects: list('projects').map((p) => ({ ...p, sandboxNames: sandboxNames(p) })),
      cases: list('library'),
      defects: list('defects').reverse(),
    }),
  );
  api.post('/recordings', async (req, res) => {
    const { projectId, path, revision, sandbox } = z
      .object({
        projectId: z.string(),
        sandbox: caseInput.shape.sandbox,
        path: z.string().max(1024),
        revision: z.number().int(),
      })
      .parse(req.body);
    const project = activeProject(projectId);
    checkRevision(project, revision);
    const state = await startRecording(project, path, sandbox);
    res.setHeader('Cache-Control', 'no-store');
    res.json(state);
  });
  api.get('/recordings/:id', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(getRecording(req.params.id));
  });
  api.post('/recordings/:id/stop', async (req, res) => {
    const state = await stopRecording(req.params.id, true);
    res.json(state || { done: true });
  });
  api.post('/projects', async (req, res) => {
    const input = projectInput.extend({ id: z.string().optional() }).parse(req.body);
    const id = input.id || randomUUID();
    input.url = (await validateTargetUrl(input.url)).href;
    if (input.authProfileId) loadAuthState(input.authProfileId, input.url);
    const prev = input.id ? get('projects', id) : undefined;
    if (prev) checkRevision(prev, input.revision);
    if (list('projects').some((p) => p.name === input.name && p.id !== id)) conflict('项目名称已存在');
    res.json(save('projects', { ...input, id, revision: (prev?.revision || 0) + 1 }));
  });
  api.post('/cases', (req, res) => {
    const { projectId, id, copyFrom, ...input } = caseInput
      .extend({ id: z.string().optional(), copyFrom: z.string().optional(), projectId: z.string() })
      .parse(req.body);
    const project = activeProject(projectId);
    if (id && copyFrom) throw Error('不能同时编辑和复制');
    const prev = id || copyFrom ? get('library', id || copyFrom!) : undefined;
    if (prev) {
      if (prev.projectId !== projectId) throw Error('用例归属不一致');
      checkRevision(prev, input.revision);
    }
    if (input.sandbox) {
      if (!input.webSteps) throw Error('隔离身份仅用于 Web 步骤');
      const identity = sandboxFor(project, input.sandbox);
      if (input.webSteps.some((s) => s.op === 'credential') && !identity?.login)
        throw Error('此身份未配置隔离登录凭据');
    } else if (input.webSteps?.some((s) => s.op === 'credential')) {
      throw Error('请先选择已配置的本机隔离身份');
    }
    if (prev?.webSteps && !input.webSteps) throw Error('缺少用例操作，请刷新后重试');
    if (!input.webSteps) caseUrl(project, input.path || '');
    const definition = input.webSteps
      ? webDefinition(project, input.webSteps)
      : {
          path: input.path,
          steps: '访问 ' + input.path + ' 并核对页面正文',
          expected: z.string().trim().min(1).max(500).parse(input.expected),
        };
    const title = input.title;
    if (list('library').some((c) => c.projectId === projectId && c.id !== id && c.title === title))
      conflict('本项目已存在同名用例');
    const result: LibraryCase = {
      ...input,
      projectId,
      id: id || randomUUID(),
      revision: id ? prev!.revision + 1 : 1,
      ...definition,
    };
    res.json(save('library', result));
  });
  api.post('/defects/:id', (req, res) => {
    const input = z
      .object({
        owner: z.string().trim().max(60).optional(),
        status: z.enum(['confirmed', 'fixing', 'ready', 'reopened']).optional(),
        revision: z.number().int(),
      })
      .parse(req.body);
    const defect = get('defects', req.params.id);
    checkRevision(defect, input.revision);
    const actions: Record<DefectStatus, DefectStatus[]> = {
      discovered: ['confirmed'],
      confirmed: ['fixing'],
      fixing: ['ready'],
      ready: ['fixing'],
      closed: ['reopened'],
      reopened: ['fixing'],
    };
    if (input.status) {
      if (!actions[defect.status].includes(input.status)) conflict('当前状态无法执行此操作');
      defect.status = input.status;
      defect.events.push({ at: now(), message: defectLabels[input.status] });
    }
    if (input.owner !== undefined && input.owner !== defect.owner) {
      defect.owner = input.owner;
      defect.events.push({ at: now(), message: input.owner ? '指派给 ' + input.owner : '取消指派' });
    }
    defect.revision++;
    res.json(save('defects', defect));
  });
  api.post('/run', async (req, res) => {
    const input = z
      .object({
        projectId: z.string(),
        mode: z.enum(['current', 'retest']).default('current'),
        caseIds: z.array(z.string()).min(1).max(100).optional(),
        caseRevision: z.number().int().optional(),
        defectId: z.string().optional(),
      })
      .parse(req.body);
    const project = activeProject(input.projectId);
    await validateTargetUrl(project.url);
    if (project.authProfileId) loadAuthState(project.authProfileId, project.url);
    checkRevision(activeProject(project.id), project.revision);
    let cases = list('library').filter((c) => c.projectId === project.id && c.enabled);
    let parent: RunRecord | undefined;
    if (input.mode === 'retest') {
      const defect = get('defects', input.defectId || '');
      if (defect.status !== 'ready' || defect.projectId !== project.id) conflict('请确认修复后再发起复测');
      parent = getRun(defect.sourceRunId);
      const original = parent?.regression?.definitions.find((c) => c.id === defect.caseId);
      if (!original) throw Error('缺少原始失败断言');
      if (parent?.config.url !== project.url || parent?.config.authProfileId !== project.authProfileId)
        conflict('项目地址或登录态已变更，请恢复原环境后复测');
      cases = [original];
    } else if (input.caseIds) {
      cases = cases.filter((c) => input.caseIds!.includes(c.id));
      if (cases.length !== input.caseIds.length) conflict('选择包含重复、停用或跨项目的用例');
    }
    if (input.caseRevision !== undefined) {
      if (cases.length !== 1) throw Error('只能指定单条用例的版本');
      checkRevision(cases[0], input.caseRevision);
    }
    if (!cases.length) throw Error('没有可执行的用例，请在用例库中启用');
    if (cases.length > 100) throw Error('单次最多执行 100 条用例，请分批运行');
    const regression: Regression = {
      project,
      mode: input.mode,
      definitions: cases,
      defectId: input.mode === 'retest' ? input.defectId : undefined,
    };
    const config: RunConfig = {
      target: 'web',
      name: project.name + ' · ' + modeLabels[input.mode],
      url: project.url || undefined,
      authProfileId: project.authProfileId,
      requirements: project.environment,
      maxDurationSeconds: 900,
      maxSteps: cases.length,
    };
    res.status(201).json(enqueue(config, parent, regression));
  });
  return api;
}

// Commit the result and its defect transition together. Only an explicit, verified retest closes a defect.
export function finishRegression(run: RunRecord) {
  const meta = run.regression!;
  transaction(() => {
    if (run.status !== 'cancelled') {
      const defects = list('defects');
      for (const c of run.cases) {
        const existing = meta.defectId
          ? defects.find((d) => d.id === meta.defectId)
          : defects.find((d) => d.projectId === meta.project.id && d.caseId === c.id);
        if (meta.mode === 'retest' && existing) {
          const valid = existing.status === 'ready' && existing.sourceRunId === run.parentRunId;
          const success =
            valid && run.status === 'completed' && c.status === 'passed' && c.evidence.length > 0;
          if (success) existing.status = 'closed';
          if (valid && c.status === 'failed') existing.status = 'reopened';
          existing.events.push({
            at: now(),
            runId: run.id,
            message: !valid
              ? '状态已变更，复测仅留档'
              : success
                ? '复测通过，已关闭'
                : c.status === 'failed'
                  ? '复测失败，已重开'
                  : '复测受阻，待重试',
          });
          existing.revision++;
          save('defects', existing);
        } else if (
          c.status === 'failed' &&
          c.evidence.length &&
          run.steps.some((step) => step.id === c.id && step.status === 'failed')
        ) {
          const defect: Defect = existing || {
            id: randomUUID(),
            caseId: c.id,
            projectId: meta.project.id,
            title: c.title,
            status: 'discovered',
            owner: '',
            revision: 0,
            sourceRunId: run.id,
            occurredAt: now(),
            events: [],
          };
          if (defect.status === 'closed' || defect.status === 'ready') defect.status = 'reopened';
          defect.sourceRunId = run.id;
          defect.events.push({
            at: now(),
            runId: run.id,
            message: '业务断言失败',
          });
          defect.revision++;
          save('defects', defect);
        }
      }
    }
    saveRun(run);
  });
}
