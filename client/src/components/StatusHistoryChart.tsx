import { uiText } from '../i18n';
import { useState, type KeyboardEvent, type PointerEvent } from 'react';
import { chartTickLabels, fitChartRange } from '../utils/chartRange';
import { FDM_TIME_UNIT, formatFdmTime, millisecondsToMicroseconds } from '../utils/fdmTime';

export type HistoryTab = 'fdm' | 'cpu' | 'memory' | 'temperature' | 'network' | 'log';
type TemperatureSensor = 'cpuC' | 'ssdC';
export type HistorySelection = { tab: HistoryTab; sensor?: TemperatureSensor };
type Sample = { at: number; value: number | null };
type Series = { name: string; samples: Sample[] };
export type BoardHistory = {
  fdm: { at: number; value: number; peak: number }[];
  cpu: { at: number; values: number[] }[];
  temperature: { at: number; cpuC: number | null; ssdC: number | null }[];
  network: { at: number; name: string; rx: number; tx: number }[];
  resources: { at: number; memory: number | null; bytes: number | null; fresh: boolean }[];
};
const metrics = {
  fdm: { label: 'FDM', get title() { return uiText("FDM 周期耗时", "FDM cycle time-consuming"); }, unit: FDM_TIME_UNIT, digits: 0 },
  cpu: { label: 'CPU', get title() { return uiText("CPU 最高核心占用", "CPU maximum core occupancy"); }, unit: '%', digits: 1 },
  memory: { get label() { return uiText("内存", "Memory"); }, get title() { return uiText("内存占用", "Memory Occupancy"); }, unit: '%', digits: 1 },
  temperature: { get label() { return uiText("温度", "Temperature"); }, get title() { return uiText("硬件温度", "Hardware temperature"); }, unit: '°C', digits: 1 },
  network: { get label() { return uiText("网口", "Ethernet"); }, get title() { return uiText("板端网口收发速率", "Port/port rate"); }, unit: 'KiB/s', digits: 1 },
  log: { get label() { return uiText("日志", "Logs"); }, get title() { return uiText("MCAP 已录制数据", "MMAP recorded data"); }, unit: 'KiB', digits: 1 },
};
const colors = ['#127b75', '#a06c26', '#476db1', '#89669d'];
const networkPorts = ['eth0', 'eth1'] as const;
type NetworkPort = (typeof networkPorts)[number];
const minSpans: Record<HistoryTab, number> = { fdm: 4, cpu: 1, memory: 1, temperature: 1, network: .04, log: .04 };
const statisticColumns = [
  { key: 'max', zh: '最大值', en: 'Maximum', symbol: <><var>x</var><sub>max</sub></> },
  { key: 'min', zh: '最小值', en: 'Minimum', symbol: <><var>x</var><sub>min</sub></> },
  { key: 'mean', zh: '均值', en: 'Mean', symbol: <var>x̄</var> },
] as const;

function readSeries({tab, sensor}: HistorySelection, data: BoardHistory, from: number, now: number, windowStats: boolean, port: NetworkPort) {
  function series<T extends { at: number }>(name: string, values: T[], get: (v: T) => number | null): Series {
    return { name, samples: values.filter(v => v.at >= from && v.at <= now).map(v => ({ at: v.at, value: get(v) })) };
  }

  switch (tab) {
    case 'fdm': {
      const mean = series(windowStats ? '窗口均值' : '周期采样', data.fdm, v => millisecondsToMicroseconds(v.value));
      return windowStats ? [mean, series('窗口峰值', data.fdm, v => millisecondsToMicroseconds(v.peak))] : [mean];
    }
    case 'cpu': return [series('最高核心', data.cpu, v => Math.max(...v.values))];
    case 'memory': return [series('内存占用', data.resources, v => v.memory)];
    case 'log': return [series('累计录制', data.resources, v => v.bytes == null ? null : v.bytes / 1024)];
    case 'temperature': {
      const sensors: TemperatureSensor[] = sensor ? [sensor] : ['cpuC', 'ssdC'];
      return sensors.map(key => series(key === 'cpuC' ? 'CPU' : 'SSD', data.temperature, v => v[key]));
    }
    case 'network': {
      const samples = data.network.filter(s => s.name === port);
      return [
        series(uiText('↓ 接收', '↓ Receive'), samples, v => v.rx / 1024),
        series(uiText('↑ 发送', '↑ Send'), samples, v => v.tx / 1024),
      ];
    }
  }
}

function summarizeSamples(samples: Sample[]) {
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  let count = 0;
  for (const {value} of samples) {
    if (value == null || !Number.isFinite(value)) continue;
    min = Math.min(min, value);
    max = Math.max(max, value);
    sum += value;
    count++;
  }
  return count ? { min, max, mean: sum / count } : null;
}

