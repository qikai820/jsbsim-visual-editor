import { useEffect, useId, useRef, useState } from 'react';
import {
  rcSourceStartReason, sessionIsActive, startSuppliedTest, stopFlightTest,
  useFlightTestStore, type HoverAxis, type HoverResult,
} from '../../flight-test/session';
import { uiText } from '../../i18n';
import source from '../../../../examples/flight-tests/hover-handling-qualities.xml?raw';

const axes: HoverAxis[] = ['roll', 'pitch', 'yaw'];
const axisLabel = (axis: HoverAxis) => ({
  roll: uiText('横滚', 'Roll'), pitch: uiText('俯仰', 'Pitch'), yaw: uiText('偏航', 'Yaw'),
})[axis];
const stageLabel = (stage: string) => ({
  preparation: uiText('悬停准备', 'Hover preparation'), settle: uiText('等待稳定悬停', 'Waiting for steady hover'), sweep: uiText('扫频', 'Sweep'),
  baseline: uiText('等待阶跃基线稳定', 'Waiting for step baseline'), step: uiText('阶跃', 'Step'),
  brake: uiText('回中', 'Recovery'), analyze: uiText('辨识', 'Identification'), complete: uiText('采集完成', 'Capture complete'),
})[stage] ?? stage;
const issue = (reason?: string) => ({
  insufficientSamples: uiText('有效采样不足', 'Insufficient samples'),
  samplingRate: uiText('姿态频率不足或存在采样断点', 'Attitude samples were too slow or had gaps'),
  sweepCoherence: uiText('相干频段不足', 'Insufficient coherent frequency coverage'),
  phaseCoverage: uiText('相干频段未覆盖所需相位点', 'Coherent range missed the required phase points'),
  stepPlateau: uiText('阶跃末段未达到稳定值', 'Step did not reach a steady value'),
})[reason ?? ''] ?? reason;
const format = (value: number | null | undefined, digits = 0) => value == null || !Number.isFinite(value) ? '—' : value.toFixed(digits);

function StepCurve({ step, axis }: { step: NonNullable<HoverResult['step']>; axis: HoverAxis }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx || !step.curve.length) return;
    const peak = Math.max(step.peak, 0.1);
    ctx.clearRect(0, 0, 240, 44);
    ctx.strokeStyle = '#72849a';
    ctx.beginPath();
    ctx.moveTo(0, 25);
    ctx.lineTo(240, 25);
    ctx.stroke();
    ctx.strokeStyle = '#269caa';
    ctx.lineWidth = 2;
    ctx.beginPath();
    step.curve.forEach(([time, value], i) => {
      const x = time / 1.35 * 238;
      const y = 25 - value / peak * 21;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }, [step]);
  return <canvas ref={canvas} height={44} width={240} role="img" aria-label={uiText('{0}阶跃响应，0 至 1.35 秒', '{0} step response, 0 to 1.35 seconds', axisLabel(axis))} />;
}

