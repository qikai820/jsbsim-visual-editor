import { useEffect, useRef, useState } from 'react';
import { uiText as tr } from '../i18n';
import { useEditorInstanceControl } from '../sim/useEditorInstanceControl';
import { FLEET_INSTANCE_IDS } from '../utils/fleetModelGroups';
import {
  getSimulatorNetworkTarget, runJve, simGetStatus, simInstanceSnapshot,
  type JveRunResult, type JveGuard, type SimInstanceSummary,
} from '../utils/tauriApi';
import { useJve, type Project } from './state';

type RunTarget = JveGuard & { id: string };
type Mode = 'trial' | 'publish' | 'quick';
type Action = 'stop' | 'pause' | 'resume';

// Project choices are transient. Never write a package model or its generated
// JVE_* alias to the user's fleet configuration.
export function projectSlot(project: Project) {
  const matches = FLEET_INSTANCE_IDS.filter(id => project.instances[id]?.model === project.active);
  const suffix = /_(\d\d)$/.exec(project.active)?.[1];
  if (matches.length) return suffix && matches.includes(suffix) ? suffix : matches[0];
  if (suffix && FLEET_INSTANCE_IDS.includes(suffix) && !project.instances[suffix]) return suffix;
  return FLEET_INSTANCE_IDS.find(id => id !== '01' && !project.instances[id]) ?? '';
}

export function useProjectRuntime(project: Project | undefined, local: boolean) {
  const { active = '', path } = project ?? {};
  const revision = useJve(s => s.sceneRevision);
  const key = JSON.stringify([project?.id, path, active]);
  const preferred = project && projectSlot(project);
  const selection = JSON.stringify([revision, key, preferred]);
  const [choice, choose] = useState<{ selection: string; id: string }>();
  const [targets, setTargets] = useState<Record<string, RunTarget>>({});
  const owner = targets[key];
  const [sample, setSample] = useState<{ owner: RunTarget; frame: SimInstanceSummary }>();
  const frame = owner && sample?.owner === owner ? sample.frame : undefined;
  const live = frame?.state === 'running' || frame?.state === 'paused';
  const id = local ? '01' : owner?.id ?? (choice?.selection === selection ? choice.id : preferred) ?? '';
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState<JveRunResult>();
  const saved = !!path?.toLowerCase().endsWith('.jve');
  const current = useRef(project);
  current.current = project;
  const { commands, run: command } = useEditorInstanceControl(entry => {
    if (current.current === project) setError(typeof entry === 'string' ? entry : entry.detail);
  });
  const busy = !!progress || !!commands[id]?.action;
  const pending = useRef(false);
  const clear = () => { setError(''); setResult(undefined); };
  useEffect(clear, [selection, id]);

  useEffect(() => {
    if (!owner) return;
    let open = true, polling = false;
    const check = async () => {
      if (polling) return;
      polling = true;
      const now = await simInstanceSnapshot(owner.id).catch(() => null);
      polling = false;
      if (!open) return;
      const fresh = now?.instance_id === owner.id && (now.age_ms ?? Infinity) < 3000;
      setSample(fresh && now.model === owner.model ? { owner, frame: now } : undefined);
      if (fresh && (now.model !== owner.model || ['stopped', 'failed', 'fault'].includes(now.state ?? ''))) {
        setTargets(old => {
          if (old[key] !== owner) return old;
          const next = { ...old };
          delete next[key];
          return next;
        });
      }
    };
    void check();
    const timer = window.setInterval(check, 500);
    return () => { open = false; window.clearInterval(timer); };
  }, [owner, key]);

  const launch = async (mode: Mode) => {
    if (pending.current || busy || (mode !== 'trial' && live)) return;
    pending.current = true;
    clear();
    try {
      if (!saved || !path) throw Error(tr('请先保存为 .jve 工程。', 'Save the project as a .jve file first.'));
      setProgress(tr('正在核对运行目标…', 'Checking target…'));
      let host: string | null = null;
      if (mode !== 'trial') {
        if (!id) throw Error(tr('请选择工程运行实例。', 'Choose a project instance.'));
        host = await getSimulatorNetworkTarget();
        const status = host && await simGetStatus(id);
        if (!host || !status || !status.connected) {
          if (mode !== 'quick') throw Error(tr('请先连接仿真机或开启本机仿真。', 'Connect a simulator or enable local simulation first.'));
          host = null;
        } else {
          if ((host === '127.0.0.1') !== local) throw Error(tr('仿真目标已改变，请重新选择。', 'Simulator target changed. Select it again.'));
          const snapshot = await simInstanceSnapshot(id);
          if (snapshot?.state && !['stopped','failed','fault'].includes(snapshot.state))
            throw Error(tr('实例 {0} 已占用，未启动工程。', 'Instance {0} is occupied. Project not started.', id));
          if (!confirm(tr(
            '将磁盘中已保存的 {0} 试跑并发布到 {1}，目标实例 {2}。独立 MuJoCo 将直接启动，其他模型需确认接口。是否继续？',
            'Test and publish saved {0} to {1}, instance {2}? Standalone MuJoCo starts directly. Other models require I/O confirmation.',
            active, host, id,
          ))) return;
        }
      }
      const checkProject = () => {
        if (current.current !== project) throw Error(tr('工程已切换或修改，请重新运行。', 'Project changed. Run again.'));
      };
      checkProject();
      setProgress(host ? tr('正在试跑、发布并回读文件…', 'Testing and verifying uploaded files…') : tr('正在本机试跑…', 'Running local trial…'));
      const next = await runJve(path, active, host);
      checkProject();
      setResult(next);
      if (!host) return;
      if (!next.compiled && mode !== 'quick') return;
      if (!next.compiled && !confirm(tr(
        '已发布 {0}。是否使用模型文件中的原始接口启动 {1} 的实例 {2}？这可能打开串口或网络飞控连接。取消后仅保留发布结果。',
        'Published {0}. Start instance {2} on {1} using the model’s original I/O? This may open serial or network flight-controller connections. Cancel to leave it stopped.',
        active, host, id,
      ))) return;
      const binding = { simulator: host, model: next.model, id };
      setProgress(tr('正在等待实例 {0} 回传状态…', 'Waiting for instance {0}…', id));
      if (await command({ id, model: next.model, modelDefaults: true, expectedJve: binding }, 'start')) {
        setTargets(old => ({ ...old, [key]: binding }));
      }
    } catch (e) {
      if (current.current === project) setError(String(e));
    } finally {
      pending.current = false;
      setProgress('');
    }
  };

  const control = async (action: Action) => {
    if (!owner || busy) return;
    setError('');
    if (await command({ ...owner, expectedJve: owner }, action) && action === 'stop') {
      setTargets(old => {
        const next = { ...old };
        delete next[key];
        return next;
      });
      clear();
    }
  };
  return {
    id, local, saved, busy, live, frame, owner, result, progress, launch, control, clear,
    error,
    setSlot: (slot: string) => { if (!busy && !owner) choose({ selection, id: slot }); },
  };
}

