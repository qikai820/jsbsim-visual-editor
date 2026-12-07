import { uiText } from '../i18n';
import { invoke } from '@tauri-apps/api/core';
import { aborted, delay, type Px4Connection } from '../px4/connection';
import { view } from '../px4/protocol';
import { downloadLog, readLogs, readParameter, writeParameter, type LogEntry, type UlogSummary } from '../px4/services';
import type { Px4Shell } from '../px4/shell';
import { readFlightControllerUid, rebootFlightController } from '../px4/simulation';
import { simGetStatus, simInstanceControl, simInstanceSnapshot, simStart } from '../utils/tauriApi';
import { rollLevel90Document } from './presets';
import { readAllocatorAbRound, runAllocatorAbSession, startAllocatorAbRound, stopAllocatorAbRound, testIsActive,
  useFlightTestStore, type AllocatorAbStatus } from './session';

const MODEL = 'MorphQuad';
const INSTANCE = '01';
const SIDE = 'CA_MQ_SIDE_EN';
const LAND_CONFIRMED = '已进入降落模式，继续保持输入链路，等待着陆与上锁确认';

type Owner = {
  getLink: () => Px4Connection | null;
  getShell: () => Px4Shell | null;
  relayHost?: string;
  logSaved: (summary: UlogSummary, log: LogEntry) => void;
};
type Target = { uid: string; host: string; system: number; component: number };
type Round = AllocatorAbStatus['rounds'][number];

const describe = (error: unknown) => error instanceof Error ? error.message : String(error);
function updateStatus(message: string, round?: Round) {
  useFlightTestStore.setState(({ allocatorAb }) => ({ allocatorAb: allocatorAb && {
    ...allocatorAb, message, rounds: round ? [...allocatorAb.rounds, round] : allocatorAb.rounds,
  } }));
}

function assertTargetLink(owner: Owner, target: Target, link: Px4Connection, signal: AbortSignal) {
  aborted(signal, link.signal);
  if (owner.getLink() !== link || link.expectedHost !== target.host || link.uid !== target.uid
    || link.target.system !== target.system || link.target.component !== target.component) {
    throw Error(uiText("仿真机转发或飞控身份已变化", "Simulator forwarding or flight control identity changed."));
  }
}

function assertGroundLink(owner: Owner, target: Target, link: Px4Connection, signal: AbortSignal) {
  assertTargetLink(owner, target, link, signal);
  if (!link.alive || Date.now() - link.lastHeartbeat > 2000 || link.hilEnabled !== true || link.armed !== false) {
    throw Error(uiText("需要新鲜的 HIL 心跳和上锁确认", "Need fresh HIL heartbeat and lock confirmation."));
  }
}

