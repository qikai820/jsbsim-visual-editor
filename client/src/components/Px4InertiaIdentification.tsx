import { invoke } from '@tauri-apps/api/core';
import { useState } from 'react';
import { getLanguage, uiText } from '../i18n';

type AxisEstimate = {
  axis: 'roll' | 'pitch' | 'yaw';
  value: number | null;
  status: 'estimated' | 'too_few_windows' | 'low_excitation' | 'holdout_failed';
  fit_windows: number;
  holdout_windows: number;
  holdout_rmse_rad_s2: number | null;
  holdout_r2: number | null;
};

type InertiaResult = {
  source: string;
  thrust_coefficient_n_per_krpm2: number | null;
  airframe: number | null;
  hil: boolean | null;
  axes: AxisEstimate[];
};

function ResultTable({ result }: { result: InertiaResult }) {
  const calibrated = result.thrust_coefficient_n_per_krpm2 !== null;
  const axes = { roll: uiText('滚转', 'Roll'), pitch: uiText('俯仰', 'Pitch'), yaw: uiText('偏航', 'Yaw') };
  const parameters = { roll: 'Ixx', pitch: 'Iyy', yaw: 'Izz' };
  const status = {
    estimated: uiText('留出验证通过', 'Holdout passed'),
    too_few_windows: uiText('有效窗口不足', 'Too few valid windows'),
    low_excitation: uiText('双向激励不足', 'Insufficient bidirectional excitation'),
    holdout_failed: uiText('留出验证未通过', 'Holdout failed'),
  };
  return <section className="px4-identification-card" aria-label={uiText('惯量估计结果', 'Inertia estimation results')}>
    <h3>{calibrated ? uiText('惯量估计结果', 'Inertia estimates') : uiText('控制效能结果', 'Control effectiveness results')}</h3>
    <p>{result.source}{result.airframe !== null && <> · {uiText('机架', 'Airframe')} {result.airframe}</>}
      {result.hil && <> · HIL</>}</p>
    <div className="px4-identification-table-scroll">
      <table>
        <thead><tr>
          <th scope="col">{uiText('轴', 'Axis')}</th>
          <th scope="col">{calibrated ? uiText('惯量（kg·m²）', 'Inertia (kg·m²)') : uiText('效能（rad/s² / 单位指令）', 'Effectiveness (rad/s² per unit command)')}</th>
          <th scope="col">{uiText('拟合 / 留出窗口', 'Fit / holdout windows')}</th>
          <th scope="col">{uiText('留出 RMSE（rad/s²）', 'Holdout RMSE (rad/s²)')}</th>
          <th scope="col">{uiText('留出 R²', 'Holdout R²')}</th>
          <th scope="col">{uiText('状态', 'Status')}</th>
        </tr></thead>
        <tbody>{result.axes.map(axis => <tr key={axis.axis}>
          <th scope="row">{axes[axis.axis]}{calibrated && <> · {parameters[axis.axis]}</>}</th>
          <td>{axis.value?.toPrecision(4) ?? '—'}</td>
          <td>{axis.fit_windows} / {axis.holdout_windows}</td>
          <td>{axis.holdout_rmse_rad_s2?.toFixed(3) ?? '—'}</td>
          <td>{axis.holdout_r2?.toFixed(2) ?? '—'}</td>
          <td>{status[axis.status]}</td>
        </tr>)}</tbody>
      </table>
    </div>
  </section>;
}

