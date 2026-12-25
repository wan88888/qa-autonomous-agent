import { spawn } from 'node:child_process';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { RunnerContext, TestCase } from '../../src/shared/types.js';
import { mobileEnvironment } from '../settings.js';
import { parseIosDevices } from '../devices.js';
import { ruleMobilePlan, validateMobileFlow } from '../integrations/mobile-plan.js';

interface CommandResult { code: number | null; output: string }
export function executeCommand(binary: string, args: string[], options: { signal: AbortSignal; timeoutMs: number; cwd?: string }): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    if (options.signal.aborted) { reject(new Error('执行已取消')); return; }
    const child = spawn(binary, args, { shell: false, cwd: options.cwd, env: mobileEnvironment(), stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    let output = '';
    let interruption: string | undefined;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const terminate = (message: string) => {
      if (interruption) return;
      interruption = message;
      const kill = (signal: NodeJS.Signals) => {
        try {
          if (child.pid && process.platform !== 'win32') process.kill(-child.pid, signal);
          else child.kill(signal);
        } catch { /* Child already exited. */ }
      };
      kill('SIGTERM');
      killTimer = setTimeout(() => kill('SIGKILL'), 1500);
    };
    const onAbort = () => terminate('执行已取消');
    options.signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => terminate('超过执行时间预算'), Math.max(1, options.timeoutMs));
    const cleanup = () => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      options.signal.removeEventListener('abort', onAbort);
    };
    const collect = (chunk: Buffer) => {
      if (output.length < 2_000_000) output += chunk.toString('utf8').slice(0, 2_000_000 - output.length);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.once('error', (error) => { cleanup(); reject(error); });
    child.once('close', (code) => {
      cleanup();
      if (interruption) reject(Object.assign(new Error(interruption), { output }));
      else resolve({ code, output });
    });
    if (options.signal.aborted) onAbort();
  });
}

export function authorizedAndroidDevices(output: string): string[] {
  return output.split(/\r?\n/).flatMap((line) => {
    const match = line.trim().match(/^([A-Za-z0-9_.:\-]+)\s+device(?:\s|$)/);
    return match ? [match[1]] : [];
  });
}

