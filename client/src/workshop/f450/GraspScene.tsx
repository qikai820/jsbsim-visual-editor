import { createPortal } from 'react-dom';
import type { Workspace } from '../workspace';
import { useLayoutEffect, useEffect, useMemo, useState } from 'react';
import { additions } from '../additions';
import { label as partLabel } from '../construction';
import { assembly, model, presets, partsKey, trialKey, type Preset } from './assembly';
import { decodeFlight, flights, isFlight, loadFlight, ramps, sampleFlight, stages, type FlightLog } from './flight';
import { Stage, views, type View } from './Stage';
import './grasp.css';

export function label(p: Preset) {
  const { mountX, grams } = model.cases[p];
  return (mountX ? '前移 ' + mountX * 1000 + ' mm' : '中心挂载') + ' · ' + (grams ? grams + ' g' : '空载');
}

function exportAssembly(preset: Preset, ramp: number, workshop?: Workspace) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify(assembly(preset, ramp, workshop?.members.items), null, 2)], {
      type: 'application/json',
    }),
  );
  a.download = 'F450_PX4.assembly.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}

type TraceData = Pick<FlightLog, 'frames' | 'ground'>;
function Trace({ log, t }: { log: TraceData; t: number }) {
  const paths = useMemo(
    () =>
      [3, 16].map(k =>
        log.frames
          .filter((_, i) => i % 3 === 0)
          .map(f => {
            const value = k === 3 ? log.ground - f[k] : f[k];
            return ((f[0] * 240) / 64).toFixed(2) + ',' + (62 - value * (k === 3 ? 17 : 222)).toFixed(2);
          })
          .join(' '),
      ),
    [log],
  );
  return (
    <div className="f-trace">
      <div>
        相对高度 <span>箱底离台</span>
      </div>
      <svg viewBox="0 0 240 68" aria-label="相对高度和箱底离台间隙随仿真时间变化">
        {[11, 28, 45, 62].map(y => (
          <path d={'M0 ' + y + 'h240'} stroke="#33475b" key={y} />
        ))}
        {paths.map((p, i) => (
          <polyline points={p} fill="none" stroke={i ? '#ffb55b' : '#62e1cc'} strokeWidth="1.6" key={i} />
        ))}
        <path d={'M' + (t * 240) / 64 + ' 0v66'} stroke="white" />
      </svg>
      <small>
        0 – 3.6 m <span>0 – 250 mm</span>
      </small>
    </div>
  );
}

export function Gauges({
  state,
  current,
  time,
  mode,
}: {
  state: ReturnType<typeof sampleFlight>;
  current: TraceData;
  time: number;
  mode: string;
}) {
  return (
    <>
      <h3>
        飞行状态 <em>{mode}</em>
      </h3>
      <dl>
        {[
          ['相对高度', state.height.toFixed(3), 'm'],
          ['横滚', state.roll.toFixed(2), '°'],
          ['俯仰', state.pitch.toFixed(2), '°'],
          ['纵向重心 X', (state.cgX * 1000).toFixed(1), 'mm'],
        ].map(([name, value, unit]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>
              {value} <small>{unit}</small>
            </dd>
          </div>
        ))}
      </dl>
      <h3>夹爪与载荷</h3>
      <dl>
        {[
          ['伸臂行程', (1000 * state.joints[0]).toFixed(1), 'mm'],
          [
            '前 / 后指',
            state.joints
              .slice(1)
              .map(v => (1000 * v).toFixed(1))
              .join(' / '),
            'mm',
          ],
          ['箱底离台', (1000 * state.gap).toFixed(1), 'mm'],
          ['双指夹力', state.grip.toFixed(2), 'N'],
          ['箱体下拉力', state.load.toFixed(2), 'N'],
          ['台面支承力', state.support.toFixed(2), 'N'],
        ].map(([name, value, unit]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>
              {value} <small>{unit}</small>
            </dd>
          </div>
        ))}
      </dl>
      <Trace log={current} t={time} />
      <h3>
        电机 <em>RPM</em>
      </h3>
      <div className="f-motors">
        {state.rpm.map((r, i) => (
          <span key={i}>
            M{i + 1} <b>{Math.round(r)}</b>
          </span>
        ))}
      </div>
    </>
  );
}