export type ProjectRunner = ReturnType<typeof useProjectRuntime>;

export function ProjectTarget({ runtime }: { runtime: ProjectRunner }) {
  const { id, local, owner, busy, setSlot } = runtime;
  const bindings = useJve(s => s.project?.instances);
  return local ? <span>{tr('本机实例 01','PC instance 01')}</span> :
    <select aria-label={tr('板端运行实例','Board instance')} value={id} disabled={!!owner || busy} onChange={e => setSlot(e.target.value)}>
      {!id && <option value="">{tr('选择实例', 'Select instance')}</option>}
      {FLEET_INSTANCE_IDS.map(i => <option key={i} value={i}>{tr('板端实例 {0}','Board instance {0}',i)}{bindings?.[i] ? ' · ' + bindings[i].model : ''}</option>)}
    </select>;
}

export function ProjectRuntime({ runtime }: { runtime: ProjectRunner }) {
  const { saved, live, busy, owner, frame, result, progress, launch, control, error } = runtime;
  const report = result?.report;
  return <section className="jve-runtime">
    <h4>{tr('运行已保存的工程', 'Run saved project')}</h4>
    <small>{tr('使用磁盘中的当前机型。修改后请先保存，试跑期间关闭模型外部接口。', 'Uses the active model on disk. Save edits first. External model I/O is disabled for trials.')}</small>
    <div className="jve-row">
      <button disabled={!saved || busy} onClick={() => void launch('trial')}>{tr('PC 试跑 500 步', 'PC trial · 500 steps')}</button>
      <ProjectTarget runtime={runtime} />
      <button className="primary" disabled={!saved || live || busy} onClick={() => void launch('publish')}>
        {tr('发布并运行', 'Publish and run')}
      </button>
      {live && <><button disabled={busy} onClick={() => void control(frame?.state === 'paused' ? 'resume' : 'pause')}>
        {frame?.state === 'paused' ? tr('继续','Resume') : tr('暂停','Pause')}
      </button><button disabled={busy} onClick={() => void control('stop')}>{tr('停止','Stop')}</button></>}
    </div>
    <div role="status">
      {progress && <div>{progress}</div>}
      {report && <div>{result?.compiled ? 'MJCF' : 'JSBSim'} · {report.steps} {tr('步','steps')} · Δt {report.dt * 1000} ms
        {report.mass_kg != null && <> · {report.mass_kg.toFixed(3)} kg · {report.joints} {tr('关节','joints')}</>}</div>}
      {result?.host && <div>{tr('已发布','Published')} · {result.host} · {result.model}
        {!result.compiled && !live && tr('，请在实例面板选择此模型并配置接口。',' — configure model I/O in the instance panel.')}</div>}
      {owner && frame && <div>{owner.simulator} · {owner.id} · {frame.state} · {frame.timestamp?.toFixed(2)} s · {frame.pitch_deg?.toFixed(2)}°</div>}
      {error && <div role="alert">{error}</div>}
    </div>
  </section>;
}
