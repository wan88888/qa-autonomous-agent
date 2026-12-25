import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  Copy,
  Download,
  Globe2,
  Image,
  LoaderCircle,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Square,
  X,
} from 'lucide-react';
import type { RunRecord, TestCase } from './shared/types';
import {
  defectLabels,
  modeLabels,
  type Defect,
  type Catalog,
  type Project,
  type LibraryCase,
  type RegressionMode,
  type DefectStatus,
} from './shared/regression';
import { WebEditor } from './WebEditor';
import { webError, webLabel, webPath } from './shared/web-flow';
import AuthProfiles from './AuthProfiles';
import './regression.css';

export const deskTitles = {
  projects: '项目管理',
  library: '用例库',
  executions: '执行中心',
  defects: '缺陷管理',
};
export type DeskView = keyof typeof deskTitles;
type Props = {
  view: DeskView;
  go: (v: DeskView) => void;
  runs: RunRecord[];
  refresh: () => Promise<void>;
  notify: (msg: string, error?: boolean) => void;
};
const labels = {
  passed: '通过',
  failed: '失败',
  blocked: '阻塞',
  pending: '等待',
  queued: '排队中',
  running: '执行中',
  completed: '通过',
  cancelled: '已取消',
  ...defectLabels,
};
const time = (date: string) =>
  new Date(date).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
