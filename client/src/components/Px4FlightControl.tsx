import { useEffect, useRef, useState, type FormEvent } from 'react';
import { uiText } from '../i18n';
import { controlCommands, validControlHost, validControlPort, type ControlOutcome, type ControlProgress, type FlightControlAction } from '../px4/flightControl';
import { validUnicastIp } from '../px4/flightControllerIp';
import './Px4FlightControl.css';

const STORAGE_KEY = 'px4-flight-control-actions-v1';
type CustomAction = { id: string; name: string; commands: string[] };
type Review = { target: string; targetLabel: string; title: string; description: string; action: FlightControlAction };
type Record = { title: string; target: string; command: string; output: string; outcome?: ControlOutcome };
type Props = {
  active: boolean;
  online: boolean;
  armed?: boolean;
  hilEnabled?: boolean;
  target: string;
  targetLabel: string;
  unavailable: string;
  execute: (target: string, action: FlightControlAction, progress: ControlProgress) => Promise<ControlOutcome>;
};

function readActions(): CustomAction[] {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    if (!Array.isArray(value)) return [];
    const actions: CustomAction[] = [];
    for (const entry of value) {
      if (typeof entry?.id !== 'string' || typeof entry.name !== 'string' || !entry.name.trim()
        || entry.name.length > 48 || !Array.isArray(entry.commands) || actions.some(action => action.id === entry.id)) continue;
      try {
        const commands = controlCommands({ kind: 'custom', commands: entry.commands });
        actions.push({ id: entry.id, name: entry.name, commands });
      } catch { /* A stale or invalid saved action is unusable. */ }
    }
    return actions;
  } catch { return []; }
}

function newStagingId() {
  const [value] = crypto.getRandomValues(new Uint32Array(1));
  return value.toString(16).padStart(8, '0');
}