async function waitForGround(owner: Owner, target: Target, signal: AbortSignal, pose: boolean, timeout = 45000,
  waitingForLanding = false) {
  const deadline = performance.now() + timeout;
  let observedLink: Px4Connection | null = null;
  let unsubscribe = () => {};
  let landedAt = 0;
  let altitudeAt = 0;
  const samples = new Map<number, { timestamp: number; receivedAt: number; advancing: boolean }>();
  try {
    while (performance.now() < deadline) {
      aborted(signal);
      const link = owner.getLink();
      if (link !== observedLink) {
        unsubscribe();
        observedLink = link;
        landedAt = 0;
        altitudeAt = 0;
        samples.clear();
        unsubscribe = link?.subscribe(frame => {
          if (frame.id === 245) landedAt = frame.payload[1] === 1 ? Date.now() : 0;
          if (frame.id === 33) altitudeAt = Math.abs(view(frame.payload).getInt32(16, true)) <= 1000 ? Date.now() : 0;
          if (!pose || (frame.id !== 31 && frame.id !== 32)) return;
          const payload = view(frame.payload);
          const timestamp = payload.getUint32(0, true);
          const values = Array.from({ length: frame.id === 31 ? 4 : 6 }, (_, index) => payload.getFloat32(4 + index * 4, true));
          if (!timestamp || !values.every(Number.isFinite) || (frame.id === 31 && Math.abs(Math.hypot(...values) - 1) > .1)) {
            samples.delete(frame.id);
            return;
          }
          const previous = samples.get(frame.id);
          if (!previous || timestamp > previous.timestamp) {
            samples.set(frame.id, { timestamp, receivedAt: Date.now(), advancing: !!previous });
          }
        }) ?? (() => {});
      }
      if (link?.alive && Date.now() - link.lastHeartbeat < 2000) {
        if (!waitingForLanding && link.armed === true) throw Error(uiText("飞控已解锁，停止 A/B 流程", "Flight unlocked, stop A/B process"));
        if (link.uid && link.uid !== '0') {
          if (waitingForLanding && link.armed !== false) {
            // LAND already took effect. Keep this recovery read-only while the FC is still armed.
            assertTargetLink(owner, target, link, signal);
            await delay(300, signal);
            continue;
          }
          assertGroundLink(owner, target, link, signal);
          try {
            for (const id of pose ? [245, 31, 32, 33] : [245]) await link.requestMessage(id);
          } catch (error) {
            if (owner.getLink() === link && !link.signal.aborted) throw error;
          }
          await delay(300, signal);
          if (owner.getLink() !== link || Date.now() - link.lastHeartbeat >= 2000) continue;
          assertGroundLink(owner, target, link, signal);
          const now = Date.now();
          const progressing = [31, 32].every(id => {
            const sample = samples.get(id);
            return sample?.advancing && now - sample.receivedAt < 1500;
          });
          if (landedAt && now - landedAt < 1500 && (!pose || (progressing && altitudeAt && now - altitudeAt < 1500))) return link;
          continue;
        }
        await link.requestMessage(148);
      }
      await delay(300, signal);
    }
    throw Error(pose ? uiText("等待着陆、姿态或本地位置遥测恢复超时", "Waiting for landing, attitude or local position telemetry recovery timeout") : uiText("等待飞控着陆上锁确认超时", "Waiting for flight landing lock to confirm timeout."));
  } finally { unsubscribe(); }
}

async function checkSimulator(target: Target, running: boolean) {
  if (await invoke<string | null>('simulator_network_target_get') !== target.host) throw Error(uiText("仿真机网络目标已切换", "Simulator network target switched."));
  const status = await simGetStatus();
  if (!status.external || status.local || !status.connected || status.healthAgeMs == null || status.healthAgeMs >= 3000
    || status.state !== (running ? 'running' : 'stopped') || status.model?.toLowerCase() !== MODEL.toLowerCase()) {
    throw Error(uiText("请确认主实例 {0} 的 {1} 已{2}", "Please confirm the main example of {0} {1} already {2}", INSTANCE, MODEL, running ? '运行' : '停止'));
  }
  if (running) {
    const scene = await simInstanceSnapshot(INSTANCE);
    if (!scene || scene.state !== 'running' || (scene.age_ms ?? Infinity) >= 3000
      || scene.model?.toLowerCase() !== MODEL.toLowerCase()) throw Error(uiText("主实例模型或视景状态未确认", "Main instance model or view state not confirmed"));
  }
  return status;
}

async function stopSimulatorAndSave(owner: Owner, target: Target, link: Px4Connection, signal: AbortSignal) {
  const before = await checkSimulator(target, true);
  assertGroundLink(owner, target, link, signal);
  await simInstanceControl({ instanceId: INSTANCE, action: 'stop' });
  const deadline = performance.now() + 90000;
  while (performance.now() < deadline) {
    await delay(500, signal);
    const status = await simGetStatus();
    if (status.mcap?.writeFailed) throw Error(uiText("仿真记录写入失败", "Simulation record writing failed"));
    if (status.state === 'stopped' && !status.mcap?.recording && !status.mcap?.stopping && !status.mcap?.writing
      && (!before.mcap || status.mcap)) {
      await checkSimulator(target, false);
      return;
    }
  }
  throw Error(uiText("仿真停止或记录写完未确认", "Simulation stopped or records not confirmed"));
}