export function HoverAssessmentStatus({ selected, running }: { selected: string; running: boolean }) {
  const state = useFlightTestStore();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const pane = useId();
  const { snapshot, context } = state;
  const status = snapshot?.hoverAssessment;
  const applies = status?.instance === Number(selected);
  const active = sessionIsActive(state);
  const isMeasuring = !!status && applies && active;
  const reason = active ? uiText('已有测试正在运行', 'A test is running') :
    Number(selected) !== 1 || context?.instance !== 1 ? uiText('请在视景和工具箱选择主实例 01', 'Select primary instance 01 in the scene and toolbox') :
    !running || !context.link?.alive || !context.link.hilEnabled || !context.bidirectional ? uiText('需要运行中的 JSBSim 和双向 PX4 HIL', 'Running JSBSim and bidirectional PX4 HIL are required') :
    context.disabled ? uiText('其他飞控操作进行中', 'Another PX4 operation is in progress') : rcSourceStartReason(state, source);
  const start = async () => {
    setError('');
    try { await startSuppliedTest(source, false, 'ui'); }
    catch (e) { setError(String(e)); }
  };
  return <div className="scene-hover-hq">
    <button type="button" aria-expanded={open} aria-controls={pane} onClick={() => setOpen(!open)}>
      <b>{uiText('悬停品质', 'Hover HQ')}</b>
      {isMeasuring && <span>{status.axis && `${axisLabel(status.axis)} · `}{Math.round(status.progress * 100)}%</span>}
      {applies && !snapshot?.dryRun && axes.map(axis => {
        const result = status?.results[axis];
        return result && <span className="scene-hover-hq-summary" key={axis}>
          {axisLabel(axis)} {format(result.bandwidthHz, 2)} Hz · {format(result.phaseDelayMs)} ms · {format(result.step?.riseMs)} ms ↑
        </span>;
      })}
    </button>
    {open && <section className="scene-hover-hq-panel" id={pane} aria-label={uiText('悬停飞行品质评估', 'Hover handling qualities assessment')}>
      <header><strong>{uiText('悬停飞行品质评估', 'Hover handling qualities')}</strong><button onClick={() => setOpen(false)} aria-label={uiText('关闭评估面板', 'Close assessment panel')}>×</button></header>
      <p>{uiText('在 PX4 稳定悬停后启动。测试在 ALTCTL 定高模式下依次采集三轴扫频和小幅阶跃，结束后切换为 Hold。', 'Start from a steady PX4 hover. The test switches to ALTCTL, sweeps and steps each axis, then requests Hold.')}</p>
      <div className="scene-hover-hq-actions">{isMeasuring ? <>
        <button disabled={state.stopping || snapshot?.status === 'exiting'} onClick={() => void stopFlightTest()}>{uiText('停止激励', 'Stop excitation')}</button>
        <span>{snapshot?.status === 'exiting' ? uiText('正在确认退出状态', 'Confirming exit state') : `${status.axis ? `${axisLabel(status.axis)} · ` : ''}${stageLabel(status.stage)} · ${status.samples}`}</span>
      </> : <button disabled={!!reason} onClick={() => void start()}>{uiText('开始三轴评估', 'Start three-axis assessment')}</button>}</div>
      {!isMeasuring && reason && <p>{reason}</p>}
      {(error || (applies && snapshot?.status === 'failed')) && <p role="alert">{error || snapshot?.outcome?.reason || snapshot?.exitResult}</p>}
      {applies && !isMeasuring && snapshot?.exitResult && <p>{snapshot.exitResult}</p>}
      {applies && !snapshot?.dryRun && axes.filter(axis => status?.results[axis]).map(axis => {
        const result = status!.results[axis]!;
        const step = result.step;
        return <div className="scene-hover-hq-row" key={axis}>
          <strong>{axisLabel(axis)}</strong>
          <div>{uiText('带宽', 'Bandwidth')} <b>{format(result.bandwidthHz, 2)} Hz</b> · {uiText('相位延迟', 'Phase delay')} <b>{format(result.phaseDelayMs)} ms</b> · γ² {format(result.coherence, 2)} · {uiText('采样', 'Sample rate')} {format(result.sampleHz, 1)} Hz</div>
          {result.maxGapMs !== undefined && <small>{uiText('最大采样间隔', 'Maximum sample gap')} {format(result.maxGapMs)} ms · {uiText('缺帧时长占比', 'Time lost to gaps')} {format(result.missingPct, 2)}%</small>}
          {issue(result.reason) && <small>{issue(result.reason)}</small>}
          {step && <>
            <div>{uiText('上升 10–90%', 'Rise 10–90%')} <b>{format(step.riseMs)} ms</b> · {uiText('稳定 ±5%', 'Settle ±5%')} <b>{format(step.settleMs)} ms</b> · {uiText('超调', 'Overshoot')} <b>{format(step.overshootPct, 1)}%</b> · {uiText('峰值', 'Peak')} {format(step.peak, 2)} {step.unit === 'deg' ? '°' : '°/s'}</div>
            {issue(step.reason) && <small>{issue(step.reason)}</small>}
            <StepCurve step={step} axis={axis} />
          </>}
        </div>;
      })}
    </section>}
  </div>;
}
