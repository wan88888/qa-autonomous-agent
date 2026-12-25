import { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Plus,
  Trash2,
  ListChecks,
  MousePointer2,
  ScanLine,
  Square,
  LoaderCircle,
} from 'lucide-react';
import {
  webOps,
  hasValue,
  hasTarget,
  isCheck,
  webStep,
  webLabel,
  strategies,
  type Recording,
  type WebStep,
  type WebOp,
  type Strategy,
} from './shared/web-flow';
import type { Project } from './shared/regression';
import './web-editor.css';

const kinds = Object.keys(webOps) as WebOp[];
const options = (ops: WebOp[]) =>
  ops.map((op) => (
    <option key={op} value={op}>
      {webOps[op]}
    </option>
  ));
async function recordRequest(path: string, data?: unknown): Promise<Recording> {
  const response = await fetch('/api/regression/recordings' + path, {
    method: data ? 'POST' : 'GET',
    headers: data ? { 'Content-Type': 'application/json' } : {},
    body: data ? JSON.stringify(data) : undefined,
    cache: 'no-store',
  });
  if (response.status === 401) window.dispatchEvent(new Event('qa-session-expired'));
  const result = await response.json();
  if (!response.ok) throw Error(result.error || '录制请求失败');
  return result;
}
const stop = (id: string) => recordRequest('/' + id + '/stop', {});
export function WebEditor({
  project,
  sandbox,
  onSandbox,
  steps,
  change,
  lock,
}: {
  project: Project;
  sandbox?: string;
  onSandbox: (name?: string) => void;
  steps: WebStep[];
  change: (steps: WebStep[]) => void;
  lock: (active: boolean) => void;
}) {
  const [record, setRecord] = useState<Recording>();
  const [starting, setStarting] = useState(false);
  const [warning, setWarning] = useState('');
  const id = useRef('');
  const mounted = useRef(true);
  const active = starting || (!!record && !record.done);
  const draft = record?.steps || steps;
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (list.current && !record?.done) list.current.scrollTop = list.current.scrollHeight;
  }, [draft.length, record?.done]);
  const count = draft.filter((s) => isCheck(s.op)).length;
  const locatorList = Array.from(
    new Map(steps.filter((s) => s.target).map((s) => [s.by + '|' + s.target, s])).values(),
  );
  useEffect(() => {
    mounted.current = true;
    const cleanup = () => {
      if (!id.current) return;
      const url = '/api/regression/recordings/' + id.current + '/stop';
      void fetch(url, { method: 'POST', keepalive: true }).catch(() => {});
    };
    window.addEventListener('pagehide', cleanup);
    return () => {
      mounted.current = false;
      window.removeEventListener('pagehide', cleanup);
      cleanup();
      lock(false);
    };
  }, [lock]);
  useEffect(() => {
    if (!record || record.done) return;
    let cancelled = false,
      timer: number;
    const poll = async () => {
      try {
        const next = await recordRequest('/' + record.id);
        if (cancelled || id.current !== record.id) return;
        setRecord(next);
        setWarning('');
      } catch (e) {
        if (cancelled || id.current !== record.id) return;
        setWarning((e as Error).message + '。已保留最后收到的步骤。');
        setRecord({ ...record, done: true });
      }
    };
    timer = window.setTimeout(poll, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [record]);
  async function start() {
    setWarning('');
    setStarting(true);
    lock(true);
    try {
      const result = await recordRequest('', {
        projectId: project.id,
        sandbox,
        path: steps[0].value,
        revision: project.revision,
      });
      if (!mounted.current) {
        void stop(result.id).catch(() => {});
        return;
      }
      id.current = result.id;
      setRecord(result);
    } catch (e) {
      if (mounted.current) {
        setWarning((e as Error).message);
        lock(false);
      }
    } finally {
      setStarting(false);
    }
  }
  async function finish() {
    if (!record) return;
    id.current = '';
    try {
      const result = await stop(record.id);
      setRecord({ ...record, ...result, done: true });
    } catch (e) {
      setWarning((e as Error).message);
      id.current = record.id;
    }
  }
  function adopt(keep: boolean) {
    if (id.current) void stop(id.current).catch(() => {});
    id.current = '';
    setRecord(undefined);
    lock(false);
    if (keep) change(draft);
  }
  function update(i: number, step: WebStep) {
    change(steps.map((s, j) => (j === i ? step : s)));
  }
  function move(i: number, by: number) {
    const next = [...steps];
    next.splice(i + by, 0, ...next.splice(i, 1));
    change(next);
  }
  function add(op: WebOp) {
    let at = steps.length;
    if (!isCheck(op)) while (at > 1 && isCheck(steps[at - 1].op)) at--;
    const s = webStep(op);
    const previous = steps[at - 1];
    if (hasTarget(op) && previous.target) {
      s.by = previous.by;
      s.target = previous.target;
    }
    change([...steps.slice(0, at), s, ...steps.slice(at)]);
  }
  return (
    <section className="flow-builder web-editor" aria-label="网页步骤与断言">
      {!!(project.sandboxNames?.length || sandbox) && (
        <label className="field">
          执行身份
          <select
            disabled={!!record || starting}
            value={sandbox || ''}
            onChange={(e) => onSandbox(e.target.value || undefined)}
          >
            <option value="">项目默认 · 只读</option>
            {project.sandboxNames?.map((name) => (
              <option value={name} key={name}>
                {name} · 独立数据副本
              </option>
            ))}
            {sandbox && !project.sandboxNames?.includes(sandbox) && (
              <option value={sandbox}>{sandbox} · 未配置</option>
            )}
          </select>
        </label>
      )}
      <div className={'web-rec' + (active ? ' active' : '')}>
        <ScanLine size={22} />
        <div>
          <strong>
            {starting
              ? '正在打开浏览器…'
              : record
                ? record.done
                  ? '录制草稿待确认'
                  : record.paused
                    ? '录制已暂停'
                    : '正在录制 · ' + draft.length + ' 步'
                : '浏览器录制'}
          </strong>
          <p>
            {record
              ? record.done
                ? '采用后将替换原有步骤，保存前不会更改用例。'
                : '在独立窗口操作，用「选取元素」添加断言，完成后回到这里。'
              : sandbox
                ? '仅对本机独立副本开放已授权的写请求。密码由工作台填入，不保存到用例。'
                : '从下方起始地址打开独立窗口，复用项目登录态。仅录制同源只读流程，请勿输入敏感信息。'}
          </p>
          {record?.notice && <p className="web-notice">{record.notice}</p>}
        </div>
        {!record ? (
          <button type="button" className="button" disabled={starting || !steps[0]?.value} onClick={start}>
            {starting ? <LoaderCircle className="spin" size={15} /> : <i />}开始录制
          </button>
        ) : record.done ? (
          <div className="web-decide">
            <button type="button" className="button" onClick={() => adopt(false)}>
              放弃草稿
            </button>
            <button type="button" className="button primary" onClick={() => adopt(true)}>
              采用步骤
            </button>
          </div>
        ) : (
          <button type="button" className="button" onClick={finish}>
            <Square size={13} />
            结束录制
          </button>
        )}
      </div>
      {warning && (
        <p className="rd-warning" role="alert">
          {warning}
        </p>
      )}
      <div className="flow-head">
        <strong>{record ? '录制草稿' : '测试步骤与断言'}</strong>
        <span>
          {draft.length - count} 个操作 · {count} 个断言
        </span>
      </div>
      {record ? (
        <ol ref={list} className="web-draft">
          {draft.map((s, i) => (
            <li key={i} className={isCheck(s.op) ? 'check' : ''}>
              {webLabel(s)}
            </li>
          ))}
        </ol>
      ) : (
        <>
          <p className="flow-note">
            起始站点 {new URL(project.url).origin} · 可复用已录制的元素，最后一步需要是断言。
          </p>
          {steps.map((s, i) => {
            const op = s.op,
              check = isCheck(op),
              prefix = '第 ' + (i + 1) + ' 步',
              Icon = check ? ListChecks : MousePointer2;
            return (
              <div
                className={'flow-line' + (check ? ' check' : '')}
                key={i}
                role="group"
                aria-label={prefix + ' ' + webOps[op]}
              >
                <div className="flow-kind">
                  <span>{String(i + 1).padStart(2, '0')}</span>
                  <Icon size={14} />
                  {check ? '断言' : '操作'}
                </div>
                <select
                  aria-label={prefix + '类型'}
                  disabled={!i}
                  value={op}
                  onChange={(e) => {
                    const next = webStep(e.target.value as WebOp);
                    if (hasTarget(next.op) && hasTarget(op)) {
                      next.by = s.by;
                      next.target = s.target;
                    }
                    if (hasValue(next.op) && hasValue(op)) next.value = s.value;
                    update(i, next);
                  }}
                >
                  <optgroup label="操作">
                    {options(
                      kinds.filter(
                        (k) => !isCheck(k) && (k !== 'credential' || sandbox || op === 'credential'),
                      ),
                    )}
                  </optgroup>
                  <optgroup label="断言">{options(kinds.filter(isCheck))}</optgroup>
                </select>
                <div className="web-fields">
                  {hasTarget(op) && (
                    <div>
                      <select
                        aria-label={prefix + '定位方式'}
                        value={s.by}
                        onChange={(e) => update(i, { ...s, by: e.target.value as Strategy })}
                      >
                        {Object.entries(strategies).map(([k, v]) => (
                          <option key={k} value={k}>
                            {v}
                          </option>
                        ))}
                      </select>
                      <input
                        aria-label={prefix + '目标元素'}
                        required
                        placeholder="元素名称或定位值"
                        value={s.target}
                        maxLength={700}
                        onChange={(e) => update(i, { ...s, target: e.target.value })}
                      />
                      {locatorList.length > 0 && (
                        <select
                          className="web-reuse"
                          aria-label={prefix + '复用元素'}
                          title="复用已录制的元素"
                          value=""
                          onChange={(e) => {
                            const picked = locatorList[Number(e.target.value)];
                            update(i, { ...s, by: picked.by, target: picked.target });
                          }}
                        >
                          <option disabled value="">
                            复用
                          </option>
                          {locatorList.map((item, n) => (
                            <option key={n} value={n}>
                              {strategies[item.by!]} · {item.target}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  )}
                  {hasValue(op) && (
                    <input
                      aria-label={prefix + '参数'}
                      required={!['fill', 'value', 'select'].includes(op)}
                      maxLength={1024}
                      placeholder={
                        op === 'goto' || op === 'url'
                          ? '/站内路径'
                          : check
                            ? '预期内容'
                            : op === 'select'
                              ? '选项值'
                              : '输入内容'
                      }
                      value={s.value}
                      onChange={(e) => update(i, { ...s, value: e.target.value })}
                    />
                  )}
                </div>
                <div className="flow-tools">
                  {!i ? (
                    <small>起点</small>
                  ) : (
                    <>
                      <button
                        type="button"
                        title="上移"
                        aria-label={'上移' + prefix}
                        disabled={i <= 1}
                        onClick={() => move(i, -1)}
                      >
                        <ArrowUp size={15} />
                      </button>
                      <button
                        type="button"
                        title="下移"
                        aria-label={'下移' + prefix}
                        disabled={i === steps.length - 1}
                        onClick={() => move(i, 1)}
                      >
                        <ArrowDown size={15} />
                      </button>
                      <button
                        type="button"
                        title="删除"
                        aria-label={'删除' + prefix}
                        onClick={() => change(steps.filter((_, j) => j !== i))}
                      >
                        <Trash2 size={14} />
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
          <div className="flow-add">
            <button
              className="button"
              type="button"
              disabled={steps.length >= 60}
              onClick={() => add('click')}
            >
              <Plus size={14} />
              添加步骤
            </button>
            <button
              className="button"
              type="button"
              disabled={steps.length >= 60}
              onClick={() => add('pageText')}
            >
              <Plus size={14} />
              添加断言
            </button>
            <small>{steps.length} / 60</small>
          </div>
        </>
      )}
    </section>
  );
}