async function waitForReport(runId: number, seconds: number, target: Target, signal: AbortSignal) {
  const deadline = performance.now() + (seconds + 150) * 1000;
  while (performance.now() < deadline) {
    aborted(signal);
    const snapshot = await readAllocatorAbRound(runId);
    if (!testIsActive(snapshot)) {
      const confirmed = snapshot.status === 'passed' && snapshot.outcome?.policy === 'land' && snapshot.outcome.exitState === 'confirmed';
      const waitingForLock = snapshot.outcome?.policy === 'land' && snapshot.outcome.exitState === 'unconfirmed'
        && snapshot.logs.some(item => item.level === 'info' && item.message === LAND_CONFIRMED);
      if (!confirmed && !waitingForLock) {
        const error = [...snapshot.logs].reverse().find(item => item.level === 'error');
        throw Error(error?.message || snapshot.exitResult || uiText("当前轮未确认降落完成", "Current wheel does not confirm landing."));
      }
      if (snapshot.binding?.hardwareUid !== target.uid || snapshot.binding.instance !== 1) throw Error(uiText("报告对应的飞控或实例已变化", "Report that the corresponding flight control or case has changed"));
      if (snapshot.archive?.state === 'ready') {
        const executionError = snapshot.outcome?.executionStatus === 'passed' || confirmed ? ''
          : snapshot.outcome?.reason || '本轮脚本未通过';
        return { reportId: snapshot.archive.id, waitingForLock, executionError };
      }
      if (snapshot.archive?.state === 'failed' || !snapshot.archive) throw Error(snapshot.archive?.error || uiText("测试报告未保存", "Test report not saved"));
    }
    await delay(500, signal);
  }
  throw Error(uiText("等待本轮结束及报告归档超时", "Waiting for the end of the round and the filing of the report timed out"));
}

const logKey = (log: LogEntry) => `${log.id}:${log.time}`;
async function newFlightLog(owner: Owner, target: Target, previous: ReadonlySet<string>, signal: AbortSignal) {
  const deadline = performance.now() + 45000;
  let candidate: LogEntry | undefined;
  while (performance.now() < deadline) {
    const link = await waitForGround(owner, target, signal, false, 10000);
    const additions = (await readLogs(link, () => {}, signal)).filter(log => !previous.has(logKey(log)));
    assertGroundLink(owner, target, link, signal);
    if (additions.length > 1) throw Error(uiText("发现多份新增机载日志，无法唯一关联本轮测试", "Multiple new aircraft logs found, not only associated with current round tests"));
    const log = additions[0];
    if (candidate && log && log.size > 0 && candidate.size === log.size && logKey(candidate) === logKey(log)) return { link, log };
    candidate = log;
    await delay(700, signal);
  }
  throw Error(uiText("未确认本轮机载日志已写完", "Unrecognised log of aircraft loaded"));
}

