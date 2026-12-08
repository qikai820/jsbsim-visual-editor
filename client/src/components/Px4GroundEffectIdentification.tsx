import { invoke } from '@tauri-apps/api/core';
import { useState } from 'react';
import { getLanguage, uiText } from '../i18n';

type Method = 'commands' | 'rpm';
type FlightBand = { band: number; windows: number; factor: number; start_s: number; end_s: number };
type FlightEvidence = {
  source: string;
  error: string | null;
  selected_windows: number;
  reference_windows: number;
  bins: FlightBand[];
};
type GroundEffectReport = {
  settings: { method: Method };
  flights: FlightEvidence[];
  bands: { lower: number; upper: number; flights: number; windows: number; median: number | null; min: number | null; max: number | null }[];
  holdout_rmse_neutral: number | null;
  holdout_rmse_fitted: number | null;
  thrust_factor: [number, number][] | null;
};

const format = (n: number | null, digits = 3) => n === null ? '—' : n.toFixed(digits);
const bandLabel = (band: GroundEffectReport['bands'][number]) => `${band.lower}–${band.upper}`;

function GroundEffectResults({ report }: { report: GroundEffectReport }) {
  const [copyStatus, setCopyStatus] = useState('');
  const rpm = report.settings.method === 'rpm';
  const usable = report.flights.filter(flight => flight.bins.length > 0).length;
  const table = report.thrust_factor;
  const copyTable = async () => {
    if (!table) return;
    try {
      await navigator.clipboard.writeText(table.map(([height, factor]) => `${height}\t${factor.toFixed(4)}`).join('\n'));
      setCopyStatus(uiText('已复制两列表格。', 'Copied the two-column table.'));
    } catch {
      setCopyStatus(uiText('剪贴板不可用，可选中下方表格复制。', 'Clipboard unavailable. Select and copy the table below.'));
    }
  };
  return <section className="px4-identification-card" aria-label={uiText('地效辨识结果', 'Ground-effect results')}>
    <h3>{rpm ? uiText('实测地效估计', 'Measured ground-effect estimate') : uiText('近地推力效能粗估', 'Approximate near-ground thrust effectiveness')}</h3>
    <p>{uiText('有近地与参考窗口配对的架次', 'Flights with paired near-ground and reference windows')} {usable} / {report.flights.length}</p>
    <div className="px4-identification-table-scroll">
      <table>
        <thead><tr>
          <th scope="col">{rpm ? 'h/R' : uiText('相对起降地面段高度 Δz（m）', 'Rise above landed reference Δz (m)')}</th>
          <th scope="col">{uiText('倍率中位数', 'Median factor')}</th>
          <th scope="col">{uiText('架次间范围', 'Range across flights')}</th>
          <th scope="col">{uiText('架次 / 窗口', 'Flights / windows')}</th>
        </tr></thead>
        <tbody>{report.bands.map(band => <tr key={band.lower}>
          <th scope="row">{bandLabel(band)}</th><td>{format(band.median)}</td>
          <td>{band.min === null ? '—' : `${format(band.min)}–${format(band.max)}`}</td>
          <td>{band.flights} / {band.windows}</td>
        </tr>)}</tbody>
      </table>
    </div>
    {report.holdout_rmse_neutral !== null && <p>{uiText('留一架次 RMSE（平坦倍率 / 拟合）', 'Leave-one-flight-out RMSE (unity / fitted)')}{' '}
      {format(report.holdout_rmse_neutral)} / {format(report.holdout_rmse_fitted)}</p>}
    {table ? <>
      <header><h3>THRUST_FACTOR</h3><button type="button" onClick={() => void copyTable()}>{uiText('复制推力修正表', 'Copy thrust factor table')}</button></header>
      {copyStatus && <p role="status">{copyStatus}</p>}
      <pre className="px4-identification-factor-preview">{table.map(([height, factor]) => `${height}\t${factor.toFixed(4)}`).join('\n')}</pre>
      <p>{uiText('该曲线表示整机有效推力修正，适用于同一桨组构型。', 'This curve represents effective vehicle-level thrust correction for the tested rotor configuration.')}</p>
    </> : <p role="status">{rpm ? uiText('数据覆盖或留出验证不足，本次没有生成可复制的地效表。', 'Coverage or holdout validation was insufficient to generate a thrust factor table.')
      : uiText('相对高度和指令倍率仅用于比较实飞片段。生成 h/R 表需要测距支持的高度和四组实测转速。', 'Use the relative-altitude command estimates to compare flight segments. An h/R table requires range-backed height and RPM from the four groups.')}</p>}
    <details>
      <summary>{uiText('查看各架次的样本与时间', 'View flight windows and timing')}</summary>
      <div className="px4-identification-table-scroll">
        <table>
          <thead><tr><th scope="col">{uiText('日志', 'Log')}</th><th scope="col">{uiText('窗口 / 参考', 'Windows / reference')}</th>
            <th scope="col">{uiText('配对结果（首末窗口，日志秒数）', 'Paired results (first–last window, log seconds)')}</th></tr></thead>
          <tbody>{report.flights.map((flight, index) => <tr key={`${flight.source}-${index}`}>
            <th scope="row">{flight.source}</th>
            <td>{flight.error ? '—' : `${flight.selected_windows} / ${flight.reference_windows}`}</td>
            <td>{flight.error ?? (flight.bins.length ? flight.bins.map(bin => <div key={bin.band}>
              {bandLabel(report.bands[bin.band])} · {format(bin.factor)} × · {bin.windows} · {format(bin.start_s, 1)}–{format(bin.end_s, 1)} s
            </div>) : uiText('有效配对窗口不足', 'Too few paired windows'))}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </details>
  </section>;
}

export default function Px4GroundEffectIdentification() {
  const [method, setMethod] = useState<Method>('commands');
  const [sources, setSources] = useState('');
  const [radius, setRadius] = useState('0.1905');
  const [offset, setOffset] = useState('');
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<GroundEffectReport | null>(null);
  const [error, setError] = useState('');
  const addresses = sources.split('\n').map(line => line.trim()).filter(Boolean);
  const rpm = method === 'rpm';
  const ready = !rpm || (Number.isFinite(Number(radius)) && Number(radius) > 0
    && offset !== '' && Number.isFinite(Number(offset)));
  const clear = () => { setReport(null); setError(''); };
  const identify = async (urls: string[]) => {
    if (!ready || running) return;
    setRunning(true);
    setError('');
    try {
      const result = await invoke<GroundEffectReport | null>('identify_flight_ground_effect', {
        addresses: urls,
        settings: { method, rotorRadiusM: rpm ? Number(radius) : null, hubOffsetM: rpm ? Number(offset) : null },
        language: getLanguage(),
      });
      if (result) setReport(result);
    } catch (err) {
      setReport(null);
      setError(String(err));
    } finally {
      setRunning(false);
    }
  };
  return <>
    <form className="px4-identification-card" aria-busy={running} onSubmit={event => {
      event.preventDefault();
      if (addresses.length) void identify(addresses);
    }}>
      <h3>{uiText('MorphQuad2 地效辨识', 'MorphQuad2 ground-effect identification')}</h3>
      <div className="px4-identification-inputs">
        <label>{uiText('估算依据', 'Estimation source')}
          <select value={method} disabled={running} onChange={event => {
            setMethod(event.target.value === 'rpm' ? 'rpm' : 'commands'); clear();
          }}>
            <option value="commands">{uiText('指令与相对高度 · 粗估', 'Commands and relative altitude · approximate')}</option>
            <option value="rpm">{uiText('实测转速与测距 · h/R 表', 'Measured RPM and range · h/R table')}</option>
          </select>
        </label>
        {rpm && <>
          <label>{uiText('桨半径（m）', 'Rotor radius (m)')}
            <input type="number" min="0" step="any" value={radius} disabled={running}
              onChange={event => { setRadius(event.target.value); clear(); }} />
          </label>
          <label>{uiText('桨毂相对测高参考点偏移（m，向上为正）', 'Hub offset from height reference (m, positive upward)')}
            <input type="number" step="any" value={offset} disabled={running}
              onChange={event => { setOffset(event.target.value); clear(); }} />
          </label>
        </>}
      </div>
      <p>{rpm ? uiText(
        '使用带有效离地测距与四组 ESC 转速的低速实飞日志。选择云台实际保持中位的片段所在架次。',
        'Use low-speed flight logs with valid range-backed height and all four ESC RPM signals. Select flights where the gimbals physically track neutral.',
      ) : uiText(
        '用近地比力和电机指令估算相对倍率，逐架次与同次起降过程中的参考窗口配对。仅分析实飞 ULog。',
        'Compare measured specific force with the motor-command model and match reference windows within each takeoff or landing. Flight ULogs only.',
      )}</p>
      <label className="px4-identification-log-list">{uiText('Flight Review 实飞日志地址（每行一条）', 'Flight Review flight-log URLs (one per line)')}
        <textarea rows={3} value={sources} disabled={running} onChange={event => { setSources(event.target.value); clear(); }}
          placeholder="https://review.example/plot_app?log=…" />
      </label>
      <div className="px4-identification-actions">
        <button type="submit" className="px4-primary" disabled={running || !ready || addresses.length === 0}>
          {uiText('批量估算', 'Estimate batch')}
        </button>
        <button type="button" disabled={running || !ready} onClick={() => void identify([])}>
          {uiText('选择本地 ULog（可多选）', 'Select local ULogs (multiple)')}
        </button>
      </div>
      {running && <p role="status">{uiText('正在核对各架次并估算地效…', 'Checking flights and estimating ground effect…')}</p>}
    </form>
    {error && <div className="px4-notice error" role="alert">{error}</div>}
    {report && <GroundEffectResults key={method + sources + radius + offset} report={report} />}
  </>;
}
