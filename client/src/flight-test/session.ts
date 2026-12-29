import { checkHilScope, type HilScope } from './hilScope';
import { uiText } from '../i18n';
import { useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { create } from 'zustand';
import type { Px4Connection } from '../px4/connection';
import { copy, defaultDocument, validateDocument, type TestDocument } from './model';
import { compileTest, documentFromXml, hilClosedLoopMode } from './xml';
import { planTestProgress, readTestTimingHistory, rememberTestTiming, TEST_TIMING_STORAGE, testTimingKey, testStepLabel,
  type FlowProgress, type RunProgressPlan, type TimingHistory } from './progress';

export const FLIGHT_TEST_STORAGE = 'px4-flight-test-workspace-v1';
const DISPLAY_STORAGE = 'jsbsim-scene-flight-test-display-v1';
export type TestDisplay = 'compact' | 'details' | 'hidden';
export type TestReportArchive = { id: string; state: 'saving' | 'ready' | 'failed' | 'recorded'; error?: string | null };
export type HoverAxis = 'roll' | 'pitch' | 'yaw';
export type HoverResult = {
  bandwidthHz?: number | null; phaseDelayMs?: number | null; coherence?: number | null; sampleHz?: number;
  coherentBandHz?: [number, number]; reason?: string;
  maxGapMs?: number; missingPct?: number;
  step?: { unit: 'deg' | 'deg/s'; final: number | null; peak: number; riseMs: number | null;
    settleMs: number | null; overshootPct: number | null; curve: [number, number][]; reason?: string } | null;
};
export type HoverAssessment = {
  instance: number; axis: HoverAxis | null; stage: string; progress: number; samples: number;
  results: Partial<Record<HoverAxis, HoverResult>>;
};
export type TestSnapshot = {
  id: number; status: string; name: string; dryRun: boolean; elapsed: number; realElapsed: number;
  startedAtUnixMs?: number; runElapsed?: number; progress?: FlowProgress | null; archive?: TestReportArchive;
  binding?: { sessionId: number; system: number; component: number; instance: number; model: string; peer: string; hardwareUid?: string | null } | null;
  outcome?: { executionStatus: string; exitState: string; policy: string | null; reason?: string };
  rc: number[]; activeBlocks: string[]; values: Record<string, number>;
  logs: Array<{ time: number; level: string; message: string }>; exitResult: string;
  hoverAssessment?: HoverAssessment;
};
export type TestWorkspace = { document: TestDocument; source: string; raw: boolean; pendingDraft: boolean; error: string };
export type TestContext = {
  link: Px4Connection | null; instance: number; bidirectional: boolean; disabled: boolean;
  beforeRun: () => Promise<void>;
};
export type RcSource = 0 | 1;
export type RcSourceStatus = { mode?:number|null; selected: RcSource|null; actual: RcSource|null; ready: boolean; supported: boolean;
  switching: boolean; idleSending: boolean; feedbackAgeMs: number|null; reason: string };
export type AllocatorAbStatus = {
  active: boolean;
  message: string;
  rounds: Array<{ side: 0 | 1; reportId: string; logId: number; lockConfirmedAfterWait?: boolean }>;
};
export const testStatusLabels: Record<string, string> = {
  get idle() { return uiText('就绪', 'Ready'); },
  get preflight() { return uiText('运行前检查', 'Preflight Checks'); },
  get running() { return uiText('执行中', 'Running'); },
  get exiting() { return uiText('确认退出状态', 'Confirming Exit'); },
  get passed() { return uiText('完成', 'Completed'); },
  get failed() { return uiText('失败', 'Failed'); },
  get stopped() { return uiText('已停止', 'Stopped'); },
};
export const testIsActive = (snapshot: TestSnapshot | null) => !!snapshot && ['preflight', 'running', 'exiting'].includes(snapshot.status);
export function latestTestSnapshot(current: TestSnapshot | null, incoming: TestSnapshot | null) {
  if (!incoming) return current;
  if (!current || incoming.id > current.id) return incoming;
  if (incoming.id < current.id || (current.id > 0 && !testIsActive(current) && testIsActive(incoming))) return current;
  if (incoming.runElapsed !== undefined && current.runElapsed !== undefined && incoming.runElapsed < current.runElapsed) return current;
  return incoming;
}
export function savedTestText(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
export function loadTestDocument(): TestDocument {
  try { const value = JSON.parse(savedTestText(FLIGHT_TEST_STORAGE) || 'null'); validateDocument(value); return value; }
  catch { return defaultDocument(); }
}
function initialWorkspace(): TestWorkspace {
  const document = loadTestDocument(), raw = savedTestText(FLIGHT_TEST_STORAGE + ':raw');
  try { return { document, source: raw ?? compileTest(document), raw: raw !== null, pendingDraft: savedTestText(FLIGHT_TEST_STORAGE + ':draft') !== null, error: '' }; }
  catch (e) { return { document, source: '', raw: false, pendingDraft: false, error: String(e) }; }
}
function initialDisplay(): TestDisplay {
  const value = savedTestText(DISPLAY_STORAGE);
  return value === 'details' || value === 'hidden' ? value : 'compact';
}
export interface SessionState {
  snapshot: TestSnapshot | null; starting: boolean; stopping: boolean; error: string; statusError: string;
  workspace: TestWorkspace; context: TestContext | null; runDocument: TestDocument | null; runInstance: number | null;
  runProgress: RunProgressPlan | null; timingHistory: TimingHistory;
  toolboxTransportEnabled: boolean;
  toolboxAutoAttach: boolean;
  display: TestDisplay; toolboxVisible: boolean; toolboxVisited: boolean; toolboxTestingRequest: number; toolboxOpenRequest: number;
  runOrigin: 'ui' | 'mcp' | null;
  allocatorAb: AllocatorAbStatus | null;
  rcSource: RcSourceStatus|null; rcSourceSwitching: boolean; rcSourceError: string; rcSourceStatusError: string;
}
export const useFlightTestStore = create<SessionState>(() => ({
  snapshot: null, starting: false, stopping: false, error: '', statusError: '', workspace: initialWorkspace(),
  context: null, runDocument: null, runInstance: null, display: initialDisplay(),
  runProgress: null, timingHistory: readTestTimingHistory(savedTestText(TEST_TIMING_STORAGE)),
  toolboxTransportEnabled: false, toolboxAutoAttach: true, toolboxVisible: false, toolboxVisited: false, toolboxTestingRequest: 0, toolboxOpenRequest: 0,
  runOrigin: null, allocatorAb: null,
  rcSource: null, rcSourceSwitching: false, rcSourceError: '', rcSourceStatusError: '',
}));
export const sessionIsActive = (state: SessionState) => state.starting || state.stopping || testIsActive(state.snapshot) || !!state.allocatorAb?.active;
export function setTestDisplay(display: TestDisplay) {
  useFlightTestStore.setState({ display });
  try { localStorage.setItem(DISPLAY_STORAGE, display); } catch { /* Keep the current window usable. */ }
}
export function openTestToolbox(testing = false, autoAttach = true) {
  useFlightTestStore.setState(state => ({ toolboxVisible: true, toolboxVisited: true, toolboxAutoAttach: autoAttach, toolboxOpenRequest: state.toolboxOpenRequest + 1,
    toolboxTestingRequest: state.toolboxTestingRequest + (testing ? 1 : 0) }));
}
export const hideTestToolbox = () => useFlightTestStore.setState({ toolboxVisible: false });

// The native toolbox is the sole connection owner. The main scene and MCP
// delegate commands to it; a mirrored context is only used for UI availability.
export type RemoteTestController = {
  start: (dryRun: boolean, source?: string, origin?: 'ui' | 'mcp', expected?: HilScope) => Promise<TestSnapshot>;
  stop: () => Promise<void>;
  selectRcSource: (source: RcSource) => Promise<RcSourceStatus>;
};
let remoteController: RemoteTestController | null = null;
export function setRemoteTestController(controller: RemoteTestController | null) { remoteController = controller; }
async function remoteCommand<T>(kind: 'starting' | 'stopping', command: () => Promise<T>): Promise<T> {
  commandEpoch++;
  useFlightTestStore.setState({ [kind]: true, error: '' });
  try { return await command(); }
  catch (e) { useFlightTestStore.setState({ error: String(e) }); throw e; }
  finally { commandEpoch++; useFlightTestStore.setState({ [kind]: false }); }
}

// Both surfaces observe the same native runner. Visibility never owns the
// runner or transport, and removing a subscriber never sends a stop command.
let subscribers = 0, timer: ReturnType<typeof setInterval> | undefined, polling = false, commandEpoch = 0;
function acceptSnapshot(snapshot: TestSnapshot, runProgress = useFlightTestStore.getState().runProgress) {
  const state = useFlightTestStore.getState();
  const latest = latestTestSnapshot(state.snapshot, snapshot) ?? snapshot;
  const history = state.timingHistory;
  const timingHistory = remoteController ? history : rememberTestTiming(history, latest, runProgress);
  if (timingHistory !== history) {
    try { localStorage.setItem(TEST_TIMING_STORAGE, JSON.stringify(timingHistory)); }
    catch { /* Estimates still use the current window's history. */ }
  }
  useFlightTestStore.setState({ snapshot: latest, statusError: '', timingHistory, runProgress });
}
async function refreshStatus() {
  if (polling) return;
  polling = true;
  const epoch = commandEpoch;
  try {
    const snapshot = await invoke<TestSnapshot | null>('flight_test_status');
    if (epoch === commandEpoch && snapshot && typeof snapshot.id === 'number' && typeof snapshot.status === 'string') {
      acceptSnapshot(snapshot);
    }
  } catch (e) {
    if (epoch === commandEpoch) useFlightTestStore.setState({ statusError: String(e) });
  } finally { polling = false; }
}
export function useFlightTestSession() {
  useEffect(() => {
    subscribers++;
    if (!timer) { void refreshStatus(); timer = setInterval(() => void refreshStatus(), 250); }
    return () => { if (--subscribers === 0) { clearInterval(timer); timer = undefined; } };
  }, []);
  return useFlightTestStore();
}
export function testStartReason(state = useFlightTestStore.getState(), dryRun = false): string {
  if (sessionIsActive(state)) return '已有仿真测试正在运行';
  if (state.rcSourceSwitching) return uiText("遥控器来源切换中，请等待飞控确认", "Waiting for PX4 to confirm the RC input change.");
  if (state.workspace.pendingDraft) return '请先在工具箱应用或放弃 XML 草稿';
  if (state.workspace.error || !state.workspace.source) return state.workspace.error || uiText("请先载入测试脚本", "Load a test script first.");
  if (state.context?.disabled) return uiText("其他飞控操作进行中", "Another PX4 operation is in progress.");
  if (!dryRun && (!state.context?.link?.alive || !state.context.link.hilEnabled || !state.context.bidirectional)) return uiText("请先在工具箱连接双向 HIL 飞控", "Connect the bidirectional HIL link in PX4 Toolbox first.");
  if (!dryRun) return rcSourceStartReason(state);
  return '';
}
function usesMappedVectorRates(source: string): boolean {
  return /(?:['"]|>)test\/channel\/(?:vector-roll-rate|vector-pitch-rate|level-switch)\/enabled(?:['"]|<)/.test(source);
}
function isHoverAssessment(source: string): boolean {
  return />\s*test\/requirements\/hover-handling-qualities\s*</.test(source);
}
export function rcSourceStartReason(state = useFlightTestStore.getState(), source = state.workspace.source): string {
  if (state.rcSourceSwitching) return uiText("遥控器来源切换中，请等待飞控确认", "Waiting for PX4 to confirm the RC input change.");
  const closedLoop = hilClosedLoopMode(source);
  if (closedLoop && state.context?.instance !== 1) return uiText("请选择主实例 01 采集 HIL 闭环延迟", "Select primary instance 01 to measure HIL closed-loop latency.");
  if (closedLoop === 1) return '';
  if (!state.rcSource?.supported) return state.rcSource?.reason || uiText("等待 COM_RC_IN_MODE 回读", "Waiting for COM_RC_IN_MODE readback");
  if (usesMappedVectorRates(source)) {
    return state.rcSource.selected === 0 ? '' : uiText("此模板使用完整 RC 通道，请切换至 RC 来源（COM_RC_IN_MODE=0）", "This template uses full RC channels. Select the physical RC input (COM_RC_IN_MODE=0).");
  }
  if (state.rcSource.selected !== 1) return uiText("请先切换至工具箱模拟遥控器", "Select the toolbox RC input first.");
  // The airborne assessment verifies the same source again while taking over
  // the neutral signal. Disarmed-only toolbox standby cannot run in hover.
  if (isHoverAssessment(source)) return '';
  if (/value=["']1(?:\.0+)?["']\s*>\s*test\/requirements\/voliro-t-attitude\s*</.test(source)) {
    if (state.context?.link?.armed === true) return '';
    if (!/<property\b[^>]*>\s*test\/input\/[^/\s<]+\/height-climb-max-mps\s*<\/property>/.test(source)) {
      return uiText('请先让 Voliro-T 仿真机起飞并悬停', 'Bring the Voliro-T simulator to a hover first.');
    }
  }
  if (!state.rcSource.ready) return state.rcSource.reason;
  return '';
}
export function rcSourceOptions(context: TestContext) {
  return {dryRun:false,rcEmulation:false,sessionId:context.link?.transport.sessionId??null,
    system:context.link?.target.system??0,component:context.link?.target.component??1,instance:context.instance,
    rateHz:50,clock:'realtime',onFinish:'release',onAbort:'release'};
}
export async function selectRcSource(requestedSource?: RcSource): Promise<RcSourceStatus> {
  if (requestedSource !== undefined && remoteController) return remoteController.selectRcSource(requestedSource);
  const state=useFlightTestStore.getState(),context=state.context;
  if(state.rcSourceSwitching||sessionIsActive(state))throw Error(uiText("测试或来源切换进行中", "Test or source transition in progress"));
  if(!context?.link?.alive||!context.link.hilEnabled||context.link.armed!==false||!context.bidirectional||context.disabled)throw Error(uiText("需要双向 HIL 连接且飞控已上锁", "Require two-way HIL connection and flight is locked"));
  if(!state.rcSource?.supported)throw Error(uiText("等待 COM_RC_IN_MODE 回读", "Waiting for COM_RC_IN_MODE to read back"));
  const source=requestedSource ?? (state.rcSource.selected!==1||(!state.rcSource.ready&&!state.rcSource.idleSending)?1:0);
  useFlightTestStore.setState({rcSourceSwitching:true,rcSourceError:'',rcSourceStatusError:'',runInstance:context.instance});
  try{
    await context.beforeRun();
    await context.link.ready;
    const current=useFlightTestStore.getState().context;
    if(current?.link!==context.link||current.instance!==context.instance||current.disabled)throw Error(uiText("飞控连接或实例发生变化，未切换来源", "Flying connection or example changed, source not switched"));
    const rcSource=await invoke<RcSourceStatus>('flight_test_rc_source_select',{options:rcSourceOptions(context),source});
    if(useFlightTestStore.getState().context?.link===context.link)useFlightTestStore.setState({rcSource,rcSourceError:''});
    return rcSource;
  }catch(e){useFlightTestStore.setState({rcSourceError:String(e),rcSource:null});throw e;}
  finally{useFlightTestStore.setState({rcSourceSwitching:false});}
}
export async function startFlightTest(dryRun: boolean) {
  const state = useFlightTestStore.getState(), reason = testStartReason(state, dryRun);
  if (reason) throw Error(reason);
  if (remoteController) return remoteCommand('starting', () => remoteController!.start(dryRun));
  const workspace = state.workspace;
  return startSource(workspace.source, dryRun, copy(workspace.document), 'ui', workspace.raw ? null : copy(workspace.document));
}

let allocatorAbAbort: AbortController | null = null;
export async function runAllocatorAbSession(run: (signal: AbortSignal) => Promise<void>) {
  const state = useFlightTestStore.getState(), context = state.context;
  if (remoteController || sessionIsActive(state) || state.rcSourceSwitching || !context || context.disabled) {
    throw Error(uiText("工具箱正在执行其他操作，未开始分配器 A/B 测试", "The toolbox is in the process of performing other operations and has not started the partitioner A/B test"));
  }
  const abort = new AbortController();
  allocatorAbAbort = abort;
  useFlightTestStore.setState({ allocatorAb: { active: true, message: '正在检查分配器 A/B 测试条件…', rounds: [] },
    error: '', runInstance: context.instance });
  try { await run(abort.signal); }
  finally {
    allocatorAbAbort = null;
    useFlightTestStore.setState(s => ({ allocatorAb: s.allocatorAb && { ...s.allocatorAb, active: false } }));
  }
}

export function startAllocatorAbRound(document: TestDocument, link: Px4Connection, signal: AbortSignal) {
  const state = useFlightTestStore.getState();
  if (allocatorAbAbort?.signal !== signal || signal.aborted || state.starting || state.stopping || testIsActive(state.snapshot)
    || state.context?.link !== link || state.context.instance !== state.runInstance) throw Error(uiText("分配器 A/B 轮次已取消，或飞控连接和实例已变化", "Distributor A/B wheel has been cancelled or flight connections and examples have changed"));
  return startSource(compileTest(document), false, document, 'ui', document, signal);
}

export async function readAllocatorAbRound(id: number) {
  const snapshot = await invoke<TestSnapshot>('flight_test_status');
  if (snapshot.id !== id) throw Error(uiText("当前测试已切换到其他轮次", "Current test has been switched to another round"));
  acceptSnapshot(snapshot);
  return snapshot;
}
// MCP enters through the same UI reservation and beforeRun handover as a click.
// The editor's workspace/draft is never overwritten by an external script.
export async function startMcpFlightTest(source: string, dryRun: boolean, expected?: HilScope) {
  return startSuppliedTest(source, dryRun, 'mcp', expected);
}
export async function startSuppliedTest(source: string, dryRun: boolean, origin: 'ui' | 'mcp', expected?: HilScope) {
  const state = useFlightTestStore.getState();
  if (sessionIsActive(state)) throw Error(uiText("已有仿真测试正在运行", "A simulation test is already running"));
  if (state.rcSourceSwitching) throw Error(uiText("遥控器来源切换中，请等待飞控确认", "Remote control source is switching. Please wait for flight confirmation."));
  if (state.context?.disabled) throw Error(uiText("其他飞控操作进行中", "Other flying operations are in progress"));
  if (!dryRun && (!state.context?.link?.alive || !state.context.link.hilEnabled || !state.context.bidirectional)) throw Error(uiText("请先在工具箱连接双向 HIL 飞控", "Connect the two-way HIL flight first in the toolbox"));
  if (!dryRun) { const reason=rcSourceStartReason(state,source);if(reason)throw Error(reason); }
  if (expected && state.context) checkHilScope(expected, state.context.instance, state.context.link);
  if (!source) throw Error(uiText("测试脚本为空", "Test script is empty"));
  if (remoteController) return remoteCommand('starting', () => remoteController!.start(dryRun, source, origin, expected));
  const metadata=documentFromXml(source);
  return startSource(source, dryRun, metadata, origin, metadata, undefined, expected);
}
async function startSource(source: string, dryRun: boolean, document: TestDocument | null, origin: 'ui' | 'mcp', runDocument = document, signal?: AbortSignal, expected?: HilScope) {
  const previous = useFlightTestStore.getState();
  const context = previous.context;
  if (!context) throw Error(uiText("请先打开 PX4 工具箱选择测试实例", "Please open the PX4 toolbox first to select the test instance"));
  commandEpoch++;
  useFlightTestStore.setState({ starting: true, error: '', runInstance: context.instance,
    runDocument, runOrigin: origin, allocatorAb: signal ? previous.allocatorAb : null });
  try {
    await context.beforeRun();
    const current = useFlightTestStore.getState().context;
    if (current?.link !== context.link || current?.instance !== context.instance || current?.disabled) throw Error(uiText("飞控连接或实例在启动前发生变化，请重新查询", "The flight connection or instance changes before startup. Please re-examine"));
    if (expected) checkHilScope(expected, current.instance, current.link);
    const progress = runDocument ? planTestProgress(runDocument, testTimingKey(runDocument, dryRun, current)) : null;
    const reportMetadata = {
      aircraftLabel: document?.aircraft,
      stageLabels: runDocument?.blocks.map(testStepLabel) ?? [],
    };
    if (signal?.aborted) throw Error(uiText("分配器 A/B 轮次已取消", "Distributor A/B Wheel Canceled"));
    const defaultExit = origin === 'ui' && isHoverAssessment(source) ? 'hold' : 'land';
    const snapshot = await invoke<TestSnapshot>('flight_test_start', { source, progressRoots: progress?.roots, reportMetadata, options: {
      dryRun, rcEmulation: usesMappedVectorRates(source), sessionId: context.link?.transport.sessionId ?? null, system: context.link?.target.system ?? 0,
      component: context.link?.target.component ?? 1, instance: context.instance, rateHz: document?.rateHz ?? 50,
      clock: document?.clock ?? 'realtime', onFinish: document?.onFinish ?? defaultExit, onAbort: document?.onAbort ?? defaultExit,
    } });
    commandEpoch++;
    acceptSnapshot(snapshot, progress ? { ...progress.plan, runId: snapshot.id } : null);
    return snapshot;
  } catch (e) {
    commandEpoch++;
    useFlightTestStore.setState({ error: String(e), runDocument: previous.runDocument, runInstance: previous.runInstance,
      runOrigin: previous.runOrigin });
    throw e;
  } finally { useFlightTestStore.setState({ starting: false }); }
}
export async function stopAllocatorAbRound(id: number) {
  const snapshot = await readAllocatorAbRound(id);
  if (testIsActive(snapshot)) {
    acceptSnapshot(await invoke<TestSnapshot>('flight_test_stop', { id }));
  }
}

export async function stopFlightTest() {
  const state = useFlightTestStore.getState();
  if (state.allocatorAb?.active) {
    if (remoteController) {
      try { await remoteCommand('stopping', () => remoteController!.stop()); } catch { /* Keep the visible error. */ }
    } else {
      allocatorAbAbort?.abort();
    }
    return;
  }
  if (state.stopping || state.starting || !testIsActive(state.snapshot)) return;
  if (remoteController) {
    try { await remoteCommand('stopping', () => remoteController!.stop()); } catch { /* Keep the existing visible error and retry action. */ }
    return;
  }
  commandEpoch++;
  useFlightTestStore.setState({ stopping: true, error: '' });
  try {
    const snapshot = await invoke<TestSnapshot>('flight_test_stop', { id: state.snapshot?.id ?? null });
    commandEpoch++;
    acceptSnapshot(snapshot);
  } catch (e) {
    commandEpoch++;
    useFlightTestStore.setState({ error: String(e) });
  } finally { useFlightTestStore.setState({ stopping: false }); }
}
