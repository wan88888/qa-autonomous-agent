import { createHash } from 'node:crypto';
import type { Issue, TestCase } from '../../src/shared/types.js';

export type ReplayAction = NonNullable<TestCase['replayPath']>[number];
export interface Candidate { tag: string; type: string; text: string; href?: string; selector: string; download: boolean; inForm: boolean; target?: string }
export interface Observation { type: Issue['type']; url: string; message: string; detail: string; blocked?: boolean }

export const RISKY = /(?:delete|remove|destroy|purge|logout|log-out|signout|sign-out|purchase|checkout|payment|pay-now|subscribe|unsubscribe|submit|save|create|upload|download|export|reset|revoke|approve|send|transfer|取消订单|注销|登出|退出登录|删除|移除|清空|支付|购买|结算|订阅|提交|保存|创建|上传|下载|导出|重置|撤销|批准|发送|转账)/i;
const SAFE_BUTTON = /^(?:view|show|open|details?|next|previous|back|close|expand|collapse|more|menu|tab|filter|search|sort|查看|显示|打开|详情|下一|上一|返回|关闭|展开|收起|更多|菜单|切换|筛选|搜索|排序)/i;

export function isRiskyAction(value: string): boolean { return RISKY.test(value); }

export function safeCandidate(candidate: Candidate, origin: string): boolean {
  if (candidate.download || candidate.inForm || isRiskyAction(candidate.text)) return false;
  if (candidate.tag === 'button') return candidate.type === 'button' && SAFE_BUTTON.test(candidate.text.trim());
  if (candidate.tag !== 'a' || !candidate.href || (candidate.target && !['_self', ''].includes(candidate.target))) return false;
  try {
    const url = new URL(candidate.href);
    return ['http:', 'https:'].includes(url.protocol) && url.origin === origin && !url.username && !url.password && !isRiskyAction(decodeURIComponent(url.pathname + url.search));
  } catch { return false; }
}

export function stateFingerprint(url: string, title: string, text: string, elements: string[]): string {
  return createHash('sha256').update(JSON.stringify([url, title, text.replace(/\s+/g, ' ').trim().slice(0, 20_000), elements])).digest('hex').slice(0, 16);
}

export function observationKey(observation: Observation): string {
  // Preserve the exact error/status/resource identity. Line numbers and call-log
  // timings are incidental; similar-looking messages never confirm each other.
  const message = observation.message.split('\nCall log:')[0].replace(/Timeout \d+ms/g, 'Timeout').trim();
  return createHash('sha256').update(JSON.stringify([observation.type, observation.url, message, observation.detail])).digest('hex').slice(0, 20);
}

export function describeAction(action: ReplayAction): string {
  return action.action === 'navigate' ? `打开 ${action.url}` : `点击 ${action.selector}`;
}

export function canReplay(path: ReplayAction[], remainingSteps: number): boolean {
  return path.length > 0 && path.length <= remainingSteps && path[0].action === 'navigate' && path.every(action => action.action === 'navigate' ? Boolean(action.url) : Boolean(action.selector));
}
