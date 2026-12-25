import { z } from 'zod';
const mobilePlanSchema = z.object({
  title: z.string().min(1).max(300),
  source: z.enum(['rules', 'llm']),
  flow: z.string().max(24000),
  notes: z.array(z.string().max(2000)).max(30),
  cases: z.array(z.object({
    id: z.string().min(1).max(100), title: z.string().min(1).max(300),
    precondition: z.string().max(2000), steps: z.array(z.string().max(2000)).min(1).max(30),
    expected: z.string().max(2000),
  }).transform(item => ({...item, actual: '需求测试草案，尚未执行或验证。', status: 'pending' as const, evidence: [] as string[]}))).max(20),
});
export const runSchema = z.object({
  name: z.string().trim().min(1).max(120),
  target: z.enum(['web', 'android', 'ios']),
  url: z.string().max(2048).optional(),
  authProfileId: z.string().uuid().optional(),
  appId: z.string().max(180).optional(),
  deviceId: z.string().regex(/^[a-zA-Z0-9_.:-]{1,160}$/).optional().or(z.literal('')),
  requirements: z.string().max(12000).default(''),
  maxSteps: z.number().int().min(1).max(100).default(20),
  maxDurationSeconds: z.number().int().min(10).max(1800).default(120),
  mobileFlow: z.string().max(24000).optional(),
  mobilePlan: mobilePlanSchema.optional(),
}).superRefine((data, ctx) => {
  if (data.target === 'web' && !data.url) ctx.addIssue({code:'custom',message:'Web 任务需要测试地址',path:['url']});
  if (data.target !== 'web' && !/^[A-Za-z][\w-]*(\.[A-Za-z][\w-]*)+$/.test(data.appId || '')) ctx.addIssue({code:'custom',message:'移动端任务需要有效 App ID / Bundle ID，例如 com.example.app',path:['appId']});
  if (data.target !== 'web' && !data.mobileFlow?.trim()) ctx.addIssue({code:'custom',message:'请先生成并检查移动端测试 Flow',path:['mobileFlow']});
});
