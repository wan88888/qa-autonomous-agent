import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import type { Project } from '../src/shared/regression.js';
import { trustedOrigin } from './policy.js';
import { loadAuthState } from './auth.js';

const schema = z.object({
  origin: z.string(),
  probe: z.string().regex(/^\/[a-zA-Z0-9_./-]+$/),
  writes: z.array(z.string().regex(/^(POST|PUT|PATCH|DELETE) \/[a-zA-Z0-9_./-]+$/)),
  identities: z.record(
    z.string(),
    z.union([
      z.object({ loginPath: z.string(), password: z.string().min(1) }),
      z.object({ profile: z.uuid() }),
    ]),
  ),
});
// Optional, operator-provisioned loopback sandboxes only. No API accepts a policy or credentials.
function config(project: Project) {
  if (!z.uuid().safeParse(project.id).success) return;
  const file = resolve(process.env.QA_DATA_DIR || '.data', 'web-sandboxes', project.id + '.json');
  if (!existsSync(file)) return;
  if (statSync(file).mode & 0o077) throw Error('隔离配置权限应为 0600');
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw Error('无法读取本机隔离配置');
  }
  const value = schema.safeParse(raw);
  if (!value.success) throw Error('本机隔离配置无效');
  const url = new URL(project.url);
  if (url.hostname !== '127.0.0.1' || !trustedOrigin(url) || url.origin !== value.data.origin) return;
  return value.data;
}
export function sandboxNames(project: Project) {
  try {
    return Object.keys(config(project)?.identities || {});
  } catch {
    return [];
  }
}
export function sandboxFor(project: Project, name?: string) {
  if (!name) return;
  const spec = config(project);
  if (!spec || !Object.hasOwn(spec.identities, name)) throw Error('本机隔离身份不可用，请检查项目地址和配置');
  const identity = spec.identities[name];
  return {
    key: randomUUID(),
    probe: spec.probe,
    writes: spec.writes,
    state: 'profile' in identity ? loadAuthState(identity.profile, project.url) : undefined,
    login:
      'password' in identity
        ? { url: spec.origin + identity.loginPath, password: identity.password }
        : undefined,
  };
}
export type WebSandbox = NonNullable<ReturnType<typeof sandboxFor>>;
