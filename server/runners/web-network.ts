import type { WebTrace } from '../web-trace.js';
import type { WebSandbox } from '../web-sandbox.js';
import { lookup } from 'node:dns/promises';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import type { BrowserContext } from 'playwright';
import {
  isDemoUrl,
  isPrivateAddress,
  trustedOrigin,
  validateRequestUrl,
  validateTargetUrl,
} from '../policy.js';
import { isRiskyAction, type Observation } from './web-helpers.js';

interface ProxyResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}
export interface NetworkPolicy {
  target: URL;
  address: string;
  family: number;
}

export async function prepareNetworkPolicy(raw: string): Promise<NetworkPolicy> {
  const target = await validateTargetUrl(raw);
  const hostname = target.hostname.replace(/^\[|\]$/g, '');
  const entries = isIP(hostname)
    ? [{ address: hostname, family: isIP(hostname) }]
    : await lookup(hostname, { all: true });
  if (!entries.length) throw new Error('目标域名未解析到地址');
  if (
    !isDemoUrl(target) &&
    !trustedOrigin(target) &&
    entries.some((entry) => isPrivateAddress(entry.address))
  )
    throw new Error('安全策略阻止 DNS 解析到私网 / 保留地址');
  // Revalidate after resolving and pin this address for every connection. This
  // avoids a later Chromium DNS lookup or redirects changing network scope.
  await validateRequestUrl(raw, raw);
  return { target, ...entries[0] };
}

export function fetchPinned(
  url: URL,
  policy: NetworkPolicy,
  headers: Record<string, string>,
  signal: AbortSignal,
  method = 'GET',
  body?: Buffer,
): Promise<ProxyResponse> {
  return new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(
      url,
      {
        method,
        signal,
        timeout: 10_000,
        headers: { ...headers, host: url.host, 'accept-encoding': 'identity' },
        // Do not use HTTP_PROXY/HTTPS_PROXY or resolve the target again.
        lookup: (_hostname, options, callback) =>
          options.all
            ? callback(null, [{ address: policy.address, family: policy.family }])
            : callback(null, policy.address, policy.family),
      },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 12 * 1024 * 1024) request.destroy(new Error('资源超过 12 MiB 安全上限'));
          else chunks.push(chunk);
        });
        response.on('error', reject);
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 502,
            headers: response.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    request.on('timeout', () => request.destroy(new Error('目标网络请求超时（10 秒）')));
    request.on('error', reject);
    request.end(body);
  });
}

export async function installNetworkPolicy(
  context: BrowserContext,
  policy: NetworkPolicy,
  signal: AbortSignal,
  onBlocked: (observation: Observation) => void,
  sandbox?: WebSandbox,
  trace?: () => WebTrace | undefined,
): Promise<void> {
  const isolation = sandbox ? { 'x-qa-isolation': sandbox.key } : undefined;
  if (sandbox && isolation) {
    const probe = new URL(sandbox.probe, policy.target);
    if (probe.origin !== policy.target.origin) throw Error('隔离探测超出项目范围');
    const response = await fetchPinned(probe, policy, isolation, signal, 'HEAD');
    if (response.headers['x-qa-isolation'] !== sandbox.key) throw Error('站点未确认隔离环境，取消执行');
  }
  let requestCount = 0;
  let inFlight = 0;
  await context.routeWebSocket('**/*', (socket) => {
    onBlocked({
      type: 'environment',
      url: socket.url(),
      message: '安全策略阻止 WebSocket 连接',
      detail: 'websocket',
      blocked: true,
    });
    socket.close();
  });
  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = request.url();
    let acquired = false;
    try {
      if (++requestCount > 250 || inFlight >= 24) throw new Error('安全策略阻止超出单路径请求预算的资源');
      inFlight++;
      acquired = true;
      await validateRequestUrl(url, policy.target.href);
      const parsed = new URL(url);
      const method = request.method();
      const write = !['GET', 'HEAD'].includes(method);
      const allowed =
        sandbox &&
        isolation &&
        !parsed.search &&
        ['xhr', 'fetch'].includes(request.resourceType()) &&
        sandbox.writes.includes(method + ' ' + parsed.pathname);
      if (write && !allowed) throw new Error('安全策略阻止 ' + method + ' 写操作');
      if (!write && isRiskyAction(decodeURIComponent(parsed.pathname + (sandbox ? '' : parsed.search))))
        throw new Error('安全策略阻止高风险 URL');
      const headersIn = await request.allHeaders();
      const body = write ? request.postDataBuffer() || undefined : undefined;
      if (
        body &&
        (body.length > 256 * 1024 || !/^application\/json(?:;|$)/i.test(headersIn['content-type'] || ''))
      )
        throw Error('仅支持小型 JSON 写操作');
      if (isolation) Object.assign(headersIn, isolation);
      const response = await fetchPinned(parsed, policy, headersIn, signal, method, body);
      if (write && response.headers['x-qa-isolation'] !== sandbox?.key) throw Error('写操作未确认隔离标识');
      // Route handlers are not a reliable per-hop redirect firewall. Never let
      // Chromium follow an uninspected HTTP redirect, including same-origin ones.
      if (response.status >= 300 && response.status < 400 && response.status !== 304)
        throw new Error(
          `安全策略阻止 HTTP ${response.status} 重定向 → ${response.headers.location ?? '未提供地址'}`,
        );
      if (/attachment/i.test(String(response.headers['content-disposition'] ?? '')))
        throw new Error('安全策略阻止文件下载');
      if (
        request.isNavigationRequest() &&
        response.headers['content-type'] &&
        !/^(text\/|application\/(?:xhtml\+xml|json|xml))/i.test(String(response.headers['content-type']))
      )
        throw new Error('安全策略阻止非页面导航 / 下载');
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(response.headers)) {
        if (value !== undefined && !['transfer-encoding', 'connection', 'content-length'].includes(name))
          headers[name] = Array.isArray(value) ? value.join('\n') : value;
      }
      await trace?.()?.delay(request);
      await route.fulfill({
        status: response.status,
        headers,
        body: request.method() === 'HEAD' ? Buffer.alloc(0) : response.body,
      });
    } catch (error) {
      if (!signal.aborted)
        onBlocked({
          type: 'environment',
          url,
          message: error instanceof Error ? error.message : String(error),
          detail: request.resourceType(),
          blocked: true,
        });
      await route.abort('blockedbyclient').catch(() => undefined);
    } finally {
      if (acquired) inFlight--;
    }
  });
}
