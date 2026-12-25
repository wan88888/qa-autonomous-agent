import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  FolderKanban, Activity, ArrowDownToLine, ArrowRight, ArrowUpRight, BookOpen,
  Box, Check, CheckCheck, CheckCircle2, ChevronDown, ChevronRight, Circle,
  Clock3, Code2, Command, Copy, ExternalLink, FileCode2, FileText, Flag,
  FlaskConical, Globe2, Layers3, LayoutDashboard, ListChecks, LoaderCircle,
  Maximize2, Monitor, MoreHorizontal, Play, Plus, RefreshCw, Search, Send,
  Settings2, ShieldCheck, Smartphone, Sparkles, Square, Terminal, TriangleAlert,
  Workflow, X, XCircle,
} from 'lucide-react';
import type { MobilePlan, RunConfig, RunRecord, RunStatus, SystemCapabilities } from './shared/types';

import SystemSettings from './SystemSettings';
import AuthProfiles from './AuthProfiles';
import RegressionDesk, { type DeskView, deskTitles } from './RegressionDesk';

type DetailTab = 'overview' | 'steps' | 'issues' | 'cases' | 'states' | 'logs';
type View = 'workspace' | DeskView;
const viewFromPath = (): View => {
  const path = location.pathname.replace(/\/$/, '');
  const desk=Object.keys(deskTitles).find(key=>path==='/'+key) as DeskView|undefined;
  return desk ?? 'workspace';
};
const statusText: Record<RunStatus, string> = { queued: '排队中', running: '执行中', completed: '已完成', failed: '运行失败', cancelled: '已取消', blocked: '环境阻塞' };
const issueStatusText = { confirmed: '已确认', suspected: '待确认', blocked: '阻塞' };
const caseStatusText = { passed: '通过', failed: '失败', blocked: '阻塞', pending: '待执行' };
const isActive = (run: RunRecord) => run.status === 'running' || run.status === 'queued';
const dateTime = (date: string) => new Date(date).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
const duration = (run: RunRecord) => {
  if (!run.startedAt) return '尚未开始';
  const secs = Math.max(0, Math.round((new Date(run.finishedAt ?? Date.now()).getTime() - new Date(run.startedAt).getTime()) / 1000));
  return secs < 60 ? `${secs} 秒` : `${Math.floor(secs / 60)} 分 ${secs % 60} 秒`;
};
const errorMessage = (err: unknown) => err instanceof Error ? err.message : '请求失败，请稍后重试';
async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...init, headers: { 'Content-Type': 'application/json', ...init?.headers } });
  if(response.status===401)window.dispatchEvent(new Event('qa-session-expired'));
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `请求失败 (${response.status})`);
  return data as T;
}
const post = <T,>(path: string, body?: unknown) => api<T>(path, { method: 'POST', body: body ? JSON.stringify(body) : undefined });

