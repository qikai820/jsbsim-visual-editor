import { uiText, useLanguage } from '../i18n';
import { useMemo } from 'react';
import {
  previewTestEstimate, runningTestEstimate, testStepLabel, testTimingKey, waitingForBlock, type TestEstimate,
} from '../flight-test/progress';
import { activeTestActions, testTime } from '../flight-test/scene';
import { testStatusLabels, type SessionState } from '../flight-test/session';
import './FlightTestProgress.css';

function useNextEstimate(session: SessionState, dryRun: boolean) {
  const { workspace, context, timingHistory } = session;
  const { language } = useLanguage();
  const document = workspace.raw || workspace.pendingDraft || workspace.error || !workspace.source ? null : workspace.document;
  const link = context?.link;
  return useMemo(() => {
    const key = document ? testTimingKey(document, dryRun, context) : '';
    return previewTestEstimate(document, timingHistory[key] ?? []);
  }, [document, timingHistory, dryRun, context?.instance, link?.expectedHost, link?.target.system,
    link?.target.component, link?.version, link?.uid, language]);
}

export function useTestProgress(session: SessionState) {
  const { starting, stopping, snapshot, runDocument, runProgress, timingHistory, workspace } = session;
  const run = snapshot?.id && !starting ? snapshot : null;
  const status = stopping ? 'exiting' : starting ? 'preflight' : run?.status ?? 'idle';
  const nextEstimate = useNextEstimate(session, run?.dryRun ?? false);
  const progress = run?.progress;
  const actions = status === 'running' ? activeTestActions(run, runDocument, runProgress) : [];
  const beforeRun = !run && !workspace.raw && !workspace.pendingDraft && !workspace.error && !!workspace.source;
  const total = progress?.total ?? (beforeRun ? workspace.document.blocks.length : null);
  const completed = progress?.completedAt.length ?? 0;
  const percent = total === null ? null : total === 0
    ? (progress?.scriptFinishedAt != null ? 100 : 0)
    : Math.min(100, Math.floor(completed * 100 / total));
  const terminal = ['passed', 'failed', 'stopped'].includes(status);
  const estimateSamples = runProgress && runProgress.runId === run?.id ? timingHistory[runProgress.timingKey] ?? [] : [];
  const current = actions[0]?.block;
  const holding = current?.type === 'heading'
    ? run?.values['test/heading/held-s'] : run?.values['test/attitude/held-s'];
  const waiting = holding && ['heading', 'attitude', 'attitude_delta'].includes(current?.type ?? '')
    ? undefined : waitingForBlock(current);
  let estimate: TestEstimate = nextEstimate;
  if (status === 'running' && run) {
    estimate = runningTestEstimate(run, runDocument, estimateSamples, waiting);
  } else if (status === 'preflight' || status === 'exiting') {
    estimate = { label: uiText("预计剩余", "Estimated Time Remaining"), value: uiText("等待确认", "Waiting for Confirmation") };
  } else if (terminal) {
    const canEstimate = !['—', uiText("待估算", "Pending Estimate")].includes(nextEstimate.value);
    const label = nextEstimate.label === uiText("脚本估算", "Script Estimate") ? uiText("下次脚本估算", "Next script estimate") : run?.dryRun ? uiText("下次预演估时", "Next Preview Estimate") : uiText("下次飞控估时", "Next Flight Test Estimate");
    estimate = canEstimate ? { ...nextEstimate, label }
      : { label: uiText("预计剩余", "Estimated Time Remaining"), value: '—' };
  }
  if (session.statusError && run && !terminal) estimate = { label: uiText("预计剩余", "Estimated Time Remaining"), value: uiText("状态暂不可用", "Status Unavailable") };

  const elapsed = run ? testTime(run.runElapsed ?? run.realElapsed) : '—';
  const scriptTime = run && (progress ? progress.scriptStartedAt != null : status !== 'preflight')
    ? testTime(run.elapsed) : '—';
  const action = status === 'running' ? actions[0]?.label ?? (runDocument ? uiText("等待执行反馈", "Waiting for Execution Feedback") : uiText("原始 XML · 执行中", "Raw XML · Running"))
    : status === 'preflight' ? (starting ? uiText("准备运行前检查", "Preparing Preflight Checks") : uiText("等待运行前检查确认", "Waiting for Preflight Confirmation"))
    : status === 'exiting' ? uiText("等待飞控退出确认", "Waiting for PX4 Exit Confirmation")
    : status === 'failed' ? run?.logs.slice().reverse().find(log => log.level === 'error')?.message || run?.exitResult
    : terminal ? run?.exitResult || testStatusLabels[status] : '';
  const steps = progress && runDocument && total === runDocument.blocks.length ? runDocument.blocks.map((block, index) => {
    const done = index < completed;
    const started = progress?.scriptStartedAt != null && index === completed;
    const stepStatus = done ? uiText("已完成", "Completed") : started && status === 'failed' ? uiText("失败", "Failed")
      : started && status === 'stopped' ? uiText("已中止", "Stopped") : started && status === 'running' ? uiText("执行中", "Running") : uiText("待执行", "Pending");
    return { id: block.id, label: testStepLabel(block), status: stepStatus };
  }) : [];

  return { actions, action, status, terminal, elapsed, scriptTime, estimate, total, completed, percent, steps };
}

export type TestProgressView = ReturnType<typeof useTestProgress>;

export function TestProgressMetrics({ view, compact = false }: { view: TestProgressView; compact?: boolean }) {
  const { completed, total, percent, status, estimate, elapsed, terminal } = view;
  const count = total === null || total === 0 ? '' : uiText("{0} / {1} 步", "{0} / {1} steps", completed, total);
  const value = percent === null ? '—' : `${percent}%`;
  return <div className="test-progress-metrics" data-status={status}>
    {compact ? <div className="test-progress-summary">
      <strong>{percent === null ? uiText("进度 —", "Progress —") : value}</strong>{count && <small>{count}</small>}
    </div> : <dl>
      <div><dt>{uiText("脚本进度", "Script Progress")}</dt><dd><strong>{value}</strong>{count && <small>{count}</small>}</dd></div>
      <div><dt>{terminal ? uiText("实际耗时", "Actual Duration") : uiText("已用时间", "Elapsed Time")}</dt><dd><strong>{elapsed}</strong></dd></div>
      <div><dt>{estimate.label}</dt><dd title={estimate.note}><strong>{estimate.value}</strong></dd></div>
    </dl>}
    {percent !== null && <div className="test-progress-track" role="progressbar" aria-label={uiText("脚本进度", "Script Progress")}
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={count ? uiText("已完成 {0}", "Completed {0}", count) : undefined}>
      <div className="test-progress-fill" style={{ width: percent + '%' }} />
    </div>}
  </div>;
}