const active = (r: RunRecord) => r.status === 'running' || r.status === 'queued';
const count = (r: RunRecord, status: TestCase['status']) => r.cases.filter((c) => c.status === status).length;
function Badge({ status }: { status: keyof typeof labels }) {
  return (
    <span className={'rd-badge ' + status}>
      <i />
      {labels[status]}
    </span>
  );
}
async function request<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch('/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  if (response.status === 401) window.dispatchEvent(new Event('qa-session-expired'));
  const data = await response.json();
  if (!response.ok) throw Error(data.error || '操作失败');
  return data;
}
function Dialog({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog ref={ref} className="rd-dialog" onCancel={close} aria-label={title}>
      <header>
        <h2>{title}</h2>
        <button aria-label="关闭弹窗" onClick={close}>
          <X size={19} />
        </button>
      </header>
      {children}
    </dialog>
  );
}
function Assertions({ item }: { item: TestCase }) {
  return (
    <div className="rd-evidence">
      <div>
        {item.steps.length > 1 ? (
          <div className="flow-trace">
            {item.steps.map((s, i) => (
              <p key={i}>{s}</p>
            ))}
          </div>
        ) : (
          <p>{item.steps[0]}</p>
        )}
        <div className="rd-pair">
          <div>
            <small>预期结果</small>
            <pre>{item.expected}</pre>
          </div>
          <div>
            <small>实际结果</small>
            <pre>{item.actual}</pre>
          </div>
        </div>
      </div>
      {item.evidence[0] && (
        <a href={item.evidence[0]} target="_blank" rel="noreferrer">
          <img src={item.evidence[0]} alt={item.title + '截图'} loading="lazy" />
          <span>
            <Image size={13} /> 查看原图
          </span>
        </a>
      )}
    </div>
  );
}
function RunDetails({
  run,
  previous,
  stop,
  rerun,
  busy,
}: {
  run: RunRecord;
  previous?: RunRecord;
  stop: () => void;
  rerun: () => void;
  busy: boolean;
}) {
  const [filter, setFilter] = useState('all');
  const meta = run.regression!;
  const done = run.cases.length - count(run, 'pending');
  const passed = count(run, 'passed');
  const failed = count(run, 'failed');
  const blocked = count(run, 'blocked');
  const changes = previous
    ? run.cases.filter((c) => previous.cases.find((p) => p.id === c.id)?.status !== c.status)
    : [];
  return (
    <section className="rd-card rd-results">
      <div className="rd-line">
        <h2>{run.config.name}</h2>
        <Badge status={run.status} />
      </div>
      <div className="rd-meta">
        {time(run.createdAt)} · {meta.project.environment} · {run.id.slice(0, 8)}
      </div>
      <div className="rd-progress" aria-label={'已执行 ' + done + ' 条'}>
        {(['passed', 'failed', 'blocked'] as const).map((status) => (
          <i
            key={status}
            className={status}
            style={{ width: (count(run, status) / run.cases.length) * 100 + '%' }}
          />
        ))}
      </div>
      <div className="rd-counts">
        <strong>
          {done} / {run.cases.length} 已记录
        </strong>
        <span>通过 {passed}</span>
        <span>失败 {failed}</span>
        <span>阻塞 {blocked}</span>
        {active(run) && <LoaderCircle size={16} className="spin" />}
      </div>
      {run.error && <p className="rd-warning">{run.error}</p>}
      {previous && !active(run) && (
        <div className="rd-compare">
          与 {time(previous.createdAt)} {meta.mode === 'retest' ? '原始失败记录' : '上次同组执行'}比对 ·{' '}
          {changes.length
            ? changes
                .map(
                  (c) =>
                    c.title +
                    ' ' +
                    labels[previous.cases.find((p) => p.id === c.id)!.status] +
                    ' → ' +
                    labels[c.status],
                )
                .join('，')
            : '各项结果一致'}
        </div>
      )}
      <div className="rd-actions">
        {active(run) ? (
          <button className="button small" onClick={stop} disabled={busy}>
            <Square size={12} />
            停止执行
          </button>
        ) : (
          <>
            {meta.mode !== 'retest' && (
              <button className="button small" disabled={busy} onClick={rerun}>
                <RefreshCw size={14} />
                重新执行
              </button>
            )}
            <a className="button small" href={'/api/runs/' + run.id + '/report'} download>
              <Download size={14} />
              报告
            </a>
            <a className="button small" href={'/api/runs/' + run.id + '/report?format=json'} download>
              JSON
            </a>
          </>
        )}
        <select aria-label="按结果筛选" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="all">全部结果</option>
          {(['failed', 'blocked', 'passed', 'pending'] as const).map((s) => (
            <option key={s} value={s}>
              {labels[s]} ({count(run, s)})
            </option>
          ))}
        </select>
      </div>
      {run.cases
        .filter((c) => filter === 'all' || c.status === filter)
        .map((c) => (
          <details
            className="rd-result"
            key={c.id}
            open={c.status === 'failed' || c.status === 'blocked' || run.cases.length === 1}
          >
            <summary>
              <ChevronRight size={14} />
              <span>
                {c.title}{' '}
                {meta.definitions.find((d) => d.id === c.id)?.revision && (
                  <small> · 版本 {meta.definitions.find((d) => d.id === c.id)?.revision}</small>
                )}
              </span>
              <small>{c.durationMs ? (c.durationMs / 1000).toFixed(2) + ' s' : ''}</small>
              <Badge status={c.status} />
            </summary>
            <Assertions item={c} />
          </details>
        ))}
      <details className="rd-log">
        <summary>执行日志 · {run.logs.length}</summary>
        {run.logs.map((l, i) => (
          <p key={i}>
            {time(l.timestamp)}　{l.message}
          </p>
        ))}
      </details>
    </section>
  );
}
const transition: Partial<Record<DefectStatus, [DefectStatus, string]>> = {
  discovered: ['confirmed', '确认缺陷'],
  confirmed: ['fixing', '转为待修复'],
  fixing: ['ready', '标记已修复'],
  reopened: ['fixing', '转为待修复'],
  closed: ['reopened', '重新打开'],
};
function DefectPanel({
  defect,
  runs,
  busy,
  onChange,
  retest,
  openRun,
}: {
  defect: Defect;
  runs: RunRecord[];
  busy: boolean;
  onChange: (fields: Partial<Defect>) => void;
  retest: () => void;
  openRun: (id: string) => void;
}) {
  const [owner, setOwner] = useState(defect.owner);
  const next = transition[defect.status];
  const source = runs.find((r) => r.id === defect.sourceRunId);
  const original = source?.cases.find((c) => c.id === defect.caseId);
  const last = [...defect.events]
    .reverse()
    .find(
      (e) =>
        e.runId &&
        e.runId !== defect.sourceRunId &&
        runs.some(
          (r) => r.id === e.runId && r.parentRunId === defect.sourceRunId && r.regression?.mode === 'retest',
        ),
    );
  const verified = runs.find((r) => r.id === last?.runId)?.cases.find((c) => c.id === defect.caseId);
  const running = runs.some((r) => active(r) && r.regression?.defectId === defect.id);
  return (
    <section className="rd-card rd-results">
      <div className="rd-line">
        <h2>{defect.title}</h2>
        <Badge status={defect.status} />
      </div>
      <p className="rd-meta">
        日常回归 · {time(defect.occurredAt)} · {defect.id.slice(0, 8)}
      </p>
      <div className="rd-actions">
        <input
          placeholder="输入负责人"
          aria-label="缺陷负责人"
          value={owner}
          onChange={(e) => setOwner(e.target.value)}
        />
        <button
          className="button"
          disabled={busy || owner === defect.owner}
          onClick={() => onChange({ owner })}
        >
          指派
        </button>
        {next && (
          <button className="button primary" disabled={busy} onClick={() => onChange({ status: next[0] })}>
            {next[1]}
          </button>
        )}
        {defect.status === 'ready' && (
          <button className="button primary" disabled={busy || running} onClick={retest}>
            <Play size={14} />
            {running ? '复测中' : '执行修复复测'}
          </button>
        )}
      </div>
      <h3>失败证据</h3>
      {original ? (
        <Assertions item={original} />
      ) : (
        <a href={'/api/runs/' + defect.sourceRunId + '/report?format=json'}>下载原始报告</a>
      )}
      {verified && (
        <>
          <h3>
            最近复测　
            <Badge status={verified.status} />
          </h3>
          <Assertions item={verified} />
        </>
      )}
      <h3>处理记录</h3>
      <ol className="rd-events">
        {[...defect.events].reverse().map((e, i) => (
          <li key={i}>
            <time>{time(e.at)}</time>
            {e.message}{' '}
            {e.runId &&
              (runs.some((r) => r.id === e.runId) ? (
                <button onClick={() => openRun(e.runId!)}>
                  查看执行 <ArrowRight size={12} />
                </button>
              ) : (
                <a href={'/api/runs/' + e.runId + '/report?format=json'} download>
                  下载执行记录
                </a>
              ))}
          </li>
        ))}
      </ol>
    </section>
  );
}
export default function RegressionDesk({ view, go, runs, refresh, notify }: Props) {
  const [catalog, setCatalog] = useState<Catalog>();
  const [projectId, setProjectId] = useState(
    () => new URLSearchParams(location.search).get('project') || sessionStorage.getItem('qa.project') || '',
  );
  const [selected, setSelected] = useState<string[]>([]);
  const [runId, setRunId] = useState('');
  const [defectId, setDefectId] = useState('');
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [projectForm, setProjectForm] = useState<Partial<Project>>();
  const [recordProject, setRecordProject] = useState('');
  const [recording, setRecording] = useState(false);
  const [caseForm, setCaseForm] = useState<Partial<LibraryCase> & { copyFrom?: string }>();
  const [loadError, setLoadError] = useState('');
  const seq = useRef(0);
  async function load() {
    const version = ++seq.current;
    try {
      const result = await request<Catalog>('regression');
      if (version === seq.current) {
        setCatalog(result);
        setLoadError('');
      }
    } catch (e) {
      if (version === seq.current) setLoadError((e as Error).message);
    }
  }
  const latestState = runs
    .filter((r) => r.regression)
    .map((r) => r.id + r.status)
    .join();
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 7000);
    return () => {
      clearInterval(timer);
      seq.current++;
    };
  }, [latestState, view]);
  useEffect(() => {
    setQuery('');
    setGroup('');
    setStatus('');
    setSelected([]);
    setProjectForm(undefined);
    setCaseForm(undefined);
  }, [view, projectId]);
  useEffect(() => {
    if (!recordProject || projectId !== recordProject || view !== 'library') return;
    const p = catalog?.projects.find((p) => p.id === recordProject);
    if (!p) return;
    setRecordProject('');
    setCaseForm({
      title: '',
      group: '页面检查',
      enabled: true,
      webSteps: [{ op: 'goto', value: webPath(p.url) }],
    });
  }, [recordProject, projectId, view, catalog]);
  async function perform(task: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await task();
      await Promise.all([load(), refresh()]);
    } catch (e) {
      setError((e as Error).message);
      notify((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  }
  function selectProject(id: string) {
    const url = new URL(location.href);
    if (url.searchParams.has('project')) {
      url.searchParams.set('project', id);
      window.history.replaceState(null, '', url);
    }
    sessionStorage.setItem('qa.project', id);
    setProjectId(id);
    setRunId('');
    setDefectId('');
  }
  useEffect(() => {
    if (!catalog || busy) return;
    if (catalog.projects.some((p) => p.id === projectId)) {
      sessionStorage.setItem('qa.project', projectId);
    } else if (catalog.projects.length) {
      selectProject(catalog.projects[0].id);
    } else {
      sessionStorage.removeItem('qa.project');
    }
  }, [projectId, catalog, busy]);
  if (!catalog) return <div className="rd-card rd-empty">{loadError || '正在读取项目…'}</div>;
  const { projects, cases, defects } = catalog;
  const project = projects.find((p) => p.id === projectId) || projects[0];
  const addProject = () => setProjectForm({ name: '', environment: '测试环境', owner: '', url: '' });
  const close = () => {
    setProjectForm(undefined);
    setCaseForm(undefined);
    setError('');
  };
  const projectDialog = projectForm && (
    <Dialog title={projectForm.id ? '编辑项目' : '新建 Web 项目'} close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const recordAfter = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'record';
          void perform(async () => {
            const p = await request<Project>('regression/projects', projectForm);
            // Keep the new selection valid while changing views and reloading the catalog.
            ++seq.current;
            if (!projectForm.id) {
              setCatalog((current) =>
                current && !current.projects.some((item) => item.id === p.id)
                  ? { ...current, projects: [...current.projects, p] }
                  : current,
              );
            }
            selectProject(p.id);
            close();
            if (recordAfter) {
              setRecordProject(p.id);
              go('library');
            }
            notify('项目已保存');
          });
        }}
      >
        <div className="form-body">
          <label className="field">
            项目名称
            <input
              required
              maxLength={60}
              value={projectForm.name}
              onChange={(e) => setProjectForm({ ...projectForm, name: e.target.value })}
            />
          </label>
          {!projectForm.id && (
            <p className="rd-info">
              创建后可录制浏览器操作与断言。内网站点请先在「系统能力 → 本地网络目标」添加允许的地址。
            </p>
          )}
          <label className="field">
            测试环境
            <input
              required
              value={projectForm.environment}
              onChange={(e) => setProjectForm({ ...projectForm, environment: e.target.value })}
            />
          </label>
          <label className="field">
            网站地址
            <input
              required
              type="url"
              placeholder="https://example.com"
              value={projectForm.url}
              onChange={(e) => setProjectForm({ ...projectForm, url: e.target.value })}
            />
          </label>
          <AuthProfiles
            url={projectForm.url || ''}
            value={projectForm.authProfileId}
            onChange={(authProfileId) => setProjectForm((prev) => ({ ...prev, authProfileId }))}
          />
          <label className="field">
            项目负责人
            <input
              value={projectForm.owner}
              onChange={(e) => setProjectForm({ ...projectForm, owner: e.target.value })}
            />
          </label>
          {projectForm.id && (
            <label>
              <input
                type="checkbox"
                checked={projectForm.archived}
                onChange={(e) => setProjectForm({ ...projectForm, archived: e.target.checked })}
              />{' '}
              归档项目并暂停新任务
            </label>
          )}
        </div>
        {error && (
          <p role="alert" className="rd-warning">
            {error}
          </p>
        )}
        <footer className="modal-footer">
          <button type="button" className="button" onClick={close}>
            取消
          </button>
          <button disabled={busy} className={projectForm.id ? 'button primary' : 'button'}>
            保存项目
          </button>
          {!projectForm.id && (
            <button type="submit" value="record" disabled={busy} className="button primary">
              保存并进入录制
            </button>
          )}
        </footer>
      </form>
    </Dialog>
  );
  if (!project)
    return (
      <div className="rd">
        <header className="rd-header">
          <h1>{deskTitles[view]}</h1>
        </header>
        {loadError && (
          <p role="alert" className="rd-warning">
            {loadError}
          </p>
        )}
        <section className="rd-card rd-empty">
          <Globe2 size={30} />
          <h2>暂无 Web 项目</h2>
          <p>创建项目后即可录制浏览器操作、添加断言并执行回归。</p>
          <button className="button primary" onClick={addProject}>
            <Plus size={16} />
            新建项目
          </button>
        </section>
        {projectDialog}
      </div>
    );
  const projectCases = cases.filter((c) => c.projectId === project.id);
  const enabled = projectCases.filter((c) => c.enabled);
  const visible = projectCases.filter(
    (c) =>
      (!group || c.group === group) &&
      (!status || String(c.enabled) === status) &&
      [c.title, c.group, c.steps, c.expected].join(' ').toLowerCase().includes(query.toLowerCase()),
  );
  const history = runs.filter((r) => r.regression?.project.id === project.id);
  const run = history.find((r) => r.id === runId) || history[0];
  const previous =
    run &&
    (run.regression?.mode === 'retest'
      ? history.find((r) => r.id === run.parentRunId)
      : history.find(
          (r) =>
            r.regression?.mode === run.regression?.mode &&
            r.createdAt < run.createdAt &&
            !active(r) &&
            r.status !== 'cancelled' &&
            r.cases.length === run.cases.length &&
            r.cases.every((c) => run.cases.some((item) => item.id === c.id)),
        ));
  const tickets = defects.filter(
    (d) =>
      d.projectId === project.id &&
      (!status || d.status === status) &&
      [d.title, d.owner].join(' ').includes(query),
  );
  const defect = tickets.find((d) => d.id === defectId) || tickets[0];
  const disabled = busy || project.archived;
  const openRun = (id: string) => {
    setRunId(id);
    go('executions');
  };
  const execute = (id: string, mode: RegressionMode = 'current', caseIds?: string[], ticket?: string) =>
    perform(async () => {
      const result = await request<RunRecord>('regression/run', {
        projectId: id,
        mode,
        caseIds,
        defectId: ticket,
      });
      selectProject(id);
      openRun(result.id);
      notify(result.config.name + ' 已加入执行队列');
    });
  const newCase = () =>
    setCaseForm({
      title: '',
      group: group || '页面检查',
      enabled: true,
      webSteps: [{ op: 'goto', value: webPath(project.url) }],
      expected: '',
    });
  const runAll = (id: string) => execute(id);
  return (
    <div className="rd">
      {loadError && (
        <p role="alert" className="rd-warning">
          {loadError}
        </p>
      )}
      <header className="rd-header">
        <div>
          <h1>{deskTitles[view]}</h1>
          {view !== 'projects' && (
            <select value={project.id} aria-label="当前项目" onChange={(e) => selectProject(e.target.value)}>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.archived ? '（已归档）' : ''}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="rd-actions">
          {view === 'projects' && (
            <button className="button primary" onClick={addProject}>
              <Plus size={16} />
              新建项目
            </button>
          )}
          {view === 'library' && (
            <button className="button" disabled={disabled} onClick={newCase}>
              <Plus size={15} />
              新建用例
            </button>
          )}
          {view === 'library' && (
            <button
              className="button primary"
              disabled={disabled || !selected.length}
              onClick={() => execute(project.id, 'current', selected)}
            >
              <Play size={14} />
              执行所选 ({selected.length})
            </button>
          )}
          {view === 'executions' && (
            <>
              <button
                className="button primary"
                disabled={
                  disabled ||
                  !enabled.length ||
                  history.some(
                    (r) => active(r) && r.regression?.mode === 'current' && r.cases.length === enabled.length,
                  )
                }
                onClick={() => runAll(project.id)}
              >
                <Play size={15} />
                一键回归 ({enabled.length})
              </button>
            </>
          )}
          {view === 'defects' && (
            <button className="button" onClick={() => go('executions')}>
              执行中心 <ArrowRight size={15} />
            </button>
          )}
        </div>
      </header>
      {error && (
        <p role="alert" className="rd-warning">
          {error}
        </p>
      )}
      {view === 'projects' && (
        <div className="rd-projects">
          {projects.map((p) => {
            const assets = cases.filter((c) => c.projectId === p.id && c.enabled).length;
            const latest = runs.find(
              (r) => r.regression?.project.id === p.id && r.regression.mode === 'current',
            );
            return (
              <section className="rd-card rd-project" key={p.id}>
                <div className="rd-line">
                  <span className="rd-icon">
                    <Globe2 />
                  </span>
                  <div>
                    <h2>{p.name}</h2>
                    <p>
                      {p.archived ? '已归档' : p.environment}
                      {p.owner ? ' · ' + p.owner : ''}
                    </p>
                  </div>
                  <button className="button small" onClick={() => setProjectForm(p)}>
                    <Pencil size={13} />
                    编辑
                  </button>
                </div>
                <div className="rd-info">
                  {p.url}
                  {p.authProfileId ? ' · 已绑定登录态' : ''}
                </div>
                <div className="rd-stats">
                  <div>
                    <strong>{assets}</strong>启用用例
                  </div>
                  <div>
                    <strong>
                      {defects.filter((d) => d.projectId === p.id && d.status !== 'closed').length}
                    </strong>
                    未关闭缺陷
                  </div>
                  <div>
                    <strong>{latest ? count(latest, 'passed') + '/' + latest.cases.length : '—'}</strong>
                    最近回归通过
                  </div>
                </div>
                <div className="rd-actions">
                  <button
                    className="button primary"
                    disabled={busy || p.archived || !assets}
                    onClick={() => runAll(p.id)}
                  >
                    <Play size={14} />
                    一键回归
                  </button>
                  <button
                    className="button"
                    onClick={() => {
                      selectProject(p.id);
                      go('library');
                    }}
                  >
                    用例库 <ArrowRight size={14} />
                  </button>
                  <button
                    className="button"
                    onClick={() => {
                      selectProject(p.id);
                      go('executions');
                    }}
                  >
                    执行记录
                  </button>
                </div>
              </section>
            );
          })}
        </div>
      )}
      {view === 'library' && (
        <section className="rd-card">
          <div className="rd-toolbar">
            <label>
              <Search size={16} />
              <input
                aria-label="搜索用例"
                value={query}
                placeholder="搜索标题、步骤或预期"
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <select aria-label="用例分组" value={group} onChange={(e) => setGroup(e.target.value)}>
              <option value="">全部分组</option>
              {Array.from(new Set(projectCases.map((c) => c.group))).map((g) => (
                <option key={g}>{g}</option>
              ))}
            </select>
            <select value={status} aria-label="启用状态" onChange={(e) => setStatus(e.target.value)}>
              <option value="">全部状态</option>
              <option value="true">启用</option>
              <option value="false">停用</option>
            </select>
            <small>共 {visible.length} 条</small>
          </div>
          <div className="rd-scroll">
            <table>
              <thead>
                <tr>
                  <th>
                    <input
                      type="checkbox"
                      aria-label="选择当前筛选的全部可用用例"
                      checked={
                        visible.some((c) => c.enabled) &&
                        visible.every((c) => !c.enabled || selected.includes(c.id))
                      }
                      onChange={(e) =>
                        setSelected(e.target.checked ? visible.filter((c) => c.enabled).map((c) => c.id) : [])
                      }
                    />
                  </th>
                  <th>用例名称与步骤</th>
                  <th>分组</th>
                  <th>最近结果</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((c) => {
                  const result = history
                    .find(
                      (r) =>
                        !active(r) &&
                        r.status !== 'cancelled' &&
                        r.regression?.definitions.some(
                          (item) => item.id === c.id && item.revision === c.revision,
                        ),
                    )
                    ?.cases.find((item) => item.id === c.id);
                  return (
                    <tr key={c.id}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={'选择' + c.title}
                          disabled={!c.enabled}
                          checked={selected.includes(c.id)}
                          onChange={(e) =>
                            setSelected(
                              e.target.checked ? [...selected, c.id] : selected.filter((id) => id !== c.id),
                            )
                          }
                        />
                      </td>
                      <td>
                        <details>
                          <summary>{c.title}</summary>
                          {c.webSteps ? (
                            <ol className="flow-preview">
                              {c.webSteps.map((step, i) => (
                                <li key={i}>{webLabel(step)}</li>
                              ))}
                            </ol>
                          ) : (
                            <>
                              <p>{c.steps}</p>
                              <p>预期 · {c.expected}</p>
                            </>
                          )}
                          <small>
                            版本 {c.revision}
                            {c.sandbox && ' · 隔离身份 ' + c.sandbox}
                          </small>
                        </details>
                      </td>
                      <td>{c.group}</td>
                      <td>{result ? <Badge status={result.status} /> : <small>待执行</small>}</td>
                      <td>
                        <button
                          className={'rd-toggle ' + (c.enabled ? 'on' : '')}
                          disabled={disabled}
                          title={c.enabled ? '点击停用' : '点击启用'}
                          onClick={() =>
                            perform(async () => {
                              await request('regression/cases', { ...c, enabled: !c.enabled });
                              setSelected(selected.filter((id) => id !== c.id));
                            })
                          }
                        >
                          {c.enabled ? '已启用' : '已停用'}
                        </button>
                      </td>
                      <td>
                        <div className="rd-tools">
                          <button
                            disabled={disabled || !c.enabled}
                            aria-label={'执行' + c.title}
                            title="执行"
                            onClick={() => execute(project.id, 'current', [c.id])}
                          >
                            <Play size={15} />
                          </button>
                          <button
                            disabled={disabled}
                            title="编辑"
                            aria-label={'编辑' + c.title}
                            onClick={() => setCaseForm(c)}
                          >
                            <Pencil size={15} />
                          </button>
                          <button
                            disabled={disabled}
                            title="复制"
                            aria-label={'复制' + c.title}
                            onClick={() =>
                              setCaseForm({ ...c, id: undefined, copyFrom: c.id, title: c.title + ' · 副本' })
                            }
                          >
                            <Copy size={15} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {!visible.length && (
            <div className="rd-empty">
              {projectCases.length ? '没有匹配的用例' : '为此项目添加第一条页面检查'}
            </div>
          )}
        </section>
      )}
      {view === 'executions' && (
        <>
          <p className="rd-caption">
            {project.environment} · {enabled.length} 条启用用例
          </p>
          <div className="rd-layout">
            <section className="rd-card rd-list">
              <h2>
                执行历史 <small>{history.length}</small>
              </h2>
              {history.map((r) => (
                <button
                  key={r.id}
                  className={run?.id === r.id ? 'chosen' : ''}
                  onClick={() => setRunId(r.id)}
                >
                  <div className="rd-line">
                    <strong>{modeLabels[r.regression!.mode]}</strong>
                    <Badge status={r.status} />
                  </div>
                  <div className="rd-line">
                    <small>{time(r.createdAt)}</small>
                    <span>
                      {count(r, 'passed')}/{r.cases.length} 通过
                    </span>
                  </div>
                </button>
              ))}
              {!history.length && <p className="rd-empty">暂无执行记录</p>}
            </section>
            {run ? (
              <RunDetails
                key={run.id}
                run={run}
                previous={previous}
                busy={busy}
                stop={() =>
                  perform(async () => {
                    await request('runs/' + run.id + '/cancel', {});
                  })
                }
                rerun={() =>
                  perform(async () => {
                    const result = await request<RunRecord>('runs/' + run.id + '/replay', {});
                    openRun(result.id);
                  })
                }
              />
            ) : (
              <section className="rd-card rd-empty">
                <ClipboardList size={30} />
                <h2>{enabled.length ? '可以开始回归测试' : '请先添加或启用用例'}</h2>
                <button className="button" onClick={() => go('library')}>
                  打开用例库
                </button>
              </section>
            )}
          </div>
        </>
      )}
      {view === 'defects' && (
        <>
          <div className="rd-toolbar">
            <label>
              <Search size={15} />
              <input
                placeholder="搜索缺陷或负责人"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <select aria-label="缺陷状态" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">全部状态</option>
              {Object.entries(defectLabels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <small>{tickets.length} 条缺陷</small>
          </div>
          <div className="rd-layout">
            <section className="rd-card rd-list">
              <h2>缺陷记录</h2>
              {tickets.map((d) => (
                <button
                  className={d.id === defect?.id ? 'chosen' : ''}
                  key={d.id}
                  onClick={() => setDefectId(d.id)}
                >
                  <strong>{d.title}</strong>
                  <div className="rd-line">
                    <span>{d.owner || '未指派'}</span>
                    <Badge status={d.status} />
                  </div>
                </button>
              ))}
              {!tickets.length && <p className="rd-empty">暂无匹配缺陷</p>}
            </section>
            {defect ? (
              <DefectPanel
                key={defect.id + defect.revision}
                defect={defect}
                busy={disabled}
                runs={runs}
                onChange={(fields) =>
                  perform(async () => {
                    await request('regression/defects/' + defect.id, {
                      ...fields,
                      revision: defect.revision,
                    });
                  })
                }
                retest={() => execute(project.id, 'retest', undefined, defect.id)}
                openRun={openRun}
              />
            ) : (
              <div className="rd-card rd-empty">
                <CheckCircle2 size={30} />
                没有匹配的缺陷
              </div>
            )}
          </div>
        </>
      )}
      {projectDialog}
      {caseForm && (
        <Dialog
          title={caseForm.id ? '编辑用例' : caseForm.copyFrom ? '复制用例' : '新建 Web 用例'}
          close={close}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const runAfter = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'run';
              void perform(async () => {
                if (recording) throw Error('请先结束录制并确认草稿');
                if (caseForm.webSteps) {
                  const message = webError(caseForm.webSteps);
                  if (message) throw Error(message);
                }
                const saved = await request<LibraryCase>('regression/cases', {
                  ...caseForm,
                  projectId: project.id,
                });
                setSelected((ids) => ids.filter((id) => id !== saved.id));
                setQuery('');
                setGroup('');
                setStatus('');
                close();
                if (runAfter) {
                  try {
                    const run = await request<RunRecord>('regression/run', {
                      projectId: project.id,
                      caseIds: [saved.id],
                      caseRevision: saved.revision,
                    });
                    openRun(run.id);
                    notify('用例已保存，已加入执行队列');
                  } catch (e) {
                    await load();
                    throw Error('用例已保存，执行未启动。' + (e as Error).message);
                  }
                } else notify('用例已保存');
              });
            }}
          >
            <div className={caseForm.webSteps ? 'form-body flow-form' : 'form-body'}>
              <div className={caseForm.webSteps ? 'flow-names' : undefined}>
                <label className="field">
                  用例名称
                  <input
                    required
                    value={caseForm.title}
                    onChange={(e) => setCaseForm({ ...caseForm, title: e.target.value })}
                  />
                </label>
                <label className="field">
                  用例分组
                  <input
                    required
                    value={caseForm.group}
                    onChange={(e) => setCaseForm({ ...caseForm, group: e.target.value })}
                  />
                </label>
              </div>
              {caseForm.webSteps ? (
                <WebEditor
                  project={project}
                  sandbox={caseForm.sandbox}
                  onSandbox={(sandbox) => setCaseForm({ ...caseForm, sandbox })}
                  steps={caseForm.webSteps}
                  change={(webSteps) => {
                    setError('');
                    setCaseForm({ ...caseForm, webSteps });
                  }}
                  lock={setRecording}
                />
              ) : (
                <>
                  <label className="field">
                    站内路径
                    <input
                      required
                      value={caseForm.path}
                      onChange={(e) => setCaseForm({ ...caseForm, path: e.target.value })}
                    />
                  </label>
                  <label className="field">
                    页面应显示的文字
                    <input
                      required
                      value={caseForm.expected}
                      onChange={(e) => setCaseForm({ ...caseForm, expected: e.target.value })}
                    />
                  </label>
                  <button
                    type="button"
                    className="button"
                    onClick={() =>
                      setCaseForm({
                        ...caseForm,
                        webSteps: [
                          { op: 'goto', value: caseForm.path },
                          { op: 'pageText', value: caseForm.expected },
                        ],
                      })
                    }
                  >
                    转为可录制步骤
                  </button>
                </>
              )}
              <label>
                <input
                  type="checkbox"
                  checked={caseForm.enabled}
                  onChange={(e) => setCaseForm({ ...caseForm, enabled: e.target.checked })}
                />{' '}
                启用此用例
              </label>
            </div>
            {error && (
              <p className="rd-warning" role="alert">
                {error}
              </p>
            )}
            <footer className="modal-footer">
              <button type="button" className="button" onClick={close}>
                取消
              </button>
              <button
                disabled={disabled || recording}
                className={caseForm.webSteps ? 'button' : 'button primary'}
              >
                保存用例
              </button>
              {caseForm.webSteps && (
                <button
                  type="submit"
                  value="run"
                  disabled={disabled || recording || !caseForm.enabled}
                  className="button primary"
                >
                  <Play size={14} />
                  保存并执行
                </button>
              )}
            </footer>
          </form>
        </Dialog>
      )}
    </div>
  );
}
