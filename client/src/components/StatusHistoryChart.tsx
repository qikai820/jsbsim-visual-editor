import { uiText } from '../i18n';
import { useState, type KeyboardEvent, type PointerEvent } from 'react';

export type HistoryTab = 'fdm' | 'cpu' | 'memory' | 'temperature' | 'network' | 'log';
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
  fdm: { label: 'FDM', get title() { return uiText("FDM 周期耗时", "FDM cycle time-consuming"); }, unit: 'ms', digits: 3 },
  cpu: { label: 'CPU', get title() { return uiText("CPU 最高核心占用", "CPU maximum core occupancy"); }, unit: '%', digits: 1 },
  memory: { get label() { return uiText("内存", "Memory"); }, get title() { return uiText("内存占用", "Memory Occupancy"); }, unit: '%', digits: 1 },
  temperature: { get label() { return uiText("温度", "Temperature"); }, get title() { return uiText("硬件温度", "Hardware temperature"); }, unit: '°C', digits: 1 },
  network: { get label() { return uiText("网口", "Ethernet"); }, get title() { return uiText("板端网口收发速率", "Port/port rate"); }, unit: 'KiB/s', digits: 1 },
  log: { get label() { return uiText("日志", "Logs"); }, get title() { return uiText("MCAP 已录制数据", "MMAP recorded data"); }, unit: 'KiB', digits: 1 },
};
const colors = ['#127b75', '#a06c26', '#476db1', '#89669d'];

function series<T extends { at: number }>(name: string, values: T[], from: number, get: (v: T) => number | null): Series {
  return { name, samples: values.filter(v => v.at >= from).map(v => ({ at: v.at, value: get(v) })) };
}

function readSeries(tab: HistoryTab, data: BoardHistory, from: number, windowStats: boolean) {
  switch (tab) {
    case 'fdm': {
      const mean = series(windowStats ? '窗口均值' : '周期采样', data.fdm, from, v => v.value);
      return windowStats ? [mean, series('窗口峰值', data.fdm, from, v => v.peak)] : [mean];
    }
    case 'cpu': return [series('最高核心', data.cpu, from, v => Math.max(...v.values))];
    case 'memory': return [series('内存占用', data.resources, from, v => v.memory)];
    case 'log': return [series('累计录制', data.resources, from, v => v.bytes == null ? null : v.bytes / 1024)];
    case 'temperature': return [series('CPU', data.temperature, from, v => v.cpuC), series('SSD', data.temperature, from, v => v.ssdC)];
    case 'network': return ['eth0','eth1'].flatMap(port => {
      const samples = data.network.filter(s => s.name === port);
      return [series(port + ' ↓', samples, from, v => v.rx / 1024), series(port + ' ↑', samples, from, v => v.tx / 1024)];
    });
  }
}