export function startAllocatorAb(height: number, owner: Owner) {
  return runAllocatorAbSession(async signal => {
    let target: Target | undefined;
    let original: number | undefined;
    let changed = false;
    let rebootPending = false;
    let reserved = false;
    let runId: number | undefined;

    async function sideFlag(link: Px4Connection, value: number, commandSignal: AbortSignal) {
      const selected = target!;
      assertGroundLink(owner, selected, link, commandSignal);
      const param = await readParameter(link, SIDE, commandSignal);
      if (param.value !== value) {
        await writeParameter(link, param, value, commandSignal, () => {}, () => {
          assertGroundLink(owner, selected, link, commandSignal);
          changed = true;
        });
      }
    }

    async function restore(link: Px4Connection, commandSignal: AbortSignal) {
      if (!changed || original === undefined || !target) return;
      await sideFlag(link, original, commandSignal);
      assertGroundLink(owner, target, link, commandSignal);
      const shell = owner.getShell();
      if (!shell) throw Error(uiText("未取得飞控参数保存通道", "Save channel without obtaining flight control parameters"));
      try { await shell.saveParameters(commandSignal); }
      finally { await shell.close(); }
      changed = false;
    }

    try {
      const initial = owner.getLink();
      const context = useFlightTestStore.getState().context;
      if (!initial?.alive || !initial.expectedHost || initial.armed !== false || initial.hilEnabled !== true
        || context?.instance !== 1 || !context.bidirectional || context.link !== initial) {
        throw Error(uiText("分配器 A/B 需要主实例 01 和双向、上锁的 HIL 飞控连接", "Distributor A/ B requires main example 01 and a two-way, locked HIL flight connection"));
      }
      await invoke('px4_firmware_reserve_for_test', { reserved: true });
      reserved = true;
      const uid = await readFlightControllerUid(initial, signal);
      if (uid !== initial.uid || !initial.uid || initial.uid === '0') throw Error(uiText("未确认机载日志使用的飞控 UID", "UID for not confirming aircraft logs"));
      target = { uid, host: initial.expectedHost, ...initial.target };
      await checkSimulator(target, true);
      let link = await waitForGround(owner, target, signal, true);
      if ((await readParameter(link, 'SYS_HITL', signal)).value !== 1) throw Error(uiText("自动 A/B 测试需要 SYS_HITL=1", "Automatic A/B test requires SYS_HITL=1"));
      if ((await readParameter(link, 'SDLOG_MODE', signal)).value !== 0) throw Error(uiText("独立的每轮 ULog 需要 SDLOG_MODE=0（解锁开始，上锁结束）", "Each independent ULog round requires SDLOG_MODE=0 (lock unlocking starts, lock ends)"));
      original = (await readParameter(link, SIDE, signal)).value;
      if (original !== 0 && original !== 1) throw Error(uiText("{0} 回读无效", "{0}. Reread invalid.", SIDE));

      for (const side of [0, 1] as const) {
        const label = side === 0 ? uiText("A 组 · 分配器关闭", "Group A. Distributors off") : uiText("B 组 · 分配器开启", "Group B, the dispenser is on.");
        updateStatus(`${label}，正在准备起飞…`);
        await checkSimulator(target, true);
        if ((await readParameter(link, 'COM_RC_IN_MODE', signal)).value !== 0) throw Error(uiText("矢量速率测试需要 RC 来源（COM_RC_IN_MODE=0）", "The vector rate test requires the RC source (COM_RC_IN_MODE=0)"));
        const baseline = new Set((await readLogs(link, () => {}, signal)).map(logKey));
        await sideFlag(link, side, signal);
        assertGroundLink(owner, target, link, signal);
        const doc = rollLevel90Document(height, true);
        doc.name += ` · ${label}`;
        const run = await startAllocatorAbRound(doc, link, signal);
        runId = run.id;
        updateStatus(`${label}，正在执行保持、调平和降落…`);
        const { reportId, waitingForLock, executionError } = await waitForReport(run.id, doc.duration, target, signal);
        runId = undefined;

        if (waitingForLock) {
          updateStatus(`${label}，已进入降落模式，等待同一飞控的着陆与上锁确认（最多 90 秒）…`);
          link = await waitForGround(owner, target, signal, false, 90000, true);
        } else {
          link = await waitForGround(owner, target, signal, false);
        }
        if (executionError) throw Error(uiText("{0}。已确认同一飞控着陆上锁", "{0}. The same flight is confirmed to be locked.", executionError));
        updateStatus(`${label}，已着陆上锁，正在关闭仿真记录…`);
        await stopSimulatorAndSave(owner, target, link, signal);

        updateStatus(`${label}，正在保存机载 ULog…`);
        const entry = await newFlightLog(owner, target, baseline, signal);
        link = entry.link;
        const { log } = entry;
        let lastPercent = -1;
        const transfer = new AbortController();
        const cancelTransfer = () => transfer.abort();
        signal.addEventListener('abort', cancelTransfer, { once: true });
        const monitor = link.subscribe(() => { if (link.armed !== false) cancelTransfer(); });
        let saved: UlogSummary | null;
        try {
          aborted(signal, link.signal);
          saved = await downloadLog(link, log, transfer.signal, bytes => {
            const percent = Math.floor(100 * bytes / log.size);
            if (percent !== lastPercent) {
              lastPercent = percent;
              updateStatus(`${label}，正在保存 ULog #${log.id}（${percent}%）…`);
            }
          }, { onBegin: () => {} }, owner.relayHost);
        } finally {
          monitor();
          signal.removeEventListener('abort', cancelTransfer);
        }
        assertGroundLink(owner, target, link, signal);
        if (!saved || saved.size !== log.size || saved.truncated || saved.parameters[SIDE] !== side) {
          throw Error(uiText("ULog #{0} 不完整或轮次参数不符，未进入重启阶段", "ULog #{0} incomplete or non-conformity of rotation parameters, not at restart stage", log.id));
        }
        owner.logSaved(saved, log);
        updateStatus(`${label}，报告和 ULog 已保存，正在确认重启条件…`,
          { side, logId: log.id, reportId, lockConfirmedAfterWait: waitingForLock });
        link = await waitForGround(owner, target, signal, false);
        if (side === 1) await restore(link, signal);

        await checkSimulator(target, false);
        link = await waitForGround(owner, target, signal, false);
        rebootPending = true;
        await rebootFlightController({ getLink: owner.getLink, signal, requireBootReset: true,
          progress: message => updateStatus(`${label}，${message}`) });
        const current = owner.getLink();
        if (!current) throw Error(uiText("重启后飞控连接已变化", "The flight connection changed after restarting"));
        assertGroundLink(owner, target, current, signal);
        if ((await readParameter(current, 'SYS_HITL', signal)).value !== 1) throw Error(uiText("重启后的 SYS_HITL 不匹配", "SYS_HITL after restart does not match"));
        rebootPending = false;
        if (side === 1) {
          if ((await readParameter(current, SIDE, signal)).value !== original) throw Error(uiText("最终重启后 {0} 回读与原值不一致", "After final restart {0}, rereading does not match the original value.", SIDE));
          updateStatus('A/B 两轮报告和 ULog 已保存，飞控已重启并恢复原分配器配置。');
          break;
        }
        updateStatus('A 组重启已确认，正在重新加载 MorphQuad 并等待遥测…');
        await checkSimulator(target, false);
        assertGroundLink(owner, target, current, signal);
        await simStart({ model: MODEL });
        link = await waitForGround(owner, target, signal, true);
      }
    } catch (error) {
      let message = signal.aborted ? uiText("分配器 A/B 已终止", "Distributor A/B terminated") : describe(error);
      if (runId !== undefined) {
        try { await stopAllocatorAbRound(runId); }
        catch (stopError) { message += `。当前轮退出未确认：${describe(stopError)}`; }
      }
      if (changed && target && !rebootPending) {
        const cleanup = new AbortController().signal;
        try { await restore(await waitForGround(owner, target, cleanup, false, 3500), cleanup); }
        catch (restoreError) { message += `。原分配器参数待恢复：${describe(restoreError)}`; }
      } else if (changed) {
        message += `。请确认飞控状态并恢复 ${SIDE}=${original}`;
      }
      updateStatus(message);
      if (!signal.aborted) throw Error(message);
    } finally {
      if (reserved) await invoke('px4_firmware_reserve_for_test', { reserved: false });
    }
  });
}