export default function Px4InertiaIdentification() {
  const [method, setMethod] = useState<'rpm' | 'command'>('rpm');
  const [address, setAddress] = useState('');
  const [coefficient, setCoefficient] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [neutral, setNeutral] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<InertiaResult | null>(null);
  const [error, setError] = useState('');
  const calibrated = method === 'rpm';
  const thrustCoefficient = Number(coefficient);
  const startSeconds = start === '' ? null : Number(start);
  const endSeconds = end === '' ? null : Number(end);
  const validRange = (startSeconds === null || (Number.isFinite(startSeconds) && startSeconds >= 0))
    && (endSeconds === null || (Number.isFinite(endSeconds) && endSeconds > (startSeconds ?? 0)));
  const ready = validRange && (!calibrated || (Number.isFinite(thrustCoefficient) && thrustCoefficient > 0 && neutral));

  const clear = () => {
    setResult(null);
    setError('');
  };
  const identify = async (source: string | null) => {
    if (!ready || running) return;
    setRunning(true);
    setError('');
    try {
      const estimate = await invoke<InertiaResult | null>('identify_flight_inertia', {
        address: source,
        thrustCoefficient: calibrated ? thrustCoefficient : null,
        startSeconds,
        endSeconds,
        language: getLanguage(),
      });
      if (estimate) setResult(estimate);
    } catch (err) {
      setResult(null);
      setError(String(err));
    } finally {
      setRunning(false);
    }
  };

  return <>
    <form className="px4-identification-card" onSubmit={event => {
      event.preventDefault();
      if (address.trim()) void identify(address.trim());
    }} aria-busy={running}>
      <h3>{uiText('惯量估计', 'Inertia estimation')}</h3>
      <div className="px4-identification-inputs">
        <label>{uiText('估算依据', 'Estimation source')}
          <select value={method} disabled={running} onChange={event => {
            setMethod(event.target.value === 'command' ? 'command' : 'rpm');
            clear();
          }}>
            <option value="rpm">{uiText('ESC 实测转速 · 滚转和俯仰惯量', 'Measured ESC RPM · roll and pitch inertia')}</option>
            <option value="command">{uiText('力矩指令 · 三轴控制效能', 'Torque commands · three-axis effectiveness')}</option>
          </select>
        </label>
        {calibrated && <label>{uiText('单组共轴桨推力系数（N/krpm²）', 'Coaxial group thrust coefficient (N/krpm²)')}
          <input type="number" min="0" step="any" value={coefficient} disabled={running}
            onChange={event => { setCoefficient(event.target.value); clear(); }} />
        </label>}
      </div>
      {calibrated ? <>
        <p>{uiText(
          '使用 MorphQuad2 实飞日志和四组有效 ESC 转速。标定系数应对应同一转速反馈，按单组推力 T = k × (RPM / 1000)² 计算。',
          'Use a MorphQuad2 flight log with valid RPM from all four ESC groups. Use a coefficient calibrated against the same RPM signal, with group thrust T = k × (RPM / 1000)².',
        )}</p>
        <label className="px4-identification-check">
          <input type="checkbox" checked={neutral} disabled={running}
            onChange={event => { setNeutral(event.target.checked); clear(); }} />
          {uiText('已确认飞行中云台随中位指令保持中位', 'Confirmed the gimbals physically track neutral commands in flight')}
        </label>
      </> : <p>{uiText(
        '计算单位归一化力矩指令引起的角加速度。可用于只有指令的日志及 HIL 日志。',
        'Estimate angular acceleration per unit of normalized torque command. Supports command-only and HIL logs.',
      )}</p>}
      <details className="px4-identification-range">
        <summary>{uiText('按日志时间选段（可选）', 'Select a time range (optional)')}</summary>
        <div className="px4-identification-inputs">
          <label>{uiText('起始时间（s）', 'Start time (s)')}
            <input type="number" min="0" step="any" value={start} disabled={running} aria-invalid={!validRange}
              placeholder="0" onChange={event => { setStart(event.target.value); clear(); }} />
          </label>
          <label>{uiText('结束时间（s）', 'End time (s)')}
            <input type="number" min="0" step="any" value={end} disabled={running} aria-invalid={!validRange}
              placeholder={uiText('日志结束', 'End of log')} onChange={event => { setEnd(event.target.value); clear(); }} />
          </label>
        </div>
        <p>{validRange ? uiText('时间从 ULog 起点计算。', 'Times are relative to the start of the ULog.')
          : uiText('请填写非负秒数，结束时间须晚于起始时间。', 'Enter nonnegative times with the end after the start.')}</p>
      </details>
      <div className="px4-identification-inputs">
        <label>{uiText('Flight Review 日志地址', 'Flight Review log URL')}
          <input type="url" placeholder="https://review.example/plot_app?log=…" value={address}
            onChange={event => { setAddress(event.target.value); clear(); }} disabled={running} />
        </label>
        <button className="px4-primary" type="submit" disabled={running || !ready || !address.trim()}>
          {uiText('估算', 'Estimate')}
        </button>
        <button type="button" disabled={running || !ready} onClick={() => void identify(null)}>
          {uiText('打开本地 ULog', 'Open local ULog')}
        </button>
      </div>
      {running && <p role="status">{uiText('正在读取日志并验证估计结果…', 'Reading the log and validating estimates…')}</p>}
    </form>
    {error && <div className="px4-notice error" role="alert">{error}</div>}
    {result && <ResultTable result={result} />}
  </>;
}
