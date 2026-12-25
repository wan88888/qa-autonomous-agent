export const webOps = {
  goto: '打开站内页面',
  click: '点击元素',
  hover: '悬停元素',
  credential: '填入隔离账号密码',
  slowNext: '延后下次查询响应',
  column: '核对表格整列',
  http: '接口响应状态',
  noWrites: '未发出写请求',
  order: '后发查询先返回',
  fill: '填写内容',
  select: '选择下拉选项',
  check: '勾选',
  uncheck: '取消勾选',
  enter: '按回车键',
  visible: '元素可见',
  hidden: '元素不可见',
  contains: '元素文字包含',
  equals: '元素文字等于',
  value: '输入值等于',
  checked: '已勾选',
  unchecked: '未勾选',
  pageText: '页面包含文字',
  url: '站内地址等于',
  title: '页面标题包含',
};
export const strategies = {
  testId: '测试标识',
  id: '元素 ID',
  label: '标签',
  placeholder: '占位文字',
  text: '精确文字',
  option: '下拉选项文字',
  name: '名称属性',
  css: 'CSS 定位',
};
export type WebOp = keyof typeof webOps;
export type Strategy = keyof typeof strategies;
export type WebStep = { op: WebOp; by?: Strategy; target?: string; value?: string };
export const webAssertions: WebOp[] = [
  'column',
  'http',
  'noWrites',
  'order',
  'visible',
  'hidden',
  'contains',
  'equals',
  'value',
  'checked',
  'unchecked',
  'pageText',
  'url',
  'title',
];
export const isCheck = (op: WebOp) => webAssertions.includes(op);
export const hasTarget = (op: WebOp) =>
  !['goto', 'url', 'title', 'pageText', 'credential', 'slowNext', 'http', 'noWrites', 'order'].includes(op);
export const hasValue = (op: WebOp) =>
  [
    'column',
    'http',
    'goto',
    'url',
    'title',
    'pageText',
    'contains',
    'equals',
    'value',
    'fill',
    'select',
  ].includes(op);
export const webStep = (op: WebOp): WebStep => ({
  op,
  ...(hasTarget(op) ? { by: 'text' as const, target: '' } : {}),
  ...(hasValue(op) ? { value: '' } : {}),
});
export const webLabel = (s: WebStep) =>
  [webOps[s.op], s.target && '「' + s.target + '」', s.value !== undefined ? '“' + s.value + '”' : '']
    .filter(Boolean)
    .join(' ');
export const webPath = (raw: string) => {
  const url = new URL(raw);
  return url.pathname + url.search + url.hash;
};
export const sensitive =
  /password|passcode|passwd|pwd|one.time|otp|验证码|密码|口令|密钥|身份证|银行卡|信用卡|cvv|cvc|cc-(number|csc|exp)|card.?number|token|secret|api.?key|authorization/i;
export function webError(steps: WebStep[]) {
  if (steps[0]?.op !== 'goto') return '第一步必须打开站内页面';
  if (steps.length > 60) return '每条用例最多 60 步';
  if (!isCheck(steps[steps.length - 1].op)) return '请在最后一次操作后添加断言';
  for (const [i, s] of steps.entries()) {
    const fail = (message: string) => '第 ' + (i + 1) + ' 步 · ' + message;
    if (hasTarget(s.op) && (!s.by || !s.target?.trim())) return fail('请选取元素或填写定位信息');
    if (
      hasValue(s.op) &&
      (s.value === undefined || (!['fill', 'value', 'select'].includes(s.op) && !s.value.trim()))
    )
      return fail('请填写参数');
    if (s.op === 'http' && !/^(GET|POST|PUT|PATCH|DELETE) \/[a-zA-Z0-9_./-]+ [1-5]\d\d$/.test(s.value!))
      return fail('请填写请求方式、站内路径、状态码');
    if (s.op === 'goto' || s.op === 'url') {
      if (!/^\/(?![\/\\])/.test(s.value!)) return fail('请使用以 / 开头的站内路径');
      if (sensitive.test(s.value!)) return fail('地址可能包含凭据，请使用普通页面路径');
    }
    if (s.target && sensitive.test(s.target) && ['fill', 'value', 'select'].includes(s.op))
      return fail('请使用项目登录态，不能保存敏感字段');
    if (s.by === 'css' && />>|[\r\n\0]|:has-text\(|:text\(/.test(s.target!))
      return fail('请使用单个标准 CSS 定位表达式');
  }
  return '';
}
export interface Recording {
  id: string;
  steps: WebStep[];
  notice: string;
  done: boolean;
  paused: boolean;
}