export default function Px4FlightControl({ active, online, armed, hilEnabled, target, targetLabel, unavailable, execute }: Props) {
  const [selected, setSelected] = useState('mavlink');
  const [actions, setActions] = useState(readActions);
  const [draft, setDraft] = useState<{ id?: string; name: string; commands: string }>();
  const [error, setError] = useState('');
  const [listen, setListen] = useState('14560');
  const [host, setHost] = useState('192.168.3.82');
  const [peerOverride, setPeer] = useState<string>();
  const [address, setAddress] = useState('192.168.3.10');
  const [stagingId, setStagingId] = useState(newStagingId);
  const [review, setReview] = useState<Review>();
  const [record, setRecord] = useState<Record>();
  const dialog = useRef<HTMLDialogElement>(null);
  const inFlight = useRef(false);
  const peer = peerOverride ?? listen;
  const custom = actions.find(action => action.id === selected);
  const mavlink = validControlPort(listen) && validControlPort(peer) && validControlHost(host.trim())
    ? { kind: 'mavlink' as const, listen: Number(listen), host: host.trim(), peer: Number(peer) } : undefined;
  const ipv4 = validUnicastIp(address.trim()) ? { kind: 'ipv4' as const, address: address.trim(), stagingId } : undefined;
  const running = !!record && !record.outcome;
  const blocked = unavailable || (running ? uiText('正在执行飞控动作。', 'A flight control action is running.') : '');
  const reviewBlocked = blocked || (review && target !== review.target
    ? uiText('目标飞控已变化，请重新打开确认。', 'The target changed. Review the action again.') : '');

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (active && review && !element.open) element.showModal();
    if ((!active || !review) && element.open) element.close();
    if (!active && review) setReview(undefined);
  }, [active, review]);

  function saveActions(next: CustomAction[]) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    setActions(next);
  }

  function select(id: string) {
    setSelected(id);
    setDraft(undefined);
    setError('');
  }

  function saveDraft(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;
    try {
      const name = draft.name.trim();
      if (!name) throw Error(uiText('请填写动作名称。', 'Enter an action name.'));
      const commands = controlCommands({ kind: 'custom', commands: draft.commands.split(/\r?\n/).map(line => line.trim()).filter(Boolean) });
      const action = { id: draft.id ?? crypto.randomUUID(), name, commands };
      saveActions(draft.id ? actions.map(item => item.id === draft.id ? action : item) : [...actions, action]);
      select(action.id);
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
  }

  function removeAction(action: CustomAction) {
    if (!window.confirm(uiText('删除自定义动作「{0}」？', 'Delete the custom action “{0}”?', action.name))) return;
    try {
      saveActions(actions.filter(item => item.id !== action.id));
      select('mavlink');
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
  }

  function prepare(action: FlightControlAction, title: string, description: string) {
    if (blocked || !target) return;
    setReview({ target, targetLabel, title, description, action });
  }

  async function confirm() {
    if (!review || reviewBlocked || inFlight.current) return;
    inFlight.current = true;
    const { action, target, targetLabel: label, title } = review;
    setReview(undefined);
    setRecord({ title, target: label, command: '', output: '' });
    let outcome: ControlOutcome;
    try {
      outcome = await execute(target, action, (command, reply) => {
        setRecord(current => {
          if (!current) return current;
          if (!reply) return { ...current, command, output: `${current.output}${current.output ? '\n\n' : ''}> ${command}`.slice(-65536) };
          const result = reply.output || uiText('（无回显）', '(No output)');
          const suffix = reply.truncated ? uiText('\n（回显已截断）', '\n(Output truncated)') : '';
          return { ...current, output: `${current.output}\n${result}${suffix}`.slice(-65536) };
        });
      });
    } catch (error) {
      outcome = { state: 'failed', message: error instanceof Error ? error.message : String(error) };
    } finally {
      inFlight.current = false;
      if (action.kind === 'ipv4') setStagingId(newStagingId());
    }
    setRecord(current => current && { ...current, outcome });
  }

  const portTitle = uiText('添加 MAVLink 仿真端口', 'Add MAVLink Simulation Port');
  const ekf2Title = uiText('重启 EKF2', 'Restart EKF2');
  const ipTitle = uiText('更新飞控 IP 地址', 'Update PX4 IP Address');
  const commandsTitle = uiText('将执行的 NSH 命令', 'NSH Commands');
  const ekf2 = { kind: 'ekf2' } as const;
  const resultState = !record ? uiText('待执行', 'Ready') : !record.outcome ? uiText('执行中', 'Running')
    : record.outcome.state === 'done' ? uiText('已完成', 'Completed')
      : record.outcome.state === 'unconfirmed' ? uiText('结果待确认', 'Unconfirmed') : uiText('未完成', 'Incomplete');

  return <div className="px4-flight-control">
    <aside className="px4-control-actions" aria-label={uiText('飞控动作', 'Flight Control Actions')}>
      <div className="px4-control-heading">
        <h3>{uiText('动作', 'Actions')}</h3>
        <button type="button" onClick={() => { setDraft({ name: '', commands: '' }); setError(''); }}>＋ {uiText('添加自定义动作', 'Add Custom Action')}</button>
      </div>
      <small>{uiText('内置动作', 'Built-in Actions')}</small>
      <button className="px4-control-choice" type="button" aria-pressed={!draft && selected === 'mavlink'} onClick={() => select('mavlink')}><strong>{portTitle}</strong><small>UDP {listen || '14560'}</small></button>
      <button className="px4-control-choice" type="button" aria-pressed={!draft && selected === 'ekf2'} onClick={() => select('ekf2')}><strong>{ekf2Title}</strong><small>{uiText('估计器模块', 'Estimator')}</small></button>
      <button className="px4-control-choice" type="button" aria-pressed={!draft && selected === 'ipv4'} onClick={() => select('ipv4')}><strong>{ipTitle}</strong><small>eth0 · IPv4</small></button>
      <small>{uiText('自定义动作', 'Custom Actions')}</small>
      {!actions.length && <p className="px4-muted">{uiText('还没有自定义动作', 'No custom actions yet')}</p>}
      {actions.map(action => <button key={action.id} className="px4-control-choice" type="button" aria-pressed={!draft && selected === action.id} onClick={() => select(action.id)}>
        <strong>{action.name}</strong><small>{uiText('{0} 条 NSH 命令', '{0} NSH command(s)', action.commands.length)}</small>
      </button>)}
    </aside>

    <div className="px4-control-detail">
      <div className="px4-control-status">
        <span>{online ? uiText('双向链路在线', 'Bidirectional link online') : uiText('等待飞控连接', 'Waiting for PX4')}</span>
        {targetLabel && <span>{targetLabel}</span>}
        {hilEnabled && <span>HIL</span>}
        {armed !== undefined && <span>{armed ? uiText('已解锁', 'Armed') : uiText('已上锁', 'Disarmed')}</span>}
      </div>
      {blocked && <p className="px4-muted" role="status">{blocked}</p>}

      {draft ? <form className="px4-control-form" onSubmit={saveDraft}>
        <h2>{draft.id ? uiText('编辑自定义动作', 'Edit Custom Action') : uiText('添加自定义动作', 'Add Custom Action')}</h2>
        <label>{uiText('动作名称', 'Action Name')}<input required maxLength={48} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })}/></label>
        <label>{uiText('NSH 命令', 'NSH Commands')}<textarea required rows={4} placeholder="mavlink status" value={draft.commands} onChange={event => setDraft({ ...draft, commands: event.target.value })}/></label>
        <small>{uiText('每行一条，保存到本机。某一步失败或超时即停止。', 'One command per line, saved locally. Execution stops on failure or timeout.')}</small>
        <div className="px4-control-buttons"><button className="px4-primary" type="submit">{uiText('保存动作', 'Save Action')}</button><button type="button" onClick={() => select(selected)}>{uiText('取消', 'Cancel')}</button></div>
      </form> : selected === 'mavlink' ? <form className="px4-control-form" onSubmit={event => {
        event.preventDefault();
        if (mavlink) prepare(mavlink, portTitle, uiText('在飞控上监听 UDP {0}，向仿真机 {1}:{2} 回传。', 'Listen on PX4 UDP {0} and send to simulator {1}:{2}.', mavlink.listen, mavlink.host, mavlink.peer));
      }}>
        <h2>{portTitle}</h2>
        <p className="px4-muted">{uiText('在当前飞控上启动用于 HIL 的 UDP MAVLink 实例。', 'Start a UDP MAVLink instance for HIL on the connected PX4.')}</p>
        <div className="px4-control-fields">
          <label>{uiText('飞控监听端口', 'PX4 Listen Port')}<input value={listen} inputMode="numeric" onChange={event => setListen(event.target.value)}/></label>
          <label>{uiText('仿真机 IP', 'Simulator IP')}<input value={host} inputMode="decimal" onChange={event => setHost(event.target.value)}/></label>
          <label>{uiText('仿真机接收端口', 'Simulator Receive Port')}<input value={peer} inputMode="numeric" onChange={event => setPeer(event.target.value)}/></label>
        </div>
        <p className="px4-control-note">{uiText('仿真机接收端口默认跟随飞控监听端口，也可按模型的 HIL 输入端口单独填写。', 'The simulator receive port follows the PX4 listen port by default. You can set it separately to match the model’s HIL input port.')}</p>
        <h3>{commandsTitle}</h3>
        {mavlink ? <pre>{controlCommands(mavlink).join('\n')}</pre> : <p className="px4-muted">{uiText('填写有效的 IPv4 地址和 UDP 端口（1～65535）后可预览命令。', 'Enter a valid IPv4 address and UDP ports (1–65535) to preview the commands.')}</p>}
        <div className="px4-control-buttons"><button className="px4-primary" type="submit" disabled={!!blocked || !mavlink}>{uiText('添加端口', 'Add Port')}</button><small>{uiText('本次飞控运行有效', 'Applies until PX4 restarts')}</small></div>
      </form> : selected === 'ekf2' ? <div className="px4-control-form">
        <h2>{ekf2Title}</h2>
        <p className="px4-muted">{uiText('通过 NSH 停止并重新启动 EKF2 模块。', 'Stop and start the EKF2 module through NSH.')}</p>
        <h3>{commandsTitle}</h3><pre>{controlCommands(ekf2).join('\n')}</pre>
        <p className="px4-control-note">{uiText('确认 EKF2 退出后才启动。重启期间，姿态与位置估计会暂时中断。', 'EKF2 is started after its exit is verified. Attitude and position estimation pause during the restart.')}</p>
        <div className="px4-control-buttons"><button className="px4-primary" type="button" disabled={!!blocked} onClick={() => prepare(ekf2, ekf2Title,
          uiText('确认退出后启动 EKF2。期间姿态与位置估计会暂时中断。', 'Start EKF2 once its exit is verified. Attitude and position estimation pause during the restart.'))}>{ekf2Title}</button></div>
      </div> : selected === 'ipv4' ? <form className="px4-control-form" onSubmit={event => {
        event.preventDefault();
        if (ipv4) prepare(ipv4, ipTitle, uiText(
          '将飞控 eth0 设为静态 IP {0}，保留子网掩码、网关和 DNS。飞控将重启，网口链路可能中断。',
          'Set PX4 eth0 to static IP {0}, keeping the netmask, gateway and DNS. PX4 will restart and the Ethernet link may drop.', ipv4.address));
      }}>
        <h2>{ipTitle}</h2>
        <div className="px4-control-fields">
          <label>{uiText('新的飞控 IPv4 地址', 'New PX4 IPv4 Address')}
            <input required inputMode="decimal" autoComplete="off" spellCheck={false}
              value={address} onChange={event => setAddress(event.target.value)} aria-invalid={!!address.trim() && !ipv4}/>
          </label>
        </div>
        <p className="px4-control-note">{uiText('适用于支持 netman 且装有可写 SD 卡的 PX4。保存后飞控会重启，工具箱会尝试重连并回读。',
          'Requires PX4 netman and a writable SD card. PX4 restarts after saving, then the toolbox attempts to reconnect and verify the address.')}</p>
        <h3>{commandsTitle}</h3>
        {ipv4 ? <pre>{controlCommands(ipv4).join('\n')}</pre>
          : <p className="px4-muted">{uiText('填写有效的单播 IPv4 地址后可预览命令。', 'Enter a valid unicast IPv4 address to preview the commands.')}</p>}
        <div className="px4-control-buttons"><button className="px4-primary" type="submit" disabled={!!blocked || !ipv4}>{ipTitle}</button></div>
      </form> : custom && <div className="px4-control-form">
        <h2>{custom.name}</h2>
        <h3>{commandsTitle}</h3><pre>{custom.commands.join('\n')}</pre>
        <div className="px4-control-buttons">
          <button className="px4-primary" type="button" disabled={!!blocked} onClick={() => prepare({ kind: 'custom', commands: custom.commands }, custom.name,
            uiText('在当前飞控的 NSH 会话中按顺序执行。', 'Run in order on the current PX4 NSH session.'))}>{uiText('执行动作', 'Run Action')}</button>
          <button type="button" onClick={() => { setError(''); setDraft({ id: custom.id, name: custom.name, commands: custom.commands.join('\n') }); }}>{uiText('编辑', 'Edit')}</button>
          <button type="button" onClick={() => removeAction(custom)}>{uiText('删除', 'Delete')}</button>
        </div>
      </div>}
      {error && <p role="alert">{error}</p>}

      <section className="px4-control-result" aria-label={uiText('最近一次执行', 'Latest Run')}>
        <div className="px4-control-heading"><h3>{uiText('最近一次执行', 'Latest Run')}</h3><small data-state={record?.outcome?.state}>{resultState}</small></div>
        <div role="status">{record ? <><small>{record.title} · {record.target}</small><p>{record.outcome?.message ?? record.command}</p></>
          : <p className="px4-muted">{uiText('执行后在这里显示核验结果与 NSH 回显。', 'Verification and NSH output appear here after execution.')}</p>}</div>
        {record?.output && <details><summary>{uiText('查看 NSH 回显', 'Show NSH Output')}</summary><pre>{record.output}</pre></details>}
      </section>
    </div>

    <dialog ref={dialog} className="px4-control-confirm" aria-labelledby="px4-control-confirm-title" onClose={() => setReview(undefined)}>
      {review && <>
        <h2 id="px4-control-confirm-title">{review.title}</h2>
        <p className="px4-muted">{review.targetLabel}</p>
        <p>{review.description}</p>
        <h3>{commandsTitle}</h3>
        <pre>{controlCommands(review.action).join('\n')}</pre>
        {reviewBlocked && <p role="status">{reviewBlocked}</p>}
        <div className="px4-control-buttons"><button type="button" autoFocus onClick={() => setReview(undefined)}>{uiText('取消', 'Cancel')}</button><button className="px4-primary" type="button" disabled={!!reviewBlocked} onClick={() => void confirm()}>{uiText('确认执行', 'Confirm and Run')}</button></div>
      </>}
    </dialog>
  </div>;
}