interface Props {
  tab: HistoryTab; onTab: (tab: HistoryTab) => void; onBack: () => void; onOverview: () => void;
  history: BoardHistory; windowStats: boolean; fresh: boolean; now: number;
}
export default function StatusHistoryChart({ tab, onTab, onBack, onOverview, history, windowStats, fresh, now }: Props) {
  const [seconds, setSeconds] = useState(60);
  const [cursor, setCursor] = useState<number | null>(null);
  const metric = metrics[tab], from = now - seconds * 1000;
  const gaps = history.resources.filter((sample, i, all) =>
    !sample.fresh && sample.at >= from && (i === 0 || all[i - 1].fresh));
  const lines = readSeries(tab, history, from, windowStats).map(line => gaps.length ? {
    ...line, samples: [...line.samples, ...gaps.map(p => ({at:p.at, value:null}))].sort((a,b) => a.at - b.at),
  } : line);
  const values = lines.flatMap(line => line.samples.flatMap(p => p.value == null ? [] : [p.value]));
  const low = tab === 'temperature' && values.length ? Math.floor(Math.min(...values) - 1) : 0;
  const high = Math.max(low + (tab === 'fdm' ? .01 : 1), ...values);
  const top = tab === 'temperature' ? Math.ceil(high + 1) : Math.ceil(high * 1.05 * 100) / 100;
  const time = cursor == null ? now : Math.min(now, Math.max(from, cursor));
  const x = (at: number) => 46 + (at - from) * 356 / (now - from);
  const y = (value: number) => 128 - (value - low) * 103 / (top - low);
  const nearest = (line: Series) => {
    if (cursor == null && !fresh) return null;
    let closest: Sample | undefined;
    for (const p of line.samples) if (!closest || Math.abs(p.at - time) < Math.abs(closest.at - time)) closest = p;
    return closest && Math.abs(closest.at - time) <= 3000 ? closest.value : null;
  };
  const path = (points: Sample[]) => {
    let last: Sample | undefined, d = '';
    for (const p of points) {
      if (p.value == null) { last = undefined; continue; }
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
    <header className="status-heading"><button type="button" autoFocus onClick={onBack}>{uiText("‹ 返回状态", "‹ Back to Status")}</button><strong>{uiText("状态曲线", "Status Curve")}</strong><small>{fresh ? uiText("实时遥测", "Real-time telemetry") : uiText("等待更新", "Waiting for update")}</small></header>
    <div className="history-tabs" role="group" aria-label={uiText("曲线指标", "Curved indicators")}>
      {(Object.keys(metrics) as HistoryTab[]).map(key => <button type="button" aria-pressed={key === tab} key={key}
        onClick={() => { onTab(key); setCursor(null); }}>{metrics[key].label}</button>)}
    </div>
    <div className="history-head"><b>{metric.title}</b><div role="group" aria-label={uiText("时间范围", "Time frame")}>
      {[30,60,120].map(s => <button type="button" key={s} aria-pressed={seconds === s}
        onClick={() => { setSeconds(s); setCursor(null); }}>{s} s</button>)}
    </div></div>
    <svg className="history-plot" viewBox="0 0 416 157" tabIndex={0} role="slider" aria-label={metric.title}
      aria-valuemin={-seconds} aria-valuemax={0} aria-valuenow={offset}
      aria-valuetext={lines.map(l => l.name + ' ' + (nearest(l)?.toFixed(metric.digits) ?? '无采样') + ' ' + metric.unit).join('，')}
      onPointerMove={inspect} onPointerDown={inspect} onPointerLeave={() => setCursor(null)} onKeyDown={navigate}>
      <text x="7" y="13">{metric.unit}</text>
      {[0,1,2,3,4].map(i => { const value = low + (top - low) * i / 4; return <g key={i}>
        <path d={`M46 ${y(value)}H402`} className="history-grid"/><text x="40" y={y(value)+3} textAnchor="end">{Number(value.toPrecision(3))}</text>
        <text x={46 + i * 89} y="150" textAnchor={i===0?'start':i===4?'end':'middle'}>{i===4?uiText("现在", "Now."):`−${seconds*(4-i)/4} s`}</text></g>; })}
      {lines.map((line, i) => <path key={line.name} d={path(line.samples)} className="history-line" stroke={colors[i]}/>)}
      {values.length === 0 ? <text x="220" y="77" textAnchor="middle">{uiText("此时段暂无有效采样", "No valid sampling at this time.")}</text> : <>
        <path d={`M${x(time)} 25V128`} className="history-marker"/>
        {lines.map((line,i) => { const v=nearest(line); return v == null ? null : <circle key={line.name} cx={x(time)} cy={y(v)} r="3" fill={colors[i]}/>; })}
      </>}
    </svg>
    <div className="history-readings"><b>{offset === 0 ? uiText("现在", "Now.") : offset+' s'}</b>{lines.map((line,i) =>
      <span key={line.name}><i style={{background:colors[i]}}/>{line.name} <b>{nearest(line)?.toFixed(metric.digits) ?? '—'} {metric.unit}</b></span>)}</div>
    <button type="button" className="history-overview" onClick={onOverview}>{uiText("多曲线总览 ›", "Multicurve Summary")}</button>
  </>;
}
