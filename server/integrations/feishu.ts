import { randomUUID } from 'node:crypto';
import type { RunRecord } from '../../src/shared/types.js';
import { markdownCases, markdownReport } from './reports.js';

const apiRoot = 'https://open.feishu.cn/open-apis';
type FeishuResponse = { code?: number; msg?: string; tenant_access_token?: string; data?: { document?: { document_id?: string }; content?: string } };
type Sleep = (ms: number) => Promise<void>;

/** Plain text blocks deliberately preserve report contents, including Markdown tables. */
export function reportTextChunks(content: string): string[] {
  const chunks: string[] = [];
  for (const line of content.split('\n')) {
    const characters = [...(line || ' ')];
    for (let offset = 0; offset < characters.length; offset += 1500) chunks.push(characters.slice(offset, offset + 1500).join(''));
  }
  return chunks;
}

export function createFeishuPublisher(options: { fetchFn?: typeof fetch; sleep?: Sleep } = {}) {
  const fetchFn = options.fetchFn || fetch;
  const sleep = options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  let lastRequest = 0;

  async function request(route: string, token?: string, body?: object): Promise<FeishuResponse> {
    for (let attempt = 0; attempt < 4; attempt++) {
      const pause = Math.max(0, 400 - (Date.now() - lastRequest));
      if (pause) await sleep(pause);
      lastRequest = Date.now();
      const response = await fetchFn(`${apiRoot}${route}`, {
        method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(25_000), redirect: 'error',
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const raw = await response.text();
      let payload: FeishuResponse;
      try { payload = JSON.parse(raw) as FeishuResponse; } catch { payload = {}; }
      if ((response.status === 429 || payload.code === 99991400) && attempt < 3) {
        const headerSeconds = Number(response.headers.get('retry-after'));
        await sleep(Math.min(10_000, Math.max(1000 * 2 ** attempt, Number.isFinite(headerSeconds) ? headerSeconds * 1000 : 0)));
        continue;
      }
      if (!response.ok || payload.code !== 0) {
        // API error bodies can contain credentials or submitted content; expose only status/code.
        throw new Error(`飞书 API 失败（HTTP ${response.status}, code ${payload.code ?? '未知'}）。请检查 docx:document 权限和文件夹访问权限。`);
      }
      return payload;
    }
    throw new Error('飞书 API 持续限频，请稍后重试');
  }

  return async function publish(run: RunRecord): Promise<{ reportUrl: string; casesUrl: string }> {
    const appId = process.env.FEISHU_APP_ID;
    const appSecret = process.env.FEISHU_APP_SECRET;
    if (!appId || !appSecret) throw new Error('尚未配置 FEISHU_APP_ID / FEISHU_APP_SECRET。可先下载本地 Markdown 报告与用例。');
    const auth = await request('/auth/v3/tenant_access_token/internal', undefined, { app_id: appId, app_secret: appSecret });
    const token = auth.tenant_access_token;
    if (!token || typeof token !== 'string') throw new Error('飞书未返回有效 tenant_access_token');
    const created: string[] = [];
    const createDocument = async (title: string, content: string): Promise<string> => {
      const response = await request('/docx/v1/documents', token, {
        title: title.slice(0, 200), ...(process.env.FEISHU_FOLDER_TOKEN ? { folder_token: process.env.FEISHU_FOLDER_TOKEN } : {}),
      });
      const documentId = response.data?.document?.document_id;
      if (!documentId || !/^[A-Za-z0-9_-]+$/.test(documentId)) throw new Error('飞书创建文档后未返回有效文档 ID');
      const url = `https://feishu.cn/docx/${documentId}`;
      created.push(url);
      const chunks = reportTextChunks(content);
      for (let offset = 0; offset < chunks.length; offset += 40) {
        const clientToken = randomUUID();
        await request(`/docx/v1/documents/${documentId}/blocks/${documentId}/children?document_revision_id=-1&client_token=${clientToken}`, token, {
          index: -1, children: chunks.slice(offset, offset + 40).map((chunk) => ({ block_type: 2, text: { elements: [{ text_run: { content: chunk } }] } })),
        });
      }
      const readback = await request(`/docx/v1/documents/${documentId}/raw_content`, token);
      const actual = readback.data?.content;
      // Feishu may insert paragraph newlines; comparing compact text still detects missing/reordered content.
      const compact = (value: string) => value.replace(/\s/g, '');
      if (typeof actual !== 'string' || !compact(actual).includes(compact(chunks.join('\n')))) throw new Error(`飞书文档读回校验不一致：${url}`);
      return url;
    };
    try {
      const reportUrl = await createDocument(`QA 报告 · ${run.config.name}`, markdownReport(run));
      const casesUrl = await createDocument(`QA 用例 · ${run.config.name}`, markdownCases(run));
      return { reportUrl, casesUrl };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`${message}${created.length ? ` 已创建但可能未完整写入的文档：${created.join('、')}。请检查这些文档后再重试，以免重复创建。` : ''}`);
    }
  };
}

export const publishFeishu = createFeishuPublisher();