interface Props {
  selection: HistorySelection; onTab: (tab: HistoryTab) => void; onClose: () => void; onOverview: () => void;
  returnToDetails: boolean; fault?: string | null;
  history: BoardHistory; windowStats: boolean; fresh: boolean; now: number; fdmTimeoutMs: number | null;
}
export default function StatusHistoryChart({ selection, onTab, onClose, onOverview, returnToDetails, fault, history, windowStats, fresh, now, fdmTimeoutMs }: Props) {
  const [seconds, setSeconds] = useState(60);
  const [cursor, setCursor] = useState<number | null>(null);
  const [selectedPort, setSelectedPort] = useState<NetworkPort | null>(null);
  const {tab, sensor} = selection;
  const metric = metrics[tab], from = now - seconds * 1000;
  const title = sensor === 'cpuC' ? uiText('CPU 温度', 'CPU temperature')
    : sensor === 'ssdC' ? uiText('SSD 温度', 'SSD temperature') : metric.title;
  const sampledPort = tab === 'network' && selectedPort == null
    ? networkPorts.find(port => history.network.some(s => s.name === port && s.at >= from && s.at <= now))
    : undefined;
  const networkPort = selectedPort ?? sampledPort ?? networkPorts[0];
  const lineColors = sensor === 'ssdC' ? [colors[1]] : tab === 'network' && networkPort === 'eth1' ? colors.slice(2) : colors;
  const gaps = history.resources.filter((sample, i, all) =>
    !sample.fresh && sample.at >= from && sample.at <= now && (i === 0 || all[i - 1].fresh));
  const lines = readSeries(selection, history, from, now, windowStats, networkPort).map(line => ({
    name: line.name,
    stats: summarizeSamples(line.samples),
    samples: gaps.length ? [...line.samples, ...gaps.map(p => ({at:p.at, value:null}))].sort((a,b) => a.at - b.at) : line.samples,
  }));
  const extrema = lines.flatMap(({stats}) => stats ? [stats.min, stats.max] : []);
  const timeoutUs = tab === 'fdm' && fdmTimeoutMs != null ? millisecondsToMicroseconds(fdmTimeoutMs) : null;
  const range = fitChartRange([...extrema, timeoutUs], {
    minSpan: minSpans[tab],
    limits: tab === 'temperature' ? undefined : [0, tab === 'cpu' || tab === 'memory' ? 100 : Infinity],
    empty: tab === 'fdm' ? { min: 0, max: 1000 } : undefined,
  });
  const time = cursor == null ? now : Math.min(now, Math.max(from, cursor));
  const x = (at: number) => 46 + (at - from) * 356 / (now - from);
  const y = (value: number) => 128 - (value - range.min) * 103 / (range.max - range.min);
  const timeoutY = timeoutUs == null ? null : y(timeoutUs);
  const nearest = (line: Series) => {
    if (cursor == null && !fresh) return null;
    let closest: Sample | undefined;
    for (const p of line.samples) if (!closest || Math.abs(p.at - time) < Math.abs(closest.at - time)) closest = p;
    return closest && Math.abs(closest.at - time) <= 3000 ? closest.value : null;
  };
  const path = (points: Sample[]) => {
    let last: Sample | undefined, d = '';
    for (const p of points) {
      if (p.value == null || !Number.isFinite(p.value)) { last = undefined; continue; }
      const coords = x(p.at).toFixed(1) + ' ' + y(p.value).toFixed(1);
      // Break on reporting gaps and on a new MCAP session's counter reset.
      const join = last && p.at - last.at <= 3000 && !(tab === 'log' && p.value < last.value!);
      d += join ? 'L' + coords : 'M' + coords + 'l0 0';
      last = p;
    }
    return d;
  };
  const inspect = (event: PointerEvent<SVGSVGElement>) => {
    const matrix = event.currentTarget.getScreenCTM();
    if (matrix) {
      const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
      setCursor(from + Math.max(0, Math.min(1, (p.x - 46) / 356)) * (now - from));
    }
  };
  const navigate = (event: KeyboardEvent<SVGSVGElement>) => {
    if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
    event.preventDefault();
    setCursor(event.key === 'End' ? null : event.key === 'Home' ? from :
      Math.max(from, Math.min(now, time + (event.key === 'ArrowLeft' ? -1000 : 1000))));
  };
  const offset = Math.round((time - now) / 1000);
  return <>
    <header className="status-heading">
      <button type="button" className="history-close" autoFocus onClick={onClose}>
        {returnToDetails ? uiText('‹ 返回状态', '‹ Back to Status') : uiText('‹ 关闭曲线', '‹ Close Chart')}
      </button>
      <button type="button" className="history-overview" onClick={onOverview}>{uiText('多曲线总览 ›', 'Multicurve Summary')}</button>
      <strong>{uiText('状态曲线', 'Status Curve')}</strong>
      <small>{fresh ? uiText('实时遥测', 'Real-time telemetry') : uiText('等待更新', 'Waiting for update')}</small>
    </header>
    {fault && <p className="status-fault"><strong>{uiText('故障信息', 'Fault details')}</strong> {fault}</p>}
    <div className="history-tabs" role="group" aria-label={uiText("曲线指标", "Curved indicators")}>
      {(Object.keys(metrics) as HistoryTab[]).map(key => <button type="button" aria-pressed={key === tab} key={key}
        onClick={() => { onTab(key); setCursor(null); }}>{metrics[key].label}</button>)}
    </div>
    <div className={tab === 'network' ? 'history-head history-network-head' : 'history-head'}>
      <b>{title}</b>
      {tab === 'network' && <div className="history-network-ports" role="group" aria-label={uiText('网口选择', 'Network port')}>
        {networkPorts.map(port => <button type="button" key={port} aria-pressed={networkPort === port}
          onClick={() => { setSelectedPort(port); setCursor(null); }}>{port}</button>)}
      </div>}
      <div role="group" aria-label={uiText('时间范围', 'Time frame')}>
        {[30,60,120].map(s => <button type="button" key={s} aria-pressed={seconds === s}
          onClick={() => { setSeconds(s); setCursor(null); }}>{s} s</button>)}
      </div>
    </div>
    <svg className="history-plot" viewBox="0 0 416 157" tabIndex={0} role="slider"
      aria-label={tab === 'network' ? `${title} · ${networkPort}` : title}
      aria-valuemin={-seconds} aria-valuemax={0} aria-valuenow={offset}
      aria-valuetext={lines.map(l => l.name + ' ' + (nearest(l)?.toFixed(metric.digits) ?? '无采样') + ' ' + metric.unit).join('，')}
      onPointerMove={inspect} onPointerDown={inspect} onPointerLeave={() => setCursor(null)} onKeyDown={navigate}>
      <text x="7" y="13">{metric.unit}</text>
      {chartTickLabels(range).map((label, i) => { const row = 128 - i * 103 / 4; return <g key={i}>
        <path d={`M46 ${row}H402`} className="history-grid"/><text x="40" y={row+3} textAnchor="end">{label}</text>
        <text x={46 + i * 89} y="150" textAnchor={i===0?'start':i===4?'end':'middle'}>{i===4?uiText("现在", "Now."):`−${seconds*(4-i)/4} s`}</text></g>; })}
      {lines.map((line, i) => <path key={line.name} d={path(line.samples)} className="history-line" stroke={lineColors[i]}/>)}
      {extrema.length === 0 ? <text x="220" y="77" textAnchor="middle">{uiText("此时段暂无有效采样", "No valid sampling at this time.")}</text> : <>
        <path d={`M${x(time)} 25V128`} className="history-marker"/>
        {lines.map((line,i) => { const v=nearest(line); return v == null ? null : <circle key={line.name} cx={x(time)} cy={y(v)} r="3" fill={lineColors[i]}/>; })}
      </>}
      {timeoutY != null && <>
        <line x1="46" x2="402" y1={timeoutY} y2={timeoutY} className="fdm-timeout-line" />
        <text x="398" y={timeoutY - 5} textAnchor="end" className="fdm-timeout-label">
          {uiText('超时阈值 {0}', 'Timeout threshold {0}', formatFdmTime(fdmTimeoutMs))}
        </text>
      </>}
    </svg>
    <div className="history-readings">
      <b>{offset === 0 ? uiText('现在', 'Now.') : offset+' s'}</b>
      {lines.map((line,i) => <span className="history-reading" key={line.name}>
        <i className="history-series-dot" style={{background:lineColors[i]}}/>{line.name}
        <b>{nearest(line)?.toFixed(metric.digits) ?? '—'} {metric.unit}</b>
      </span>)}
    </div>
    <div className="history-statistics" tabIndex={0} role="region" aria-label={uiText('所选时间范围内的曲线统计', 'Series statistics for the selected time range')}>
      {statisticColumns.map(({key, zh, en, symbol}) => {
        const label = uiText(zh, en);
        return <span className="history-stat" key={key} role="group" title={label} aria-label={label}>
          <span className="history-stat-symbol" aria-hidden="true">{symbol}</span>
          {lines.map(({name, stats}, i) => {
            const value = stats?.[key].toFixed(metric.digits) ?? '—';
            return <span className="history-stat-value" key={name} title={`${name} ${label} ${value} ${metric.unit}`}>
              {lines.length > 1 && <i className="history-series-dot" style={{background:lineColors[i]}}/>}
              <b>{value}</b>
            </span>;
          })}
        </span>;
      })}
    </div>
  </>;
}
