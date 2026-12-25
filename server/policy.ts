import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export function isPrivateAddress(address: string): boolean {
  const ip = address.toLowerCase().replace(/^\[|\]$/g, '');
  if (ip.includes(':')) {
    if (ip.startsWith('::ffff:')) {
      const tail = ip.slice(7);
      if (tail.includes('.')) return isPrivateAddress(tail);
      const parts = tail.split(':');
      if (parts.length === 2) {
        const n = parseInt(parts[0], 16) * 65536 + parseInt(parts[1], 16);
        return isPrivateAddress(`${(n >>> 24) & 255}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`);
      }
      return true;
    }
    // Accept only global unicast IPv6. Block transition mechanisms and documentation space.
    return !/^[23][0-9a-f]{3}:/.test(ip) || ip.startsWith('2001:db8:') || ip.startsWith('2001:0:') || ip.startsWith('2002:');
  }
  if (isIP(ip) !== 4) return true;
  const [a, b] = ip.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || b === 0 || b === 2)) ||
    (a === 100 && b >= 64 && b <= 127) || (a === 198 && [18, 19, 51].includes(b)) || (a === 203 && b === 0);
}
export const demoOrigin = () => `http://127.0.0.1:${process.env.PORT || '4310'}`;
export function isDemoUrl(url: URL): boolean {
  return url.origin === demoOrigin() && (url.pathname === '/demo' || url.pathname.startsWith('/demo/'));
}
export function trustedOrigin(url: URL): boolean {
  return (process.env.QA_ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean).includes(url.origin);
}
export async function validateTargetUrl(raw: string): Promise<URL> {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('请输入完整的 http:// 或 https:// 测试地址'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('仅支持不含账号密码的 HTTP(S) 地址');
  if (isDemoUrl(url) || trustedOrigin(url)) return url;
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')) throw new Error('内网目标需通过 QA_ALLOWED_ORIGINS 显式配置');
  let addresses;
  try { addresses = await lookup(hostname, { all: true }); } catch { throw new Error('测试域名无法解析，请检查 URL 与网络'); }
  if (!addresses.length || addresses.some(entry => isPrivateAddress(entry.address))) throw new Error('默认阻止内网和保留地址；测试内网应用请配置 QA_ALLOWED_ORIGINS');
  return url;
}
export async function validateRequestUrl(raw: string, target: string): Promise<void> {
  const request = new URL(raw);
  const root = new URL(target);
  if (request.origin !== root.origin) throw new Error('超出本轮测试的同源范围');
  if (isDemoUrl(root) && !isDemoUrl(request)) throw new Error('演示任务仅允许访问 /demo 路径');
  await validateTargetUrl(raw);
}
