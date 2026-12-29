import { useEffect, useState } from 'react';
import { uiText as tr } from '../i18n';
import { useEditorInstanceControl } from '../sim/useEditorInstanceControl';
import {
  getLocalSimulator, getSimulatorNetworkTarget, runJve, simGetStatus, simInstanceSnapshot,
  type JveRunResult, type SimInstanceSummary,
} from '../utils/tauriApi';
import type { Project } from './state';

type RunTarget = { id: string; model: string; simulator: string };
// Reopening the manager should retain controls without changing the user's
// saved instance bindings. The backend verifies the target on every action.
const targets = new Map<string, RunTarget>();

type Props = {
  project: Project;
  run: (task: () => Promise<void>) => Promise<void>;
};

export function ProjectRuntime({ project, run }: Props) {
  const { active, path } = project;
  const key = JSON.stringify([path, active]);
  const [owner, setOwner] = useState<RunTarget | undefined>(() => targets.get(key));
  const { commands, run: command } = useEditorInstanceControl();
  const [result, setResult] = useState<JveRunResult>();
  const [slot, setSlot] = useState(() => {
    const id = owner?.id ?? /_(\d\d)$/.exec(active)?.[1] ?? Object.keys(project.instances).find(i => project.instances[i].model === active);
    return id && Number(id) >= 2 && Number(id) <= 32 ? id : '02';
  });
  const [local, setLocal] = useState<boolean>();
  const [frame, setFrame] = useState<SimInstanceSummary | null>(null);
  const [progress, setProgress] = useState('');
  const id = local ? '01' : slot;
  const saved = !!path?.toLowerCase().endsWith('.jve');
  useEffect(() => {
    let open = true;
    getLocalSimulator().then(status => { if (open) setLocal(!!status?.active); }).catch(() => {});
    return () => { open = false; };
  }, []);
  useEffect(() => {
    if (!owner) return;
    let open = true;
    const check = async () => {
      const now = await simInstanceSnapshot(owner.id).catch(() => null);
      if (open) setFrame(now?.model === owner.model && (now.age_ms ?? Infinity) < 3000 ? now : null);
    };
    void check();
    const timer = window.setInterval(check, 500);
    return () => { open = false; window.clearInterval(timer); };
  }, [owner]);

  const launch = async (publish: boolean) => {
    if (!path) return;
    const host = publish ? await getSimulatorNetworkTarget() : null;
    if (publish) {
      if (!host || local === undefined || (host === '127.0.0.1') !== local)
        throw Error(tr('请先连接仿真机或开启本机仿真。', 'Connect a simulator or enable local simulation first.'));
      const status = await simGetStatus(id);
      const current = await simInstanceSnapshot(id);
      if (!status.connected || (current?.state && !['stopped','failed','fault'].includes(current.state)))
        throw Error(tr('目标未连接或实例已占用。', 'Target disconnected or instance occupied.'));
      if (!confirm(tr(
        '将已保存的 {0} 发布到 {1}。独立 MuJoCo 会启动空闲实例 {2}，其他模型发布后请在实例面板配置接口。是否继续？',
        'Publish saved {0} to {1}? Standalone MuJoCo will start on idle instance {2}. Configure other models in the instance panel.',
        active, host, id,
      ))) return;
    }
    setResult(undefined);
    setProgress(publish ? tr('正在试跑、发布并回读文件…', 'Testing and verifying uploaded files…') : tr('正在本机试跑…', 'Running local trial…'));
    try {
      const next = await runJve(path, active, host);
      setResult(next);
      if (!host || !next.compiled) return;
      const binding = { simulator: host, model: next.model, id };
      setFrame(null);
      targets.set(key, binding);
      setOwner(binding);
      setProgress(tr('正在等待实例 {0} 回传状态…', 'Waiting for instance {0}…', id));
      await command({ id, model: next.model, modelDefaults: true, expectedJve: binding }, 'start');
    } finally {
      setProgress('');
    }
  };
  const report = result?.report;
  const control = (action: 'stop'|'pause'|'resume') => {
    if (owner) void run(async () => {
      if (await command({ ...owner, expectedJve: owner }, action) && action === 'stop') {
        targets.delete(key);
        setFrame(null);
        setOwner(undefined);
      }
    });
  };
  const live = frame?.state === 'running' || frame?.state === 'paused';
  return <section className="jve-runtime">
    <h4>{tr('运行已保存的工程', 'Run saved project')}</h4>
    <small>{tr('使用磁盘中的当前机型。修改后请先保存，试跑期间关闭模型外部接口。', 'Uses the active model on disk. Save edits first. External model I/O is disabled for trials.')}</small>
    <div className="jve-row">
      <button disabled={!saved} onClick={() => void run(() => launch(false))}>{tr('PC 试跑 500 步', 'PC trial · 500 steps')}</button>
      {local ? <span>{tr('本机实例 01','PC instance 01')}</span> :
        <select aria-label={tr('板端运行实例','Board instance')} value={slot} disabled={live} onChange={e => setSlot(e.target.value)}>
          {Array.from({length:31}, (_,i) => String(i+2).padStart(2,'0')).map(i =>
            <option key={i} value={i}>{tr('板端实例 {0}','Board instance {0}',i)}</option>)}
        </select>}
      <button className="primary" disabled={!saved || live || local === undefined} onClick={() => void run(() => launch(true))}>
        {tr('发布并运行', 'Publish and run')}
      </button>
      {live && <><button onClick={() => control(frame.state === 'paused' ? 'resume' : 'pause')}>
        {frame.state === 'paused' ? tr('继续','Resume') : tr('暂停','Pause')}
      </button><button onClick={() => control('stop')}>{tr('停止','Stop')}</button></>}
    </div>
    <div role="status">
      {progress && <div>{progress}</div>}
      {report && <div>{result?.compiled ? 'MJCF' : 'JSBSim'} · {report.steps} {tr('步','steps')} · Δt {report.dt * 1000} ms
        {report.mass_kg != null && <> · {report.mass_kg.toFixed(3)} kg · {report.joints} {tr('关节','joints')}</>}</div>}
      {result?.host && <div>{tr('已发布','Published')} · {result.host} · {result.model}
        {!result.compiled && tr('，请在实例面板选择此模型并配置接口。',' — configure model I/O in the instance panel.')}</div>}
      {owner && frame && <div>{owner.simulator} · {owner.id} · {frame.state} · {frame.timestamp?.toFixed(2)} s · {frame.pitch_deg?.toFixed(2)}°</div>}
      {owner && commands[owner.id]?.error && <div role="alert">{commands[owner.id].error}</div>}
    </div>
  </section>;
}