function StatusBadge({ status }: { status: RunStatus }) {
  return <span className={`status-badge status-${status}`}><span className="status-dot" />{statusText[status]}</span>;
}
function Empty({ icon, title, text, children }: { icon: ReactNode; title: string; text: string; children?: ReactNode }) {
  return <div className="empty"><div className="empty-icon">{icon}</div><h3>{title}</h3><p>{text}</p>{children}</div>;
}
function Evidence({ paths }: { paths: string[] }) {
  if (!paths.length) return null;
  return <div className="evidence-grid">{paths.map((path, index) => {
    const filename = decodeURIComponent(path.split('/').pop()?.split('?')[0] || `证据 ${index + 1}`);
    const isImage = /\.(png|jpe?g|gif|webp|avif)(?:[?#]|$)/i.test(path);
    return <a key={`${path}-${index}`} className={`evidence ${isImage ? '' : 'file-evidence'}`} href={path} target="_blank" rel="noreferrer" download={isImage ? undefined : filename}>
      {isImage ? <><img src={path} alt={`测试截图证据 ${index + 1}`} loading="lazy" /><span><Maximize2 size={12} />查看截图 {index + 1}</span></> : <><div className="file-evidence-icon"><FileText size={24} /><small>{filename.split('.').pop()?.toUpperCase() || 'FILE'}</small></div><span title={filename}><ArrowDownToLine size={12} /><strong>{filename}</strong></span></>}
    </a>;
  })}</div>;
}

export default function App({account,busyAccount,login,logout,refreshAccount}:{account:import('./WorkbenchLogin').WorkbenchAccount;busyAccount:boolean;login:()=>void;logout:()=>void;refreshAccount:()=>void}) {
  const [runs, setRuns] = useState<RunRecord[]>([]);
  const [capabilities, setCapabilities] = useState<SystemCapabilities | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedRef = useRef<string | null>(null);
  const fetchingRef = useRef(false);
  const [tab, setTab] = useState<DetailTab>('overview');
  const [view, setView] = useState<View>(viewFromPath);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [toast, setToast] = useState<{ message: string; error: boolean } | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(new URLSearchParams(location.search).get('setup')==='feishu');
  const [focusFeishu,setFocusFeishu]=useState(new URLSearchParams(location.search).get('setup')==='feishu');
  const [pending, setPending] = useState('');
  const selected = runs.find(run => run.id === selectedId) ?? null;
  const activeCount = runs.filter(isActive).length;
  const confirmedCount = runs.reduce((sum, run) => sum + run.issues.filter(issue => issue.status === 'confirmed').length, 0);
  const casesCount = runs.reduce((sum, run) => sum + run.cases.length, 0);
  const completedCount = runs.filter(run => run.status === 'completed').length;
  const notify = (message: string, error = false) => setToast({ message, error });

  useEffect(() => { selectedRef.current = selectedId; }, [selectedId]);
  useEffect(() => { if (!toast) return; const timeout = setTimeout(() => setToast(null), 6500); return () => clearTimeout(timeout); }, [toast]);
  const refresh = useCallback(async () => {
    if (fetchingRef.current) return;
    fetchingRef.current = true;
    try {
      const data = await api<RunRecord[]>('/api/runs');
      setRuns(data.sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
      if (!selectedRef.current && data.length) { selectedRef.current = data[0].id; setSelectedId(data[0].id); }
      setLoadError('');
    } catch (err) { setLoadError(errorMessage(err)); }
    finally { fetchingRef.current = false; setLoading(false); }
  }, []);
  useEffect(() => {
    void refresh();
    api<SystemCapabilities>('/api/health').then(setCapabilities).catch(err => setLoadError(errorMessage(err)));
  }, [refresh]);
  useEffect(() => {
    const timer = setInterval(() => void refresh(), activeCount ? 1500 : 5000);
    return () => clearInterval(timer);
  }, [activeCount, refresh]);
  const manualRefresh = async () => {
    setRefreshing(true);
    await Promise.all([refresh(), api<SystemCapabilities>('/api/health').then(setCapabilities).catch(err => notify(errorMessage(err), true))]);
    setRefreshing(false);
  };
  const acceptRun = (run: RunRecord) => {
    setRuns(prev => [run, ...prev.filter(item => item.id !== run.id)]);
    selectedRef.current = run.id;
    setSelectedId(run.id); setTab('overview'); setView('workspace'); setFilter('all'); setQuery('');
  };
  const createRun = async (config: RunConfig) => {
    const run = await post<RunRecord>('/api/runs', config);
    acceptRun(run); setCreateOpen(false); notify('测试任务已创建，Agent 即将开始探索');
  };
  const actOnRun = async (action: 'cancel' | 'replay' | 'publish') => {
    if (!selected) return;
    const runId = selected.id; setPending(action);
    try {
      if (action === 'publish') {
        const result = await post<{ reportUrl: string; casesUrl: string }>(`/api/runs/${runId}/publish`);
        setRuns(prev => prev.map(run => run.id === runId ? { ...run, ...result } : run));
        notify('报告和用例已发布到飞书，可在概览中打开');
      } else {
        const run = await post<RunRecord>(`/api/runs/${runId}/${action}`);
        if (action === 'replay') acceptRun(run);
        else setRuns(prev => prev.map(item => item.id === run.id ? run : item));
        notify(action === 'cancel' ? '已请求停止测试' : '已创建新的重跑任务');
      }
    } catch (err) { notify(errorMessage(err), true); }
    finally { setPending(''); }
  };
  const download = async (type: 'report' | 'cases', format: string) => {
    if (!selected) return;
    setPending(`download-${format}`);
    try {
      const response = await fetch(`/api/runs/${selected.id}/${type}?format=${format}`);
      if (!response.ok) { const data = await response.json(); throw new Error(data.error || '下载失败'); }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob); const anchor = document.createElement('a');
      anchor.href = url; anchor.download = `${selected.config.name}-${type}.${format === 'playwright' ? 'spec.js' : format === 'json' ? 'json' : 'md'}`;
      anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) { notify(errorMessage(err), true); }
    finally { setPending(''); }
  };
  useEffect(() => {
    const syncView = () => setView(viewFromPath());
    window.addEventListener('popstate', syncView);
    return () => window.removeEventListener('popstate', syncView);
  }, []);
  const navigate = (next: View) => {
    const url=next in deskTitles?'/'+next:'/';
    if(location.pathname!==url)history.pushState(null,'',url);
    setView(next);
    setTab('overview'); window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const filteredRuns = runs.filter(run => (filter === 'all' || (filter === 'active' ? isActive(run) : run.status === filter)) && `${run.config.name} ${run.config.url ?? run.config.appId ?? ''}`.toLowerCase().includes(query.toLowerCase()));

  return <div className="app-shell">
    <aside className="sidebar">
      <a className="brand" href="#" onClick={event => { event.preventDefault(); navigate('workspace'); }} aria-label="QA Lab 工作台"><span className="brand-icon"><FlaskConical size={23} strokeWidth={1.8} /></span><span>QA<span className="brand-light">LAB</span><small>AUTONOMOUS TESTING</small></span></a>
      <div className="workspace-switch"><div className="workspace-avatar">Q</div><span>我的测试空间<small>个人工作区</small></span><ChevronDown size={14} /></div>
      <div className="nav-section-label">WORKSPACE</div>
      <nav className="main-nav" aria-label="主导航">
        <button className={view === 'workspace' ? 'nav-item active' : 'nav-item'} aria-label="工作台" onClick={() => navigate('workspace')}><LayoutDashboard size={18} /><span>工作台</span><span className="nav-active-dot" /></button>
        {(Object.keys(deskTitles) as DeskView[]).map(key=>{
          const Icon={projects:FolderKanban,library:ListChecks,executions:Workflow,defects:Flag}[key];
          return <a key={key} href={'/'+key} aria-label={deskTitles[key]} className={'nav-item'+(key===view?' active':'')} aria-current={key===view?'page':undefined} onClick={e=>{if(!e.metaKey&&!e.ctrlKey){e.preventDefault();navigate(key)}}}><Icon size={18}/><span>{deskTitles[key]}</span>{key==='executions'&&activeCount>0&&<small>{activeCount}</small>}</a>
        })}
      </nav>
      <div className="sidebar-bottom"><button className="nav-item" aria-label="系统能力" onClick={() => setSettingsOpen(true)}><Settings2 size={18} /><span>系统能力</span></button><button className="sidebar-user account-action" disabled={busyAccount} title={account.user?`${account.user.name} · 退出工作台`:'使用飞书登录'} aria-label={account.user?'退出飞书登录':'使用飞书登录'} onClick={()=>{if(account.user)logout();else login();}}><div className="user-avatar">{account.user?.avatar&&<img src={account.user.avatar} alt="" referrerPolicy="no-referrer" onError={e=>{e.currentTarget.hidden=true;}}/>}{account.user?account.user.name.slice(0,1):'飞'}</div><span>{account.user?.name||'使用飞书登录'}<small>{account.user?'退出工作台':'本地工作区'}</small></span></button></div>
    </aside>

    <main className="main-content">
      <header className="topbar"><div className="breadcrumb"><span>我的测试空间</span><ChevronRight size={13} /><strong>{deskTitles[view as DeskView] || '工作台'}</strong></div><div className="topbar-right"><span className="version-tag">V0.2</span><span className="topbar-divider" /><button className="system-indicator" onClick={() => setSettingsOpen(true)}><span className={`connection-dot ${loadError ? 'offline' : ''}`} />{loadError ? '连接异常' : capabilities ? '服务在线' : '正在连接'}</button></div></header>
      <div className="page-content">
        {view in deskTitles ? <RegressionDesk view={view as DeskView} go={navigate} runs={runs} refresh={refresh} notify={notify}/> : <>
        <section className="page-heading"><div><div className="eyebrow"><span /> YOUR QUALITY WORKSPACE</div><h1>测试工作台</h1><p>查看探索和回归记录，或新建 Web、Android 和 iOS 探索任务。</p></div><div style={{display:"flex",gap:10,flexWrap:"wrap"}}><button className="button" onClick={()=>navigate("executions")}><Play size={15}/>回归测试</button><button className="button primary new-task-button" onClick={() => setCreateOpen(true)}><Plus size={18} />新建测试任务</button></div></section>

        {loadError && <div className="banner error-banner" role="alert"><TriangleAlert size={18} /><span>无法连接测试服务：{loadError}</span><button onClick={() => void manualRefresh()}>重试 <RefreshCw size={13} /></button></div>}
        <section className="metrics" aria-label="测试统计">
          <Metric icon={<Workflow size={20} />} label="累计测试运行" value={runs.length} foot={`${completedCount} 次已完成`} color="purple" />
          <Metric icon={<Activity size={20} />} label="正在执行" value={activeCount} foot={activeCount ? 'Agent 正在执行测试' : '等待下一次探索'} color="blue" live={activeCount > 0} />
          <Metric icon={<Flag size={20} />} label="已确认问题" value={confirmedCount} foot="全部运行累计 · 含重新执行" color="orange" />
          <Metric icon={<ListChecks size={20} />} label="用例执行记录" value={casesCount} foot="沉淀可复用测试资产" color="green" />
        </section>
        <div className="workspace-grid">
          <section className="run-panel panel" aria-labelledby="run-list-title">
            <div className="panel-heading"><h2 id="run-list-title">测试运行 <span className="count-label">{runs.length}</span></h2><button className="icon-button" onClick={() => void manualRefresh()} disabled={refreshing} title="刷新运行列表" aria-label="刷新运行列表"><RefreshCw size={16} className={refreshing ? 'spin' : ''} /></button></div>
            <div className="run-filters"><div className="search-input"><Search size={15} /><input aria-label="搜索测试任务" placeholder="搜索任务名称或目标…" value={query} onChange={e => setQuery(e.target.value)} />{query && <button aria-label="清除搜索" onClick={() => setQuery('')}><X size={12} /></button>}</div><div className="run-filter-row"><span>全部任务</span><select aria-label="按运行状态筛选" value={filter} onChange={e => setFilter(e.target.value)}><option value="all">所有状态</option><option value="active">进行中</option><option value="completed">已完成</option><option value="failed">运行失败</option><option value="blocked">环境阻塞</option><option value="cancelled">已取消</option></select></div></div>
            <div className="run-list">{loading ? <div className="loading-state"><LoaderCircle className="spin" size={22} /><span>正在读取测试运行…</span></div> : !filteredRuns.length ? <Empty icon={<Workflow size={26} />} title={runs.length ? '没有匹配的任务' : '还没有测试运行'} text={runs.length ? '尝试其他关键词或状态筛选。' : '新建测试任务，开启第一次探索。'}>{runs.length > 0 && <button className="text-button" onClick={() => { setQuery(''); setFilter('all'); }}>清除筛选</button>}</Empty> : filteredRuns.map(run => <button className={`run-item ${run.id === selectedId ? 'selected' : ''}`} key={run.id} onClick={() => { setSelectedId(run.id); selectedRef.current = run.id; }}><div className="run-item-top"><span className={`target-icon ${run.config.target}`}>{run.config.target === 'web' ? <Globe2 size={17} /> : <Smartphone size={17} />}</span><span className="run-name">{run.config.name}</span><ChevronRight className="run-chevron" size={15} /></div><div className="run-target">{run.config.url ?? run.config.appId ?? run.regression?.project.environment ?? 'Android 应用'}</div><div className="run-item-bottom"><StatusBadge status={run.status} /><span>{dateTime(run.createdAt)}</span></div><div className="run-summary"><span><Layers3 size={12} />{run.steps.length} 步</span><span><Flag size={12} />{run.issues.length} 个问题</span><span><Clock3 size={12} />{duration(run)}</span></div></button>)}</div>
            <div className="list-footer"><span className="connection-dot" />{activeCount ? '运行中 · 每 1.5 秒自动更新' : '所有数据来自真实测试运行'}</div>
          </section>

          <section className="detail-panel panel" aria-label="运行详情">
            {!selected ? <div className="welcome-panel"><div className="welcome-illustration" aria-hidden="true"><div className="illustration-ring ring-one" /><div className="illustration-ring ring-two" /><div className="browser-illustration"><div className="illustration-bar"><i /><i /><i /><span /></div><div className="illustration-body"><div className="illustration-check"><ShieldCheck size={37} strokeWidth={1.35} /></div><div className="illustration-line" /><div className="illustration-line short" /><div className="illustration-boxes"><span /><span /><span /></div></div><span className="floating-check"><Check size={17} /></span></div><span className="floating-spark"><Sparkles size={19} /></span></div><div className="welcome-kicker">READY WHEN YOU ARE</div><h2>你的下一次探索，从这里开始</h2><p>输入一个网址或应用目标，描述你想验证的流程。<br />Agent 将自主执行、记录证据，并整理测试报告。</p><button className="button primary" onClick={() => setCreateOpen(true)}><Plus size={16} />创建第一个测试任务</button><div className="welcome-features"><span><Globe2 size={15} />Web 探索</span><span><Smartphone size={15} />Android / iOS</span><span><FileText size={15} />证据报告</span></div></div> : <>
              <div className="detail-heading"><div className="detail-title-row"><span className="detail-eyebrow">RUN DETAILS <span>/{selected.id.slice(-8).toUpperCase()}</span></span><StatusBadge status={selected.status} /></div><h2>{selected.config.name}</h2><div className="detail-url"><span>{selected.config.target === 'web' ? <Globe2 size={14} /> : <Smartphone size={14} />}</span>{selected.config.url ? <a href={selected.config.url} target="_blank" rel="noreferrer">{selected.config.url}<ArrowUpRight size={13} /></a> : <span>{selected.config.appId||selected.regression?.project.environment}</span>}<span className="planner-tag">{selected.planner === 'llm' ? 'AI 规划' : '规则规划'}</span></div><div className="detail-actions">{isActive(selected) ? <button className="button small danger-outline" disabled={!!pending} onClick={() => void actOnRun('cancel')}><Square size={12} />停止运行</button> : selected.regression?.mode==='retest' ? <button className="button small" onClick={()=>{sessionStorage.setItem('qa.project',selected.regression!.project.id);navigate('defects')}}>查看缺陷</button> : <button className="button small" disabled={!!pending} onClick={() => void actOnRun('replay')}><RefreshCw size={13} className={pending === 'replay' ? 'spin' : ''} />重新执行</button>}<div className="download-menu"><button className="button small" disabled={!!pending} onClick={e => { const menu = e.currentTarget.nextElementSibling as HTMLDetailsElement; menu.open = !menu.open; }}><ArrowDownToLine size={13} />导出<ChevronDown size={12} /></button><details><summary className="sr-only">导出格式</summary><div className="dropdown-options"><button onClick={() => void download('report', 'markdown')}><FileText size={14} />报告 Markdown</button><button onClick={() => void download('report', 'json')}><Code2 size={14} />报告 JSON</button><button onClick={() => void download('cases', 'markdown')}><ListChecks size={14} />用例 Markdown</button>{selected.config.target === 'web' && !selected.regression && <button onClick={() => void download('cases', 'playwright')}><FileCode2 size={14} />Playwright 脚本</button>}</div></details></div><button className="button small publish-button" disabled={!capabilities?.feishu || !!pending || isActive(selected)} title={capabilities?.feishu ? '将报告和测试用例发布到飞书' : '请先配置飞书应用凭据'} onClick={() => void actOnRun('publish')}>{pending === 'publish' ? <LoaderCircle size={13} className="spin" /> : <Send size={13} />}发布飞书</button></div></div>
              <div className="detail-tabs" role="tablist" aria-label="运行详情分类">{([{ key: 'overview', label: '概览' }, { key: 'steps', label: '执行轨迹', count: selected.steps.length }, { key: 'issues', label: '问题', count: selected.issues.length }, { key: 'cases', label: '用例', count: selected.cases.length }, { key: 'states', label: '页面状态', count: selected.states.length }, { key: 'logs', label: '日志' }] as { key: DetailTab; label: string; count?: number }[]).map(item => <button key={item.key} id={`tab-${item.key}`} role="tab" aria-selected={tab === item.key} aria-controls={`tabpanel-${item.key}`} className={tab === item.key ? 'active' : ''} onClick={() => setTab(item.key)}>{item.label}{item.count !== undefined && <span>{item.count}</span>}</button>)}</div>
              <div className="detail-body" role="tabpanel" id={`tabpanel-${tab}`} aria-labelledby={`tab-${tab}`}>
                {tab === 'overview' && <><div className="run-progress"><div><span className={`progress-icon ${isActive(selected) ? 'in-progress' : ''}`}>{isActive(selected) ? <Activity size={19} /> : selected.status === 'completed' ? <CheckCheck size={20} /> : <TriangleAlert size={19} />}</span><div><strong>{isActive(selected) ? '正在执行测试' : selected.status === 'completed' ? '本次执行已完成' : statusText[selected.status]}</strong><p>{isActive(selected) ? '执行轨迹与问题证据会自动更新。' : '查看执行记录，核验问题并复用测试用例。'}</p></div></div><span>{duration(selected)}</span></div>{selected.error && <div className="banner error-banner"><TriangleAlert size={16} /><span>{selected.error}</span></div>}<div className="detail-stats"><div><span>执行步骤</span><strong>{selected.steps.length}<small> / {selected.config.maxSteps}</small></strong></div><div><span>已确认问题</span><strong>{selected.issues.filter(issue => issue.status === 'confirmed').length}</strong></div><div><span>用例通过</span><strong>{selected.cases.filter(test => test.status === 'passed').length}<small> / {selected.cases.length}</small></strong></div><div><span>页面状态</span><strong>{selected.states.length}</strong></div></div><div className="section-caption"><span>测试目标</span><span>OBJECTIVE</span></div><p className="objective-text">{selected.config.requirements || '自主探索目标并检查常见质量问题。'}</p><div className="metadata-grid"><div><span>创建时间</span><strong>{dateTime(selected.createdAt)}</strong></div><div><span>运行预算</span><strong>{selected.config.maxSteps} 步 · {selected.config.maxDurationSeconds} 秒</strong></div><div><span>规划方式</span><strong>{selected.regression ? '回归用例' : selected.planner === 'llm' ? '大模型辅助规划' : '规则引擎探索'}</strong></div><div><span>测试平台</span><strong>{selected.config.target === 'web' ? 'Web · Chromium' : selected.config.target === 'ios' ? 'iOS 模拟器 · Maestro' : 'Android · Maestro'}</strong></div></div>{(selected.reportUrl || selected.casesUrl) && <div className="published-links">{selected.reportUrl && <a href={selected.reportUrl} target="_blank" rel="noreferrer"><FileText size={15} />飞书测试报告<ExternalLink size={13} /></a>}{selected.casesUrl && <a href={selected.casesUrl} target="_blank" rel="noreferrer"><ListChecks size={15} />飞书测试用例<ExternalLink size={13} /></a>}</div>}<div className="section-caption"><span>最新动态</span><span>ACTIVITY</span></div>{selected.logs.length ? <div className="activity-preview">{selected.logs.slice(-3).reverse().map((log, index) => <div key={`${log.timestamp}-${index}`}><span className={`activity-dot ${log.level}`} /><p>{log.message}</p><time>{new Date(log.timestamp).toLocaleTimeString('zh-CN', { hour12: false })}</time></div>)}</div> : <p className="muted small-text">任务已创建，等待执行记录。</p>}</>}
                {tab === 'steps' && (selected.steps.length ? <div className="timeline">{selected.steps.map((step, index) => <div className="timeline-item" key={step.id}><span className={`timeline-dot ${step.status}`}>{step.status === 'passed' ? <Check size={13} /> : step.status === 'failed' ? <X size={13} /> : <Square size={11} />}</span><div className="timeline-content"><div className="timeline-title"><span className="step-number">{String(index + 1).padStart(2, '0')}</span><strong>{step.description}</strong><span>{step.durationMs < 1000 ? `${step.durationMs} ms` : `${(step.durationMs / 1000).toFixed(1)} s`}</span></div>{step.url && <p className="mono-text step-url">{step.url}</p>}{step.selector && <code className="selector-code">{step.selector}</code>}<div className="step-meta"><span className={`case-status ${step.status}`}>{caseStatusText[step.status]}</span><time>{new Date(step.timestamp).toLocaleTimeString('zh-CN', { hour12: false })}</time></div>{step.screenshot && <Evidence paths={[step.screenshot]} />}</div></div>)}</div> : <Empty icon={<Workflow size={25} />} title="等待执行轨迹" text="Agent 执行后，每一步操作与截图将在这里显示。" />)}
                {tab === 'issues' && (selected.issues.length ? <div className="issue-list">{selected.issues.map(issue => <article className="issue-card" key={issue.id}><div className="issue-topline"><span className={`issue-severity ${issue.severity}`}>{issue.severity === 'high' ? '高' : issue.severity === 'medium' ? '中' : '低'}优先级</span><span className={`issue-status ${issue.status}`}>{issueStatusText[issue.status]}</span><small>{issue.occurrences} 次出现</small></div><h3>{issue.title}</h3><dl><div><dt>预期表现</dt><dd>{issue.expected}</dd></div><div><dt>实际表现</dt><dd>{issue.actual}</dd></div><div><dt>核验结果</dt><dd>{issue.verification}</dd></div></dl>{issue.steps.length > 0 && <details className="repro-details"><summary>复现步骤 <ChevronDown size={13} /></summary><ol>{issue.steps.map((step, index) => <li key={index}>{step}</li>)}</ol></details>}<Evidence paths={issue.evidence} />{issue.url && <p className="issue-source"><Globe2 size={12} />{issue.url}</p>}</article>)}</div> : <Empty icon={<ShieldCheck size={27} />} title={isActive(selected) ? '尚未记录问题' : '本次探索未发现问题'} text="结果仅覆盖已执行的测试范围，可增加步骤或补充目标继续验证。" />)}
                {tab === 'cases' && (selected.cases.length ? <div className="case-list">{selected.cases.map((test, index) => <details className="case-card" key={test.id} open={index === 0}><summary><span className={`case-status-icon ${test.status}`}>{test.status === 'passed' ? <CheckCircle2 size={18} /> : test.status === 'failed' ? <XCircle size={18} /> : <Circle size={17} />}</span><span><small>CASE {String(index + 1).padStart(2, '0')}</small><strong>{test.title}</strong></span><span className={`case-status ${test.status}`}>{caseStatusText[test.status]}</span><ChevronDown size={15} /></summary><div className="case-body"><p><span>前置条件</span>{test.precondition}</p><ol>{test.steps.map((step, index) => <li key={index}>{step}</li>)}</ol><p><span>预期结果</span>{test.expected}</p><p><span>实际结果</span>{test.actual || '尚未执行'}</p><Evidence paths={test.evidence} /></div></details>)}</div> : <Empty icon={<ListChecks size={27} />} title="测试用例正在等待生成" text="执行记录将转化为包含步骤、预期与实际结果的测试用例。" />)}
                {tab === 'states' && (selected.states.length ? <div className="state-grid">{selected.states.map((state, index) => <article className="state-card" key={state.id}>{state.screenshot ? <a href={state.screenshot} target="_blank" rel="noreferrer"><img src={state.screenshot} alt={state.title || `页面状态 ${index + 1}`} loading="lazy" /></a> : <div className="no-screenshot"><Monitor size={28} /><span>无页面截图</span></div>}<div><span className="state-label">STATE {String(index + 1).padStart(2, '0')}</span><h3>{state.title || '未命名页面'}</h3><p>{state.url}</p><span className="element-count"><Box size={12} />{state.elementCount} 个可交互元素</span></div></article>)}</div> : <Empty icon={<Layers3 size={27} />} title="暂无页面状态" text="探索中发现的页面状态和截图会记录在这里。" />)}
                {tab === 'logs' && <div className="log-panel"><div className="log-header"><Terminal size={14} /><span>执行日志</span><span>{selected.logs.length} 条记录</span></div>{selected.logs.length ? selected.logs.map((log, index) => <div className={`log-line ${log.level}`} key={`${log.timestamp}-${index}`}><time>{new Date(log.timestamp).toLocaleTimeString('zh-CN', { hour12: false })}</time><span className="log-level">{log.level.toUpperCase()}</span><span>{log.message}</span></div>) : <p className="log-empty">等待 Agent 输出执行日志…</p>}</div>}
              </div>
            </>}
          </section>
        </div>
        </>}
        <footer className="page-footer"><span>QA LAB <span>·</span> 为每一次发布，多一份确定性。</span><span><ShieldCheck size={13} />本地执行 · 证据可追溯</span></footer>
      </div>
    </main>
    {toast && <div className={`toast ${toast.error ? 'error' : ''}`} role={toast.error ? 'alert' : 'status'}>{toast.error ? <TriangleAlert size={18} /> : <CheckCircle2 size={18} />}<span>{toast.message}</span><button aria-label="关闭通知" onClick={() => setToast(null)}><X size={15} /></button></div>}
    {createOpen && <CreateModal capabilities={capabilities} onClose={() => setCreateOpen(false)} onCreate={createRun} />}
    {settingsOpen && <Modal title="系统能力与配置" subtitle="ENVIRONMENT & INTEGRATIONS" onClose={() => {setSettingsOpen(false);setFocusFeishu(false);refreshAccount();}} wide><SystemSettings focusFeishu={focusFeishu} capabilities={capabilities} onCapabilities={setCapabilities}/></Modal>}
  </div>;
}

function Metric({ icon, label, value, foot, color, live }: { icon: ReactNode; label: string; value: number; foot: string; color: string; live?: boolean }) {
  return <article className="metric-card"><div className="metric-top"><span>{label}</span><span className={`metric-icon ${color}`}>{icon}</span></div><strong>{value.toString().padStart(2, '0')}</strong><div className="metric-foot">{live ? <span className="live-dot" /> : <span className={`metric-mini-dot ${color}`} />}{foot}</div></article>;
}
function Modal({ title, subtitle, onClose, children, wide = false }: { title: string; subtitle: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow; document.body.style.overflow = 'hidden';
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current();
      if (e.key === 'Tab') {
        const elements = ref.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input, textarea, select, a[href]');
        if (!elements?.length) return;
        const first = elements[0], last = elements[elements.length - 1];
        if (e.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && (document.activeElement === last || document.activeElement === ref.current)) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => { document.body.style.overflow = previousOverflow; document.removeEventListener('keydown', onKey); previous?.focus(); };
  }, []);
  return <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}><div ref={ref} tabIndex={-1} className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby="modal-title"><header className="modal-header"><div><span>{subtitle}</span><h2 id="modal-title">{title}</h2></div><button className="icon-button" aria-label="关闭弹窗" onClick={onClose}><X size={20} /></button></header>{children}</div></div>;
}
function CreateModal({ capabilities, onClose, onCreate }: { capabilities: SystemCapabilities | null; onClose: () => void; onCreate: (config: RunConfig) => Promise<void> }) {
  const [config, setConfig] = useState<RunConfig>({ name: '', target: 'web', url: '', appId: '', deviceId: '', requirements: '', maxSteps: 15, maxDurationSeconds: 120, mobileFlow: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [plan, setPlan] = useState<MobilePlan | null>(null);
  const [copied, setCopied] = useState(false);
  const planRevision = useRef(0);
  const set = <K extends keyof RunConfig>(key: K, value: RunConfig[K]) => setConfig(previous => ({ ...previous, [key]: value }));
  const mobilePlan = async () => {
    if (!config.appId?.trim()) { setError('请先填写 App ID / Bundle ID'); return; }
    if (!config.requirements.trim()) { setError('请先描述需要验证的测试流程'); return; }
    setError(''); setPlanning(true);
    const revision = planRevision.current;
    try { const result = await post<MobilePlan>('/api/mobile/plan', { target: config.target, appId: config.appId.trim(), requirements: config.requirements.trim() }); if (revision === planRevision.current) { setPlan(result); set('mobileFlow', result.flow); } }
    catch (err) { setError(errorMessage(err)); }
    finally { setPlanning(false); }
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setError('');
    if (config.target !== 'web' && !config.mobileFlow?.trim()) { setError('请先生成或填写 Maestro YAML 流程，再开始执行。'); return; }
    if (config.target === 'web') {
      try { const url = new URL(config.url ?? ''); if (!['http:', 'https:'].includes(url.protocol)) throw new Error(); }
      catch { setError('请输入以 http:// 或 https:// 开头的有效网址'); return; }
    }
    setBusy(true);
    try { await onCreate({ ...config, name: config.name.trim(), requirements: config.requirements.trim(), url: config.target === 'web' ? config.url?.trim() : undefined, authProfileId: config.target === 'web' ? config.authProfileId : undefined, appId: config.target !== 'web' ? config.appId?.trim() : undefined, deviceId: config.target !== 'web' ? config.deviceId?.trim() || undefined : undefined, mobileFlow: config.target !== 'web' ? config.mobileFlow : undefined, mobilePlan: config.target !== 'web' ? plan ?? undefined : undefined }); }
    catch (err) { setError(errorMessage(err)); }
    finally { setBusy(false); }
  };
  return <Modal title="创建测试任务" subtitle="A NEW EXPLORATION" onClose={onClose} wide><form onSubmit={submit}><div className="form-body"><div className="target-toggle" role="group" aria-label="测试目标平台">{(['web','android','ios'] as const).map(target=><button key={target} className={config.target===target?'active':''} type="button" onClick={()=>{planRevision.current++;setConfig(previous=>({...previous,target,mobileFlow:'',deviceId:''}));setPlan(null);}}>{target==='web'?<Globe2 size={20}/>:<Smartphone size={20}/>}<span>{{web:'Web 网站',android:'Android 应用',ios:'iOS 应用'}[target]}<small>{target==='web'?'自主探索页面与交互':target==='ios'?'Xcode 模拟器':'Maestro 设备流程'}</small></span></button>)}</div><div className="form-info"><Sparkles size={15} /><span>{capabilities?.llm ? `AI 辅助规划已配置${capabilities.model ? ` · ${capabilities.model}` : ''}` : '无需 API Key 即可使用 Web 规则探索与移动端基础模板。'}</span></div>{capabilities && !capabilities[config.target === 'web' ? 'browser' : config.target] && <div className="banner warning-banner"><TriangleAlert size={17} /><span>{config.target === 'web' ? 'Chromium 尚未安装，请先运行 npm run browser:install。' : config.target === 'ios' ? 'iOS 执行需要 Maestro、Java 和已启动的 Xcode 模拟器，并预先安装待测 .app。当前不支持 iPhone 真机。' : 'Android 执行环境尚未就绪。可以先生成计划；实际执行需要 Maestro、Java 与已授权的设备。'}</span></div>}<label className="field">任务名称 <span>*</span><input required maxLength={120} value={config.name} onChange={e => set('name', e.target.value)} placeholder="例如：商城核心购买流程测试" /></label>{config.target === 'web' ? <><label className="field">测试网址 <span>*</span><div className="input-with-icon"><Globe2 size={16} /><input required type="url" value={config.url} onChange={e => set('url', e.target.value)} placeholder="https://your-app.com" /></div><small>使用你有权测试的网站；Agent 会访问链接并尝试安全交互。</small></label><AuthProfiles url={config.url||''} value={config.authProfileId} onChange={id=>set('authProfileId',id)}/></> : <div className="form-row"><label className="field">{config.target==='ios'?'Bundle ID':'App ID'} <span>*</span><input required value={config.appId} onChange={e => { planRevision.current++; set('appId', e.target.value); setPlan(null); set('mobileFlow', ''); }} placeholder="com.example.app" /></label><label className="field">设备 ID <em>可选</em><select value={config.deviceId} onChange={e=>set('deviceId',e.target.value)}><option value="">自动选择唯一就绪设备</option>{capabilities?.devices?.filter(d=>d.platform===config.target&&(d.state==='Booted'||d.state==='device')).map(d=><option key={d.id} value={d.id}>{d.name} · {d.id}</option>)}</select></label></div>}<label className="field">测试目标 <span>*</span><textarea required rows={3} maxLength={10000} value={config.requirements} onChange={e => { set('requirements', e.target.value); if (config.target !== 'web') { planRevision.current++; setPlan(null); set('mobileFlow', ''); } }} placeholder={config.target === 'web' ? '描述你希望验证的用户流程、页面和预期表现。例如：浏览商品、加入购物车，验证按钮可用性和页面异常…' : '描述页面上的文字与操作步骤，例如：启动应用，点击“登录”，验证登录页面出现。'} /><small>明确的流程与预期表现，能帮助 Agent 更准确地规划测试。</small></label><div className="form-row"><label className="field">最大执行步骤<input required type="number" min={1} max={100} value={config.maxSteps} onChange={e => set('maxSteps', Number(e.target.value))} /></label><label className="field">最长运行时间 <em>秒</em><input required type="number" min={10} max={1800} value={config.maxDurationSeconds} onChange={e => set('maxDurationSeconds', Number(e.target.value))} /></label></div>{config.target !== 'web' && <div className="mobile-planner"><div className="mobile-planner-header"><div><h3><Workflow size={16} />移动端测试计划</h3><p>先检查生成的用例与 YAML，再连接设备执行。</p></div><button className="button small" type="button" onClick={() => void mobilePlan()} disabled={planning || busy}>{planning ? <LoaderCircle size={14} className="spin" /> : <Sparkles size={14} />}{plan ? '重新规划' : '生成计划'}</button></div>{plan && <div className="plan-preview"><h4>{plan.title}<span>{plan.source === 'llm' ? 'AI 规划' : '规则模板'}</span></h4>{plan.cases.map((test, index) => <div className="plan-case" key={test.id}><span>{String(index + 1).padStart(2, '0')}</span><div><strong>{test.title}</strong><p>{test.expected}</p></div></div>)}{plan.notes.map((note, index) => <p className="plan-note" key={index}><TriangleAlert size={13} />{note}</p>)}</div>}<label className="field yaml-field">Maestro YAML <span>*</span><textarea value={config.mobileFlow} rows={7} spellCheck={false} onChange={e => set('mobileFlow', e.target.value)} placeholder={'appId: com.example.app\n---\n- launchApp'} /></label>{config.mobileFlow && <button className="text-button" type="button" onClick={() => { void navigator.clipboard.writeText(config.mobileFlow ?? '').then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }).catch(() => setError('无法访问剪贴板，请手动复制 YAML。')); }}><Copy size={13} />{copied ? '已复制' : '复制 YAML'}</button>}</div>}{error && <div className="banner error-banner" role="alert"><TriangleAlert size={16} /><span>{error}</span></div>}</div><footer className="modal-footer"><span className="form-footer-note"><ShieldCheck size={14} />执行过程保留截图与日志证据</span><button className="button" type="button" onClick={onClose} disabled={busy}>取消</button><button className="button primary" type="submit" disabled={busy || planning}>{busy ? <LoaderCircle size={15} className="spin" /> : <Play size={14} fill="currentColor" />}开始探索</button></footer></form></Modal>;
}