export function inspectJunit(xml: string): { executed: number; failures: boolean; skipped: boolean } {
  if (xml.length > 2_000_000 || !/<testsuite(?:\s|>)/.test(xml) || !/<\/testsuites?>\s*$/.test(xml.trim())) throw new Error('Maestro 未生成有效 JUnit 结果，不能判定通过');
  return {
    executed: (xml.match(/<testcase(?:\s|>)/g) || []).length,
    failures: /<(?:failure|error)(?:\s|\/?>)/.test(xml) || /\b(?:failures|errors)\s*=\s*["'][1-9]\d*["']/.test(xml),
    skipped: /<skipped(?:\s|\/?>)/.test(xml) || /\bskipped\s*=\s*["'][1-9]\d*["']/.test(xml),
  };
}

export async function runAndroid(ctx: RunnerContext): Promise<void> { return runMobile(ctx); }
export async function runIOS(ctx: RunnerContext): Promise<void> { return runMobile(ctx); }
export async function runMobile(ctx: RunnerContext): Promise<void> {
  const { run, signal, artifactsDir } = ctx;
  const platform = run.config.target === 'ios' ? 'iOS' : 'Android';
  const start = Date.now();
  const deadline = start + run.config.maxDurationSeconds * 1000;
  const remaining = () => Math.max(1, deadline - Date.now());
  const artifactUrl = (name: string) => `/artifacts/${encodeURIComponent(run.id)}/${name.split('/').map(encodeURIComponent).join('/')}`;
  const addArtifacts = async () => {
    const files: string[] = [];
    const visit = async (dir: string, prefix = ''): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (files.length >= 500) break;
        const relative = `${prefix}${entry.name}`;
        if (entry.isDirectory()) await visit(path.join(dir, entry.name), `${relative}/`);
        else if (entry.isFile()) files.push(artifactUrl(relative));
      }
    };
    await visit(artifactsDir);
    ctx.update({ artifacts: [...new Set([...run.artifacts, ...files])] });
  };
  let technicalCase: TestCase | undefined;
  await mkdir(artifactsDir, { recursive: true });
  try {
    if (signal.aborted) throw new Error('执行已取消');
    const plan = run.config.mobilePlan || ruleMobilePlan({ appId: run.config.appId || '', requirements: run.config.requirements, target: run.config.target === 'ios' ? 'ios' : 'android' });
    const validated = validateMobileFlow(run.config.mobileFlow || plan.flow, run.config.appId!, run.config.maxSteps);
    await writeFile(path.join(artifactsDir, 'mobile-flow.yaml'), validated.flow, 'utf8');
    technicalCase = {
      id: 'maestro-flow', title: validated.assertionCount ? 'Maestro 显式流程与断言检查' : `${platform} 启动 / 操作冒烟检查`,
      precondition: platform === 'iOS' ? '已启动 Xcode iOS 模拟器，已安装目标 App。' : 'ADB 中状态为 device 的已授权 Android 设备，已安装目标 App。',
      steps: [`连接 ${platform} 设备并启动 ${run.config.appId}`, `执行审核后的 ${validated.commandCount} 条 Maestro 指令`],
      expected: validated.assertionCount ? `Flow 中 ${validated.assertionCount} 条显式 UI 断言成功。` : 'Maestro 成功执行技术操作；不代表业务需求已验证。',
      actual: '尚未执行', status: 'pending', evidence: [artifactUrl('mobile-flow.yaml')],
    };
    ctx.update({ cases: [...plan.cases, technicalCase], planner: plan.source });
    ctx.log(`校验通过：${validated.commandCount} 条受限指令，${validated.assertionCount} 条显式断言。需求用例仍待验证。`);
    let devices: string[];
    if (run.config.target === 'ios') {
      const result=await executeCommand('xcrun',['simctl','list','devices','booted','--json'],{signal,timeoutMs:Math.min(10000,remaining())});
      await writeFile(path.join(artifactsDir,'ios-devices.json'),result.output,'utf8');
      if(result.code!==0) throw new Error('无法访问 Xcode 模拟器，请安装并选择完整 Xcode');
      devices=parseIosDevices(result.output).filter(d=>d.state==='Booted').map(d=>d.id);
    } else {
      const adb = await executeCommand(process.env.ADB_BIN || 'adb', ['devices'], { signal, timeoutMs: Math.min(10_000, remaining()) });
      await writeFile(path.join(artifactsDir, 'adb-devices.log'), adb.output, 'utf8');
      if (adb.code !== 0) throw new Error('ADB 无法列出设备，请检查 Android platform-tools');
      devices=authorizedAndroidDevices(adb.output);
    }
    const requested = run.config.deviceId?.trim();
    if (requested && !devices.includes(requested)) throw new Error(`指定的 ${platform} 设备未就绪；Android 需授权 USB 调试，iOS 需已启动模拟器`);
    if (!requested && devices.length !== 1) throw new Error(devices.length ? `检测到多个 ${platform} 设备，请选择 deviceId 后执行` : `没有可用的 ${platform} 设备；未执行测试`);
    const device = requested || devices[0];
    ctx.log(`在设备 ${device} 上运行 Maestro（${run.config.maxDurationSeconds} 秒预算）。`);
    const command = await executeCommand(process.env.MAESTRO_BIN || 'maestro', [
      '--device', device, 'test', '--format', 'junit', '--output', path.join(artifactsDir, 'maestro-report.xml'),
      '--debug-output', path.join(artifactsDir, 'maestro-debug'), '--test-output-dir', path.join(artifactsDir, 'maestro-debug'),
      path.join(artifactsDir, 'mobile-flow.yaml'),
    ], { signal, timeoutMs: remaining(), cwd: artifactsDir });
    await writeFile(path.join(artifactsDir, 'maestro.log'), command.output, 'utf8');
    technicalCase.evidence.push(artifactUrl('maestro.log'));
    let summary: ReturnType<typeof inspectJunit>;
    try { summary = inspectJunit(await readFile(path.join(artifactsDir, 'maestro-report.xml'), 'utf8')); }
    catch { throw new Error(`Maestro 退出码 ${command.code ?? '未知'}，未取得有效执行报告；不能判定通过，请查看 maestro.log`); }
    technicalCase.evidence.push(artifactUrl('maestro-report.xml'));
    if (summary.executed < 1 || summary.skipped) throw new Error('Maestro 未执行有效用例或跳过了用例；不能判定通过');
    const passed = command.code === 0 && !summary.failures;
    technicalCase.status = passed ? 'passed' : 'failed';
    technicalCase.actual = passed ? `JUnit 记录 ${summary.executed} 条用例成功；仅覆盖所提供 Flow，需求草案未据此验证。` : `Maestro 退出码 ${command.code}，流程单次执行失败；需要复现和人工定位。`;
    if (!passed) ctx.update({ issues: [...run.issues, {
      id: 'maestro-failure', title: `${platform} Maestro 流程执行失败`, type: 'assertion', severity: 'medium', status: 'suspected',
      expected: technicalCase.expected, actual: technicalCase.actual, url: run.config.appId || '', steps: technicalCase.steps,
      evidence: technicalCase.evidence, occurrences: 1, verification: '单次 Maestro/JUnit 失败证据，尚未独立复现；不宣称已确认业务缺陷。',
    }] });
    ctx.update({ status: passed ? 'completed' : 'failed', cases: [...plan.cases, technicalCase], steps: [...run.steps, {
      id: 'maestro-flow', action: 'mobile', description: `Maestro 流程（${validated.commandCount} 条指令）`, status: passed ? 'passed' : 'failed',
      durationMs: Date.now() - start, timestamp: new Date().toISOString(),
    }], finishedAt: new Date().toISOString() });
    ctx.log(passed ? 'Maestro 流程完成；业务需求草案仍待补充和验证。' : 'Maestro 流程失败，已保存日志和 JUnit 证据。', passed ? 'info' : 'warn');
  } catch (error) {
    const message = signal.aborted && signal.reason instanceof Error ? signal.reason.message : error instanceof Error ? error.message : String(error);
    if (error && typeof error === 'object' && 'output' in error) await writeFile(path.join(artifactsDir, 'maestro.log'), String(error.output), 'utf8');
    const cancelled = run.status === 'cancelled';
    if (technicalCase) { technicalCase.status = 'blocked'; technicalCase.actual = message; }
    ctx.update({ status: cancelled ? 'cancelled' : 'blocked', error: message, finishedAt: new Date().toISOString(),
      cases: run.cases.map((item) => item.id === technicalCase?.id ? technicalCase : { ...item, status: 'blocked' as const, actual: `尚未验证：${message}` }),
      issues: cancelled ? run.issues : [...run.issues, { id: `${run.config.target}-environment`, title: `${platform} 执行受阻`, type: 'environment', severity: 'medium', status: 'blocked',
        expected: `有效受限 Flow、可用 Maestro 与 ${platform} 测试设备。`, actual: message, url: run.config.appId || '', steps: [],
        evidence: [artifactUrl('mobile-flow.yaml')], occurrences: 1, verification: '环境或配置阻塞；未判定应用缺陷。' }],
    });
    ctx.log(message, cancelled ? 'warn' : 'error');
  } finally { await addArtifacts(); }
}
