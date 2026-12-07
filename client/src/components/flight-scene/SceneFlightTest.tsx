import { uiText } from '../../i18n';
import { testTime } from '../../flight-test/scene';
import { openTestToolbox, sessionIsActive, setTestDisplay, startFlightTest, stopFlightTest, testStartReason, testStatusLabels, useFlightTestSession } from '../../flight-test/session';
import { TestProgressMetrics, useTestProgress } from '../FlightTestProgress';
import { SceneIcon } from './SceneInstruments';
import { useSceneTestPanelLayout } from './useSceneTestPanelLayout';
import './sceneFlightTest.css';

function StopTest({ disabled, stopping }: { disabled: boolean; stopping: boolean }) {
  return <button type="button" className="scene-test-stop" disabled={disabled} onClick={() => void stopFlightTest()}>{stopping ? uiText("确认退出中…", "Exiting…") : uiText("■ 终止", "■ Stop")}</button>;
}
export function SceneFlightTestPanel({ hidden, selected, model, onSelectInstance }: {
  hidden: boolean; selected: string; model: string; onSelectInstance: (id: string) => void;
}) {
  const session = useFlightTestSession();
  const progress = useTestProgress(session);
  const expanded = session.display === 'details';
  const { panelRef, summaryRef, style, moveHandle, resizeHandle } = useSceneTestPanelLayout(hidden, expanded);
  if (hidden) return null;
  const { snapshot, workspace, context, starting } = session;
  const active = sessionIsActive(session);
  const { status, actions } = progress;
  const stateLabel = testStatusLabels[status] ?? status;
  const hasRun = !!snapshot?.id && !starting;
  const instance = active ? starting ? session.runInstance : snapshot?.binding?.instance ?? session.runInstance : context?.instance;
  const id = instance === undefined || instance === null ? '' : String(instance).padStart(2, '0');
  const mismatch = !!id && Number(selected) !== Number(id);
  const name = hasRun && active ? snapshot.name : workspace.document.name;
  const dryRun = hasRun ? snapshot.dryRun : false;
  const runWarning = hasRun && active ? snapshot.logs.find(entry => entry.level === 'warning') : undefined;
  const error = session.error || (session.statusError && hasRun
    ? uiText("测试状态暂不可用：{0}", "Test status not available: {0}", session.statusError) : '');
  const hasNotice = !!error || !!runWarning || (mismatch && active);
  const values = snapshot?.values ?? {};
  const attitude = values['test/attitude/active'] === 1 && active && !starting;
  const heading = values['test/heading/active'] === 1 && active && !starting;
  const altitude = values['test/altitude/active'] === 1 && active && !starting;
  const hold = actions.find(action => action.block && ['attitude', 'attitude_delta','heading'].includes(action.block.type))?.block?.p.hold;
  const held = values[heading?'test/heading/held-s':'test/attitude/held-s'];
  const reading = (key: string, digits = 1) => Number.isFinite(values[key]) ? values[key].toFixed(digits) : '—';
  const reason = mismatch ? uiText("工具箱当前选择实例 {0}，请先切换到该实例或在工具箱选择测试实例", "PX4 Toolbox is using instance {0}. Switch to it or select a test instance in the Toolbox.", id) : testStartReason(session);
  const previewReason = testStartReason(session, true);
  const start = (preview: boolean) => { void startFlightTest(preview).catch(() => {}); };
  return <section ref={panelRef} style={style} className="scene-test-panel" data-display={expanded ? 'details' : 'compact'} aria-label={uiText("视景仿真测试", "View Simulation Test")}>
    <div className="scene-test-summary" ref={summaryRef}>
      <header tabIndex={0} title={uiText("拖动或使用方向键移动浮层", "Drag or use arrow keys to move the panel")} {...moveHandle}>
        <SceneIcon name="test" /><span className="scene-test-state" data-state={status} data-notice={hasNotice} role="status">
          {hasNotice ? uiText("{0} · 有提示", "{0} · Notice", stateLabel) : stateLabel}
        </span>
        <button type="button" className="scene-test-quiet" onClick={() => setTestDisplay('hidden')} aria-label={uiText("隐藏仿真测试", "Hide Simulation Test")}>{uiText("隐藏", "Hide")}</button>
      </header>
      <TestProgressMetrics view={progress} compact />
      <footer>
        <button type="button" className="scene-test-quiet" aria-expanded={expanded} onClick={() => setTestDisplay(expanded ? 'compact' : 'details')}>{expanded ? uiText("收起", "Collapse") : uiText("详情", "Details")}<SceneIcon name="chevron" /></button>
        {active ? <StopTest disabled={starting || status === 'exiting'} stopping={status === 'exiting'} /> : <>
          {context ? <><button type="button" disabled={!!previewReason} title={previewReason} onClick={() => start(true)}>{uiText("预演", "Preview")}</button><button type="button" className="scene-test-run" disabled={!!reason} title={reason} onClick={() => start(false)}>{uiText("执行", "Run")}</button></> : <button type="button" className="scene-test-run" onClick={() => openTestToolbox(true)}>{uiText("打开工具箱", "Open Toolbox")}</button>}
        </>}
      </footer>
    </div>
    {expanded && <div className="scene-test-details">
      <strong className="scene-test-name" title={name || undefined}>{name || uiText("未命名测试", "Unnamed Test")}</strong>
      <div className="scene-test-binding"><span>{id ? uiText("实例 {0}", "Instance {0}", id) : uiText("尚未选择实例", "No instance selected yet")}{hasRun && active && snapshot.binding?.model ? ` · ${snapshot.binding.model}` : !mismatch && model ? ` · ${model}` : ''}</span>{active && <span>{dryRun ? uiText("离线预演", "Offline preview") : uiText("飞控测试", "Flight control tests")}</span>}</div>
      {error && <p className="scene-test-error" role="alert">{error}</p>}
      {mismatch && active && <div className="scene-test-notice">{uiText("测试绑定实例 ", "Test instances of binding ")}{id}{uiText("，当前观察 ", " Current observation ")}{selected}。<button type="button" onClick={() => onSelectInstance(id)}>{uiText("查看 ", "View ")}{id}</button></div>}
      {runWarning && <div className="scene-test-notice" role="status">{runWarning.message}</div>}
      {!active && reason && <p className="scene-test-hint">{reason}</p>}
      <dl className="scene-test-times">
        <div><dt>{progress.terminal ? uiText("实际耗时", "Actual Duration") : uiText("已用时间", "Elapsed Time")}</dt><dd>{progress.elapsed}</dd></div>
        <div><dt>{uiText("脚本时间", "Script Time")}</dt><dd>{progress.scriptTime}</dd></div>
        <div><dt>{progress.estimate.label}</dt><dd title={progress.estimate.note}>{progress.estimate.value}</dd></div>
      </dl>
      <div className="scene-test-current">
        <span>{status === 'failed' ? uiText("失败原因", "Reason for failure") : active ? status === 'running' ? uiText("当前动作", "Current Action") : uiText("当前阶段", "Current stage") : hasRun ? uiText("上次结果", "Last result") : uiText("待执行", "To be implemented")}</span>
        <strong>{progress.action || progress.estimate.note || uiText("脚本已载入", "Script loaded")}</strong>
      </div>
      {actions.length > 1 && <div className="scene-test-parallel">{uiText("并行 · ", "Parallel... ")}{actions.slice(1).map(action => action.label).join('；')}</div>}
      {(attitude||heading) && <div className="scene-test-hold"><span>{uiText("连续保持 ", "Keep it running. ")}<output>{held === undefined ? '—' : held.toFixed(1)}{hold !== undefined ? ` / ${hold}` : ''} s</output></span>
        {hold !== undefined && held !== undefined && <progress aria-label={uiText("当前姿态连续保持时间", "Current posture keeps running for a while")} value={held} max={Number(hold)} />}</div>}
        {progress.steps.length > 0 && <>
          <div className="scene-test-detail-heading">{uiText("脚本步骤", "Script Steps")}</div>
          <ol className="scene-test-steps">{progress.steps.map(step => <li key={step.id} data-status={step.status}>
            <span>{step.label}</span><span>{step.status}</span>
          </li>)}</ol>
        </>}
        <div className="scene-test-detail-heading">{uiText("正在执行", "Under implementation ")}{actions.length > 1 ? uiText(" · 并行任务", " • Parallel tasks") : ''}</div>
        {actions.length ? <ul>{actions.map(action => <li key={action.id}>{action.label}</li>)}</ul> : <p>{active ? uiText("等待执行反馈", "Waiting for implementation feedback") : uiText("当前没有执行中的动作", "No action currently being executed")}</p>}
        {(attitude || heading || altitude) && <><div className="scene-test-detail-heading">{uiText("目标与反馈", "Objectives and feedback")}</div><table><thead><tr><th>{uiText("项目", "Item")}</th><th>{uiText("目标", "Objective")}</th><th>{uiText("实测", "Actual")}</th></tr></thead><tbody>
          {attitude && <><tr><th>{uiText("横滚角", "Scroll corner")}</th><td>{reading('test/attitude/roll-target-deg')}°</td><td>{reading('test/fc/roll-deg')}°</td></tr><tr><th>{uiText("俯仰角", "♪ Over the angles ♪")}</th><td>{reading('test/attitude/pitch-target-deg')}°</td><td>{reading('test/fc/pitch-deg')}°</td></tr><tr><th>{uiText("姿态误差", "Posture Error")}</th><td>—</td><td>{reading('test/attitude/error-deg')}°</td></tr></>}
          {heading && <><tr><th>{uiText("相对航向目标", "Relative course to target.")}</th><td>{reading('test/heading/relative-target-deg')}°</td><td>—</td></tr><tr><th>{uiText("绝对航向", "Absolute course.")}</th><td>{reading('test/heading/target-deg')}°</td><td>{reading('test/fc/yaw-deg')}°</td></tr><tr><th>{uiText("航向误差", "Course error")}</th><td>≤3°</td><td>{reading('test/heading/error-deg')}°</td></tr></>}
          {altitude && <tr><th>{uiText("相对高度", "Relative height")}</th><td>{reading('test/altitude/target-m', 2)} m</td><td>{reading('test/fc/relative-alt-m', 2)} m</td></tr>}
        </tbody></table></>}
        <div className="scene-test-detail-heading">{dryRun ? uiText("预演杆量", "Volume of preview poles") : uiText("发送杆量", "Sender poles")}</div><div className="scene-test-rc">{['横滚', '俯仰', '偏航', '油门'].map((axis, i) => <span key={axis}>{axis}<output>{snapshot?.rc[i] === undefined ? '—' : (snapshot.rc[i] * 100).toFixed(0)}%</output></span>)}</div>
        <div className="scene-test-detail-heading">{uiText("最近事件", "Recent Events")}</div><div className="scene-test-events" role="log">{snapshot?.logs.slice(-4).map((event, i) => <p key={i} className={event.level === 'error' ? 'error' : ''}><time>{testTime(event.time)}</time><span>{event.message}</span></p>) ?? <p>{uiText("尚无执行事件", "Not implemented")}</p>}</div>
        <button type="button" className="scene-test-quiet" onClick={() => openTestToolbox(true)}>{uiText("在工具箱中查看与编辑", "View and Edit in Toolbox")}</button>
    </div>}
    <button type="button" className="scene-test-resize" aria-label={uiText("调整仿真测试浮层大小", "Resize simulation test panel")}
      title={uiText("拖动或使用方向键调整大小", "Drag or use arrow keys to resize")} {...resizeHandle}>
      <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2 10 10 2M6 10l4-4" /></svg>
    </button>
  </section>;
}
export function SceneFlightTestStatus({ hidden, onRestore }: { hidden: boolean; onRestore: () => void }) {
  const session = useFlightTestSession();
  const progress = useTestProgress(session);
  if (!hidden) return null;
  const active = sessionIsActive(session), { snapshot, starting } = session;
  const { status, estimate, percent, elapsed } = progress;
  const showEstimate = status === 'running' && !['—', uiText("估算中", "Estimating")].includes(estimate.value);
  return <div className="scene-test-status" aria-label={uiText("隐藏的仿真测试状态", "Hidden Simulation Test State")}>
    <button type="button" className="scene-test-status-open" onClick={onRestore} title={uiText("展开仿真测试", "Expand Simulation Test")}>
      <span className="scene-test-state" data-state={status} role="status">● {snapshot?.dryRun && snapshot.id && !starting ? uiText("预演", "Preview") : uiText("测试", "Test")}{testStatusLabels[status] ?? status}</span>
      {percent !== null && status !== 'idle' && <strong className="scene-test-status-percent">{percent}%</strong>}
      {showEstimate ? <span className="scene-test-status-eta">{estimate.value.startsWith(uiText('等待', 'Waiting')) || estimate.value === uiText("状态暂不可用", "Status Unavailable")
        ? estimate.value : (estimate.label === uiText("脚本剩余", "Script Time Remaining") ? uiText("脚本剩余 ", "Script Time Remaining ") : uiText("剩余 ", "Remaining ")) + estimate.value}</span>
        : elapsed !== '—' && <time>{elapsed}</time>}
      <SceneIcon name="chevron" />
    </button>
    {active && <StopTest disabled={starting || status === 'exiting'} stopping={status === 'exiting'} />}
    {(session.error || (session.statusError && active)) && <span className="scene-test-error" role="alert">{session.error || uiText("测试状态读取失败，请检查连接", "Test status reading failed, check connection")}</span>}
  </div>;
}