type Props = {
  workshop?: Workspace;
  initialRamp?: number;
  playback?: boolean;
  onClose?: () => void;
  initial?: Preset;
  recording?: FlightLog;
  onStart?: (preset: Preset, ramp: number) => void;
};
export default function GraspScene({
  workshop,
  initialRamp,
  playback = false,
  onClose,
  initial = 'front500',
  recording,
  onStart,
}: Props) {
  const [preset, select] = useState<Preset>(initial);
  const [, refreshMembers] = useState(0);
  useEffect(() => {
    if (!workshop) return;
    const update = () => refreshMembers(n => n + 1);
    window.addEventListener('workshop.f450.parts', update);
    return () => window.removeEventListener('workshop.f450.parts', update);
  }, [workshop]);
  const [replay, setReplay] = useState(playback),
    [ramp, setRamp] = useState(
      recording?.grasp.lift_seconds ?? initialRamp ?? (isFlight(initial) ? ramps[initial] : 0.6),
    );
  const [joints, setJoints] = useState([0.105, 0, 0]);
  const [log, setLog] = useState<FlightLog>(),
    [error, setError] = useState('');
  const [local, setLocal] = useState<FlightLog | undefined>(recording);
  const [time, seek] = useState(0),
    [playing, play] = useState(playback),
    [speed, setSpeed] = useState(1);
  const [view, camera] = useState<View>(replay ? '自动跟拍' : '机体');
  const imported = local?.case === preset && local.grasp.lift_seconds === ramp ? local : undefined;
  const current = replay ? (imported ?? (log?.case === preset ? log : undefined)) : undefined;
  const duration = current ? current.frames[current.frames.length - 1][0] : 0;
  const state = useMemo(() => current && sampleFlight(current, time), [current, time]);
  const events = useMemo(() => (current ? stages(current) : []), [current]);
  const index = events.filter(([start]) => time >= start).length - 1;
  const station = state
    ? !model.cases[preset].grams
      ? '空载对照'
      : state.held
        ? '带载离台'
        : state.fingers >= 2
          ? '双指接触'
          : state.support > 0.01
            ? '台面支承'
            : state.gap > 0.001
              ? '自由下落'
              : '接触过渡'
    : '';
  const recorded = !!imported || (isFlight(preset) && ramp === ramps[preset]);
  const inspect = !replay;
  function changeMode(next: boolean) {
    setError('');
    if (next) workshop?.members.leave();
    setReplay(next);
    play(next);
    seek(0);
    camera(next ? '自动跟拍' : '机体');
  }
  async function openLog(file: File) {
    try {
      if (file.size > 2 * 1024 * 1024) throw Error();
      const flight = decodeFlight(await file.text());
      setLocal(flight);
      select(flight.case);
      setRamp(flight.grasp.lift_seconds);
      changeMode(true);
    } catch {
      setError('请导入本机试验生成的 F450_PX4.replay.json，模型和记录必须完整匹配。');
    }
  }
  useEffect(() => {
    if (!replay || imported || !isFlight(preset)) return;
    let active = true;
    setError('');
    loadFlight(preset).then(
      l => {
        if (active) setLog(l);
      },
      e => {
        if (active) setError(String(e));
      },
    );
    return () => {
      active = false;
    };
  }, [replay, preset, imported]);
  useEffect(() => {
    if (!playing || !duration) return;
    let id = 0,
      last = performance.now();
    const tick = (now: number) => {
      const delta = Math.min((now - last) / 1000, 0.2) * speed;
      last = now;
      seek(t => Math.min(duration, t + delta));
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [playing, duration, speed]);
  useEffect(() => {
    if (duration && time >= duration) play(false);
  }, [duration, time]);
  useEffect(() => {
    const exit = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && workshop && replay && !document.querySelector('dialog[open]')) {
        e.preventDefault();
        changeMode(false);
      } else if (e.key === 'Escape' && onClose) {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    const hide = (e: MessageEvent) => {
      if (e.source === parent && e.data?.type === 'workshop.hide') play(false);
    };
    window.addEventListener('keydown', exit, true);
    window.addEventListener('message', hide);
    return () => {
      window.removeEventListener('keydown', exit, true);
      window.removeEventListener('message', hide);
    };
  }, [onClose, replay, workshop]);

  const el = (id: string) => document.getElementById(id)!;
  useLayoutEffect(() => {
    if (!workshop) return;
    const { demo, setView, selectBottom } = workshop;
    demo(replay ? 'return' : 'replay', !replay && !recorded);
    el('play').onclick = () => changeMode(!replay);
    el('reset').onclick = () => {
      workshop.members.load();
      try {
        localStorage.removeItem(partsKey);
      } catch {
        // Reset still works when persistent storage is unavailable.
      }
      select('front500');
      setRamp(0.6);
      setJoints([0.105, 0, 0]);
      changeMode(false);
      setView('work');
      selectBottom(0);
    };
    el('exportMapping').onclick = () => exportAssembly(preset, ramp, workshop);
    el('review').onclick = () => {
      play(false);
      const fields = [
        ['机体', '质量', model.kg + ' kg'],
        ...additions(workshop.members.items).map(({ item, pose }) => [
          '机身坐标',
          partLabel(item) + (item.kind === 'catalog' ? ' · ' + item.ref.model : ''),
          pose.position.map(v => +v.toFixed(2)).join(' / ') + ' mm',
        ]),
        ['自装', '新增质量', (workshop.members.kg * 1000).toFixed(2) + ' g'],
        ['挂点', 'X', model.cases[preset].mountX * 1000 + ' mm'],
        ['挂点', 'Z', model.mount[2] * 1000 + ' mm'],
        ['试验', '载荷', model.cases[preset].grams + ' g'],
        ['试验', '回收指令时长', ramp + ' s'],
        ['仿真', '步长', model.dt * 1000 + ' ms'],
      ];
      el('syncRows').replaceChildren(
        ...fields.map(fields => {
          const row = document.createElement('tr');
          fields.forEach(value => {
            row.insertCell().textContent = value;
          });
          return row;
        }),
      );
      (el('mapping') as HTMLDialogElement).showModal();
    };
    el('foot').textContent = label(preset) + '　·　回收时长 ' + ramp + ' s　·　关节检查';
    try {
      localStorage.setItem(trialKey, JSON.stringify({ preset, ramp }));
    } catch {
      /* Session only. */
    }
  }, [workshop, preset, ramp, recorded, replay]);
  const stage = (
    <Stage
      members={inspect ? workshop?.members : undefined}
      state={state}
      time={time}
      preset={preset}
      joints={joints}
      view={view}
    />
  );
  const viewButtons = (
    <div className="f-views">
      {(inspect ? (['机体', '自由'] as View[]) : views).map(v => (
        <button key={v} aria-pressed={view === v} onClick={() => camera(v)}>
          {v}
        </button>
      ))}
    </div>
  );
  const bar = (
    <div className="f-bar">
      {onClose && <button onClick={onClose}>← 返回</button>}
      {(!workshop || replay) && (
        <>
          <strong>F450_PX4</strong>
          <span className="f-sub">{inspect ? '装配车间' : 'PX4 SITL　/　闭环抓取回放'}</span>
        </>
      )}
      <select
        aria-label="装配方案"
        value={replay && imported ? 'local' : preset}
        onChange={e => {
          const next = e.target.value as Preset;
          select(next);
          if (isFlight(next)) setRamp(ramps[next]);
          if (replay) {
            setLocal(undefined);
            seek(0);
            play(true);
          }
        }}
      >
        {replay && imported && (
          <option value="local">
            本地 · {label(preset)} · {ramp} s
          </option>
        )}
        {(replay ? flights : presets).map(p => (
          <option key={p} value={p}>
            {label(p)}
            {replay && isFlight(p) ? ' · ' + ramps[p] + ' s' : ''}
          </option>
        ))}
      </select>
      {!recording && (!workshop || replay) && (
        <button
          className={inspect && onStart ? '' : 'f-main'}
          disabled={inspect && !recorded}
          onClick={() => changeMode(!replay)}
        >
          {inspect ? '飞行视景回放' : '查看装配'}
        </button>
      )}
      {inspect && onStart && (
        <button className="f-main" data-testid="f450-start" onClick={() => onStart(preset, ramp)}>
          ▶ 一键启动 PX4 闭环仿真
        </button>
      )}
    </div>
  );
  const sliders = (
    <>
      {model.sliders.map(({ limit, child }, i) => (
        <label key={child}>
          {['伸臂', '前指', '后指'][i]}
          <b>{Math.round(joints[i] * 1000)}</b>
          <input
            type="range"
            min="0"
            max={limit * 1000}
            step="1"
            style={{ '--a': (joints[i] / limit) * 100 + '%' } as React.CSSProperties}
            value={joints[i] * 1000}
            onChange={e => setJoints(joints.map((v, j) => (j === i ? Number(e.target.value) / 1000 : v)))}
          />
        </label>
      ))}
    </>
  );
  const details = (
    <>
      <h3>原生机架与末端</h3>
      <dl>
        <div>
          <dt>机体</dt>
          <dd>{model.kg} kg</dd>
        </div>
        <div>
          <dt>机械臂</dt>
          <dd>
            {Object.values(model.links)
              .reduce((s, l) => s + l.kg, 0)
              .toFixed(2)}{' '}
            kg
          </dd>
        </div>
        <div>
          <dt>挂点 X</dt>
          <dd>{model.cases[preset].mountX * 1000} mm</dd>
        </div>
        <div>
          <dt>挂点 Z</dt>
          <dd>{model.mount[2] * 1000} mm</dd>
        </div>
        <div>
          <dt>桨径</dt>
          <dd>{(model.rotors[0].diameter_m * 1000).toFixed(2)} mm</dd>
        </div>
      </dl>
      {!workshop && (
        <>
          <h3>
            检查关节 <em>mm</em>
          </h3>
          {sliders}
        </>
      )}
      {!!workshop?.members.items.length && (
        <p>
          自装 {workshop.members.items.length} 件，共 {(workshop.members.kg * 1000).toFixed(2)} g。随装配 JSON
          保存。原生闭环试验和既有回放仅使用标准机架与挂载方案。
        </p>
      )}
      <h3>PX4 闭环试验</h3>
      <label>
        回收指令时长{' '}
        <select value={ramp} onChange={e => setRamp(+e.target.value)}>
          {model.ramps.map(v => (
            <option key={v} value={v}>
              {v} s
            </option>
          ))}
        </select>
      </label>
      {onStart && (
        <p>启动后自动进入飞行视景。由本机 PX4 SITL 执行起飞、悬停抓取、释放和返航降落。关节滑块仅检查行程。</p>
      )}
      <button className={onStart ? '' : 'f-main'} onClick={() => exportAssembly(preset, ramp, workshop)}>
        导出仿真装配 JSON
      </button>
      <input
        hidden
        id="f450-log"
        type="file"
        accept=".json"
        onChange={e => {
          const file = e.target.files?.[0];
          if (file) void openLog(file);
          e.target.value = '';
        }}
      />
      <button style={{ marginTop: 8 }} onClick={() => document.getElementById('f450-log')?.click()}>
        导入本地飞行记录
      </button>
      {error && <p role="alert">{error}</p>}
      {!onStart && <p>导出挂点、载荷和回收时长，供本机 SITL 使用。关节滑块仅用于检查行程。</p>}
      {!recorded && !onStart && (
        <p>此组合暂无回放。可导入试验记录，或选居中 100 / 250 / 500 g、前移 500 g 的预设时长。</p>
      )}
    </>
  );
  if (workshop && inspect)
    return (
      <>
        <div className="f450-assembly" data-source="assembly">
          {stage}
        </div>
        {createPortal(
          <>
            <div className="crumb">F450_PX4　/　装配方案</div>
            {bar}
          </>,
          el('part'),
        )}
        {createPortal(<div className="f450-properties">{details}</div>, el('details'))}
        {createPortal(viewButtons, el('views'))}
        {createPortal(
          <>
            <div className="f450-joints">{sliders}</div>
            <button hidden id="f450-home" onClick={() => setJoints([0.105, 0, 0])} />
          </>,
          el('lower'),
        )}
      </>
    );
  const studio = (
    <div
      className="f450-studio"
      role="dialog"
      aria-label="F450_PX4 装配与飞行"
      data-source={replay ? 'px4' : 'assembly'}
    >
      {bar}
      <div className="f-main-area">
        <div className="f-canvas">
          {stage}
          {viewButtons}
          {state && (
            <div className="f-status">
              <i /> {events[index]?.[1]}　/　{station}
            </div>
          )}
          {replay && !state && <div className="f-status">{error || '读取飞行记录…'}</div>}
          <div className="f-caption">
            {view === '自由'
              ? '拖动旋转 · 滚轮缩放 · 右键平移'
              : inspect
                ? '关节检查 · 静态预览'
                : 'JSBSim + Bullet　/　MCAP 500 Hz · 视景采样 50 Hz'}
          </div>
        </div>
        <div className="f-data">
          {state && current ? (
            <Gauges
              state={state}
              current={current}
              time={time}
              mode={
                time >= current.px4.stop
                  ? '已上锁'
                  : time >= current.px4.auto
                    ? 'AUTO LAND'
                    : time >= current.px4.arm
                      ? 'OFFBOARD'
                      : '待机'
              }
            />
          ) : (
            inspect && <>{details}</>
          )}
        </div>
      </div>
      {current && (
        <div className="f-transport">
          <div className="f-row">
            <button
              className="f-main"
              onClick={() => {
                if (time >= duration) seek(0);
                play(!playing);
              }}
            >
              {playing ? '暂停' : time >= duration ? '重播' : '播放'}
            </button>
            <output>
              {time.toFixed(2)} / {duration.toFixed(2)} s
            </output>
            <input
              aria-label="回放时间"
              type="range"
              value={time}
              min={0}
              step=".002"
              max={duration}
              onChange={e => {
                play(false);
                seek(+e.target.value);
              }}
            />
            <select aria-label="回放速度" value={speed} onChange={e => setSpeed(+e.target.value)}>
              {[0.1, 0.25, 0.5, 1, 2, 4].map(s => (
                <option key={s} value={s}>
                  {s}×
                </option>
              ))}
            </select>
          </div>
          <div className="f-steps">
            {events.map(([t, name], i) => (
              <button key={name} aria-pressed={index === i} onClick={() => seek(t)}>
                {name}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
  return workshop ? createPortal(studio, document.body) : studio;
}
