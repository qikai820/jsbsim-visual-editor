import {originalFiles} from '../project/state';
import {captureProfile,rememberProfiles} from '../project/controllerBridge';
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { uiText } from '../i18n';
import { aborted, type Px4Connection } from '../px4/connection';
import { validateParameterEdit, type MetadataCatalog } from '../px4/metadata';
import {
  compareProfile, MAX_PARAMETER_FILE_BYTES, parseParameterFile,
  type ModelParameterDocument, type ParameterDifference, type ParameterProfile, type ProfileParameter,
} from '../px4/modelParameterSets';
import { formatParameterValue, normalizeParameterValue } from '../px4/protocol';
import { readParameter, readParameters, writeParameter, type Parameter } from '../px4/services';
import {
  getAircraftLibrary, isRemoteUploadEnabled, readModelParameterSets,
  saveModelParameterSets, simGetStatus, simInstanceSnapshot, type ModelParameterSets,
} from '../utils/tauriApi';
import { readFleetSlotBindings } from '../utils/fleetModelGroups';
import './Px4ModelParameterManagement.css';

type Props = {
  active: boolean;
  instance: string;
  connection: Px4Connection | null;
  getConnection: () => Px4Connection | null;
  bidirectional: boolean;
  busy: boolean;
  catalog?: MetadataCatalog;
  runExclusive: <T>(kind: string, task: (signal: AbortSignal) => Promise<T>) => Promise<T>;
  observeParameter: (parameter: Parameter) => void;
};
type Comparison = { token: string; profile: string; link: string; parameters: Parameter[]; forceWrite: boolean };
type Action = 'add' | 'import' | 'update';
const comparisonFilters = ['all', 'same', 'different', 'missing', 'incompatible'] as const;

const modelName = (name?: string) => name?.split('/').pop()?.replace(/\.xml$/i, '') || '';
const sameModel = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();
const linkKey = (link: Px4Connection | null) => link?.alive
  ? JSON.stringify([link.transport.sessionId, link.target.system, link.target.component, link.uid, link.heartbeatGeneration, link.bootGeneration, link.bytewise])
  : '';
const valueText = (parameter: ProfileParameter) => formatParameterValue(parameter.type === 9 ? Math.fround(parameter.value) : parameter.value, parameter.type);

function toggleSelection(selection: Set<string>, name: string) {
  const next = new Set(selection);
  if (next.has(name)) next.delete(name); else next.add(name);
  return next;
}

async function readRunningModel(instance: string): Promise<string> {
  const snapshot = await simInstanceSnapshot(instance);
  if (snapshot && (snapshot.age_ms ?? Infinity) <= 5000) {
    return ['running', 'paused', 'loading'].includes(snapshot.state || '') ? modelName(snapshot.model) : '';
  }
  if (Number(instance) !== 1) return '';
  const primary = await simGetStatus();
  return primary.connected && (primary.running || primary.state === 'loading') ? modelName(primary.model) : '';
}

export default function Px4ModelParameterManagement(props: Props) {
  const { active, instance, connection, bidirectional, catalog, busy } = props;
  const latest = useRef(props);
  latest.current = props;
  const [models, setModels] = useState<string[]>([]);
  const [running, setRunning] = useState('');
  const runningRef = useRef('');
  const [simulatorModel, setSimulatorModel] = useState<string>();
  const followedModel = useRef('');
  const refreshedFor = useRef('');
  const [model, setModel] = useState('');
  const [board, setBoard] = useState<ModelParameterSets>();
  const inputSource = useRef<{name:string;text:string}>();
  useEffect(()=>{if(board)rememberProfiles(board.document)},[board]);
  const [profileId, setProfileId] = useState('');
  const [comparison, setComparison] = useState<Comparison>();
  const [comparisonFilter, setComparisonFilter] = useState<(typeof comparisonFilters)[number]>('all');
  const [comparisonSelection, setComparisonSelection] = useState(new Set<string>());
  const [dialog, setDialog] = useState<Action>();
  const [draftName, setDraftName] = useState('');
  const [draftSource, setDraftSource] = useState<ParameterProfile['source']>('file');
  const [draftParameters, setDraftParameters] = useState<ProfileParameter[]>([]);
  const [draftLink, setDraftLink] = useState('');
  const [chosen, setChosen] = useState(new Set<string>());
  const [search, setSearch] = useState('');
  const [working, setWorking] = useState(false);
  const workingRef = useRef(false);
  const [loading, setLoading] = useState(false);
  const [reload, setReload] = useState(0);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [importResults, setImportResults] = useState<{ name: string; detail: string; verified: boolean }[]>([]);
  const dialogElement = useRef<HTMLDialogElement>(null);
  const writable = isRemoteUploadEnabled();
  const profile = board?.document.profiles.find(item => item.id === profileId);
  const dateLocale = uiText('zh-CN', 'en-US');
  const dateFormat = useMemo(() => new Intl.DateTimeFormat(dateLocale, {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }), [dateLocale]);
  const modifiedTime = (timestamp?: number) => {
    const date = new Date(timestamp ?? NaN);
    return Number.isFinite(date.getTime()) ? dateFormat.format(date) : uiText('时间未知', 'Unknown date');
  };
  const currentLink = linkKey(connection);
  const checked = comparison && profile && comparison.token === board?.token
    && comparison.profile === profile.id && comparison.link === currentLink ? comparison : undefined;
  const comparedParameters = checked?.parameters;
  const forceWrite = checked?.forceWrite ?? false;
  const bytewise = connection?.bytewise ?? true;
  const rows = useMemo(() => profile && comparedParameters ? compareProfile(profile, comparedParameters, bytewise, catalog) : [],
    [profile, comparedParameters, bytewise, catalog]);
  const differences = rows.filter(row => row.status === 'different');
  const selectedDifferences = differences.filter(row => comparisonSelection.has(row.saved.name));
  const reviewScope = selectedDifferences.length ? selectedDifferences : differences;
  const importCandidates = reviewScope.filter(row => !row.importError || (forceWrite && row.canForceImport));
  const mismatch = !!running && !!model && !sameModel(running, model);
  const canRead = !!currentLink && bidirectional;
  const locked = working || busy;
  const reviewUnavailable = locked ? uiText('请等待当前操作完成', 'Wait for the current operation to finish')
    : mismatch ? uiText('请切换到当前运行的模型', 'Select the running model')
    : !canRead ? uiText('请等待双向飞控连接就绪', 'Wait for a bidirectional PX4 connection')
    : !checked ? uiText('请先核对模型参数', 'Check the model parameters first')
    : !differences.length ? uiText('没有可处理的差异项', 'There are no differences to apply') : '';
  const importUnavailable = reviewUnavailable || (connection?.armed !== false ? uiText('请先确认飞控已上锁', 'Confirm that the flight controller is disarmed')
    : !importCandidates.length ? (reviewScope.some(row => row.canForceImport)
      ? uiText('可勾选“强制写入”以导入超出范围的值', 'Enable Force write to import out-of-range values')
      : uiText('当前范围内没有可导入的参数', 'There are no eligible parameters to import')) : '');
  const updateUnavailable = reviewUnavailable || (!writable
    ? uiText('请在本地设置中开启“允许写入仿真机模型”', 'Enable simulator model writes in Local Settings') : '');
  const updating = dialog === 'update';
  const reviewing = dialog === 'import' || updating;
  const reviewCandidates = updating ? reviewScope : importCandidates;
  const selectedReviewRows = reviewCandidates.filter(row => chosen.has(row.saved.name));
  const forcedReviewCount = dialog === 'import' && forceWrite ? selectedReviewRows.filter(row => row.canForceImport).length : 0;
  const chosenCount = reviewing ? selectedReviewRows.length : chosen.size;
  const duplicateName = !!board?.document.profiles.some(item => item.name === draftName.trim());

  const selectModel = useCallback((id: string) => {
    setModel(id);
    setBoard(undefined);
    setProfileId('');
    setComparison(undefined);
    setImportResults([]);
    setError('');
    setNotice('');
  }, []);

  useEffect(() => {
    if (!active) {
      followedModel.current = '';
      refreshedFor.current = '';
      setSimulatorModel(undefined);
      return;
    }
    let cancelled = false;
    let timer: number | undefined;
    const refreshRunning = async () => {
      const name = await readRunningModel(instance).catch(() => null);
      if (cancelled) return;
      if (name !== null) {
        runningRef.current = name;
        setRunning(name);
      }
      const slot = String(instance).padStart(2, '0');
      setSimulatorModel(runningRef.current || modelName(readFleetSlotBindings()[slot]));
      timer = window.setTimeout(refreshRunning, 2000);
    };
    void refreshRunning();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [active, instance]);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    setLoading(true);
    setError('');
    void getAircraftLibrary().then(items => {
      if (cancelled) return;
      const ids = [...new Set<string>(items.filter(item => item.remote).map(item => item.id).filter(id => typeof id === 'string' && id))];
      setModels(ids);
    }).catch(failure => {
      if (!cancelled) setError(String(failure));
    }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [active, instance, reload]);

  useEffect(() => {
    if (!active || loading || locked || dialog || simulatorModel === undefined) return;
    const match = models.find(id => sameModel(id, simulatorModel));
    if (simulatorModel && !match && models.length && refreshedFor.current !== simulatorModel) {
      refreshedFor.current = simulatorModel;
      setReload(value => value + 1);
      return;
    }
    if (match && match !== followedModel.current) {
      followedModel.current = match;
      if (match !== model) selectModel(match);
    } else if (!models.includes(model) && model !== (models[0] || '')) {
      selectModel(models[0] || '');
    }
  }, [active, dialog, loading, locked, model, models, selectModel, simulatorModel]);

  useEffect(() => {
    if (!active || !model) return;
    let cancelled = false;
    setBoard(undefined);
    setProfileId('');
    setComparison(undefined);
    void readModelParameterSets(model).then(saved => {
      if (cancelled) return;
      setBoard(saved);
      setProfileId(saved.document.defaultId || '');
    }).catch(failure => { if (!cancelled) setError(String(failure)); });
    return () => { cancelled = true; };
  }, [active, model, reload]);

  useEffect(() => {
    const element = dialogElement.current;
    if (!element) return;
    if (dialog && active && !element.open) element.showModal();
    if ((!dialog || !active) && element.open) element.close();
    if (dialog && !active) setDialog(undefined);
  }, [active, dialog]);

  function selectProfile(id: string) {
    setProfileId(id);
    setComparison(undefined);
    setImportResults([]);
    setNotice('');
    setError('');
  }

  async function perform(task: () => Promise<void>) {
    if (workingRef.current) return;
    workingRef.current = true;
    setWorking(true);
    setError('');
    setNotice('');
    try { await task(); }
    catch (failure) { setError(String(failure)); }
    finally { workingRef.current = false; setWorking(false); }
  }

  function requireLink(link: Px4Connection | null, expected: string, disarmed = false): Px4Connection {
    if (!link || !expected || latest.current.getConnection() !== link || !latest.current.bidirectional || linkKey(link) !== expected) {
      throw Error(uiText('飞控连接已变化，请重新核对', 'The flight controller connection changed. Check the parameter set again.'));
    }
    if (disarmed && link.armed !== false) throw Error(uiText('请先确认飞控已上锁', 'Confirm that the flight controller is disarmed.'));
    return link;
  }

  async function requireModelMatch() {
    const actual = await readRunningModel(instance);
    runningRef.current = actual;
    ensureModelMatch();
  }

  function ensureModelMatch() {
    const actual = runningRef.current;
    if (actual && !sameModel(actual, model)) {
      throw Error(uiText('实例 {0} 正在运行 {1}，当前选中 {2}', 'Instance {0} is running {1}; {2} is selected.', instance, actual, model));
    }
    if (latest.current.instance !== instance) throw Error(uiText('仿真实例已变化，请重新核对', 'The simulator instance changed. Check again.'));
  }

  function readController() {
    return props.runExclusive('model-parameters-read', async signal => {
      const link = requireLink(connection, currentLink);
      const parameters = await readParameters(link, (received, expected) => {
        if (expected !== null) setNotice(uiText('正在读取飞控参数 {0}/{1}…', 'Reading flight controller parameters {0}/{1}…', received.length, expected));
      }, signal);
      requireLink(link, currentLink);
      return parameters;
    });
  }

  function checkProfile() {
    if (!board || !profile) return;
    setComparison(undefined);
    setComparisonFilter('all');
    setComparisonSelection(new Set());
    setImportResults([]);
    void perform(async () => {
      const saved = await readModelParameterSets(model);
      if (saved.token !== board.token) {
        setBoard(saved);
        setProfileId(saved.document.profiles.some(item => item.id === profile.id) ? profile.id : saved.document.defaultId || '');
        throw Error(uiText('模型参数集已在仿真机上变化，已重新加载。请再次核对。', 'The simulator parameter sets changed and have been reloaded. Check again.'));
      }
      const parameters = await readController();
      setComparison({ token: board.token, profile: profile.id, link: currentLink, parameters, forceWrite: false });
      setNotice(uiText('已核对「{0}」', 'Checked “{0}”.', profile.name));
    });
  }

  async function saveDocument(document: ModelParameterDocument, note: string, selection: string) {
    if (!board || document.model !== model) return;
    const saved = await saveModelParameterSets(document, board.token, note);
    setBoard(saved);
    setProfileId(selection);
    setComparison(undefined);
    setImportResults([]);
    const revision = saved.revision?.number;
    setNotice(revision ? uiText('已保存到仿真机 · 模型版本 v{0}', 'Saved to the simulator · model version v{0}', revision) : uiText('已保存到仿真机', 'Saved to the simulator.'));
  }

  function setDefault() {
    if (!board || !profile) return;
    void perform(() => saveDocument({ ...board.document, defaultId: profile.id },
      uiText('设为默认 PX4 参数集「{0}」', 'Set default PX4 parameter set “{0}”', profile.name), profile.id));
  }

  function openAdd() {
    setDialog('add');
    setDraftName('');
    setSearch('');
    setDraftSource('file');
    setDraftParameters([]);
    setDraftLink('');
    setChosen(new Set());
    setNotice('');
    setError('');
  }

  function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    setDraftParameters([]);
    setChosen(new Set());
    void perform(async () => {
      if (file.size > MAX_PARAMETER_FILE_BYTES) throw Error(uiText('参数文件超过 2 MiB', 'The parameter file exceeds 2 MiB.'));
      const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await file.arrayBuffer());
      const parameters = parseParameterFile(text);
      inputSource.current={name:file.name,text};
      setDraftParameters(parameters);
      setChosen(new Set(parameters.map(parameter => parameter.name)));
      setDraftName(name => name || Array.from(file.name.replace(/\.params$/i, '')).slice(0, 64).join(''));
    });
  }

  function capture() {
    setDraftParameters([]);
    setChosen(new Set());
    void perform(async () => {
      await requireModelMatch();
      const captured = await readController();
      const supported = captured.filter(parameter => [1, 2, 3, 4, 5, 6, 9].includes(parameter.type));
      setDraftParameters(supported.map(({ name, type, value }) => ({ name, type, value: normalizeParameterValue(value, type) }))
        .sort((a, b) => a.name.localeCompare(b.name)));
      setDraftLink(currentLink);
      setNotice(supported.length === captured.length ? '' : uiText('已跳过 {0} 个不支持的参数类型条目', 'Skipped {0} entries with unsupported parameter types.', captured.length - supported.length));
    });
  }

  function addProfile() {
    const name = draftName.trim();
    if (!board || !name || duplicateName || !chosen.size) return;
    const item: ParameterProfile = {
      id: crypto.randomUUID(), name, source: draftSource,
      parameters: draftParameters.filter(parameter => chosen.has(parameter.name)),
    };
    const document = board.document;
    void perform(async () => {
      if (draftSource === 'controller') {
        requireLink(connection, draftLink);
        await requireModelMatch();
        requireLink(connection, draftLink);
      }
      await saveDocument({ ...document, defaultId: document.defaultId || item.id, profiles: [...document.profiles, item] },
        uiText('添加 PX4 参数集「{0}」', 'Add PX4 parameter set “{0}”', name), item.id);
      if(draftSource==='file'&&inputSource.current){
        originalFiles.set(item.id,inputSource.current);
        rememberProfiles({...document,defaultId:document.defaultId || item.id,profiles:[...document.profiles,item]});
      }
      setDialog(undefined);
    });
  }

  function captureToProject(){
    if(!model||!connection)return;
    const name=prompt(uiText('工程参数集名称','Project profile name'),'PX4 '+new Date().toISOString().slice(0,19))?.trim();
    if(!name)return;
    void perform(async()=>{
      await requireModelMatch();
      const values=await readController();
      requireLink(connection,currentLink);
      const id=crypto.randomUUID();
      const item:ParameterProfile={id,name,source:'controller',updatedAtMs:Date.now(),
        parameters:values.filter(p=>[1,2,3,4,5,6,9].includes(p.type)).map(({name,type,value})=>({name,type,value:normalizeParameterValue(value,type)}))};
      await captureProfile({model,profile:item,firmware:connection.version,target:[connection.target.system,connection.target.component]});
      setNotice(uiText('已收录到本地工程，请保存工程。','Captured locally. Save the project to persist.'));
    });
  }

  function openReview(action: 'import' | 'update') {
    const candidates = action === 'import' ? importCandidates : reviewScope;
    setChosen(new Set(selectedDifferences.length ? candidates.map(row => row.saved.name) : []));
    setSearch('');
    setError('');
    setDialog(action);
  }

  function checkUnchanged(row: ParameterDifference, actual: Parameter) {
    if (!row.live || actual.type !== row.live.type || actual.value !== row.live.value) {
      throw Error(uiText('{0} 在预览后已变化，请重新核对', '{0} changed since the preview. Check again.', row.saved.name));
    }
  }

  function confirmReview() {
    if (!board || !profile || !checked || !reviewing) return;
    const selectedRows = selectedReviewRows;
    if (!selectedRows.length || (updating ? updateUnavailable : importUnavailable)) return;
    setDialog(undefined);
    setComparison(undefined);
    setImportResults([]);
    void perform(() => props.runExclusive(updating ? 'model-parameters-update' : 'model-parameters-import', async signal => {
      await requireModelMatch();
      const link = requireLink(connection, checked.link, !updating);
      const refreshed = new Map<string, Parameter>();
      for (const row of selectedRows) {
        requireLink(link, checked.link, !updating);
        const actual = await readParameter(link, row.saved.name, signal);
        checkUnchanged(row, actual);
        refreshed.set(actual.name, actual);
      }
      const fresh = await readModelParameterSets(model);
      if (fresh.token !== board.token) throw Error(uiText('仿真机参数集已变化，请重新核对', 'The simulator parameter set changed. Check again.'));
      await requireModelMatch();
      aborted(signal);
      requireLink(link, checked.link, !updating);
      if (updating) {
        const updated = { ...profile, parameters: profile.parameters.map(parameter =>
          refreshed.has(parameter.name) ? { ...parameter, value: refreshed.get(parameter.name)!.value } : parameter) };
        await saveDocument({ ...board.document, profiles: board.document.profiles.map(item => item.id === profile.id ? updated : item) },
          uiText('更新 PX4 参数集「{0}」', 'Update PX4 parameter set “{0}”', profile.name), profile.id);
        return;
      }
      const results: typeof importResults = [];
      for (const row of selectedRows) {
        setNotice(uiText('正在核对并写入 {0}（{1}/{2}）…', 'Checking and writing {0} ({1}/{2})…',
          row.saved.name, results.length + 1, selectedRows.length));
        let attempted = false;
        try {
          const actual = await readParameter(requireLink(link, checked.link, true), row.saved.name, signal);
          checkUnchanged(row, actual);
          const metadata = latest.current.catalog;
          const meta = metadata?.source.matched ? metadata.get(actual.name) : undefined;
          const value = validateParameterEdit(row.saved.value, actual.type, link.bytewise, meta, {
            skipMetadataRange: forceWrite && row.canForceImport,
          });
          await writeParameter(link, actual, value, signal, props.observeParameter, () => {
            requireLink(link, checked.link, true);
            ensureModelMatch();
            attempted = true;
          });
          results.push({ name: actual.name, verified: true, detail: meta?.rebootRequired
            ? uiText('已回读 · 需重启后生效', 'Verified · restart required') : uiText('已回读确认', 'Verified by readback') });
        } catch (failure) {
          results.push({ name: row.saved.name, verified: false, detail: (attempted
            ? uiText('写入结果待确认', 'Write outcome unconfirmed') : uiText('写入前停止', 'Stopped before sending')) + ' · ' + String(failure) });
          break;
        }
      }
      setImportResults(results);
      setNotice(uiText('已回读确认 {0}/{1} 项，未执行 {2} 项。再次操作前请重新核对。', 'Verified {0}/{1} writes, {2} not attempted. Check the parameter set again before continuing.',
        results.filter(result => result.verified).length, selectedRows.length, selectedRows.length - results.length));
    }));
  }

  const toggle = (name: string) => setChosen(previous => toggleSelection(previous, name));
  const reviewRows = reviewCandidates.filter(row => row.saved.name.toLowerCase().includes(search.toLowerCase()));
  const addRows = draftParameters.filter(parameter => parameter.name.toLowerCase().includes(search.toLowerCase()));
  const activeNames = dialog === 'add' ? addRows.map(row => row.name) : reviewRows.map(row => row.saved.name);
  const statusText = {
    all: uiText('全部', 'All'),
    same: uiText('一致', 'Match'), different: uiText('不同', 'Different'),
    missing: uiText('飞控缺少', 'Missing on PX4'), incompatible: uiText('类型不符', 'Type mismatch'),
  };
  const counts = { all: rows.length, same: 0, different: 0, missing: 0, incompatible: 0 };
  for (const row of rows) counts[row.status]++;
  const visibleRows = comparisonFilter === 'all' ? rows : rows.filter(row => row.status === comparisonFilter);

  return <div className="px4-model-params" hidden={!active}>
    <div className="px4-model-params-controls">
      <label>{uiText('当前管理模型', 'Model')}<select aria-label={uiText('当前管理模型', 'Model')} value={model} disabled={locked || loading || !models.length}
        onChange={event => selectModel(event.target.value)}>
        {!models.length && <option value="">{uiText('无可用模型', 'No models available')}</option>}
        {models.map(id => <option key={id} value={id}>{id}</option>)}
      </select></label>
      <div className="px4-model-params-profile">
        {profile && board ? <label>{uiText('候选参数集', 'Parameter set')}<select aria-label={uiText('候选参数集', 'Parameter set')} value={profile.id}
          disabled={locked} onChange={event => selectProfile(event.target.value)}>
          {board.document.profiles.map(item => <option key={item.id} value={item.id}>
            {item.name}{item.id === board.document.defaultId ? uiText('（默认）', ' (Default)') : ''}
            {uiText(' · {0} 项 · {1}', ' · {0} entries · {1}', item.parameters.length, modifiedTime(item.updatedAtMs))}
          </option>)}
        </select></label> : <b>{board ? uiText('尚未添加参数集', 'No parameter sets yet') : uiText('等待模型参数集', 'Waiting for parameter sets')}</b>}
      </div>
      <div className="px4-model-params-buttons">
        <button type="button" title={uiText('重新加载模型参数集', 'Reload model parameter sets')} disabled={locked || loading}
          onClick={() => { setReload(value => value + 1); setImportResults([]); setNotice(''); }}>{uiText('重新加载', 'Reload')}</button>
        {model && <button type="button" disabled={locked || !canRead || mismatch} onClick={captureToProject}>{uiText('读取到工程','Capture to project')}</button>}
        {board && board.document.profiles.length > 1 && <button type="button" disabled={locked || !writable || profileId === board.document.defaultId} onClick={setDefault}>{uiText('设为默认', 'Set as default')}</button>}
        <button type="button" disabled={locked || !board || !writable} onClick={openAdd}>{uiText('添加参数集', 'Add parameter set')}</button>
      </div>
      <div className="px4-model-params-buttons px4-model-params-actions">
        <button type="button" title={importUnavailable || uiText('模型 → 飞控', 'Model → PX4')} disabled={!!importUnavailable} onClick={() => openReview('import')}>{uiText('模型参数导入', 'Import model parameters')}</button>
        <button type="button" className="px4-primary" title={uiText('读取飞控并比较', 'Read and compare')} disabled={locked || !profile || !canRead} onClick={checkProfile}>{uiText('模型参数核对', 'Check model parameters')}</button>
        <button type="button" title={updateUnavailable || uiText('飞控 → 模型', 'PX4 → Model')} disabled={!!updateUnavailable} onClick={() => openReview('update')}>{uiText('模型参数更新', 'Update model parameters')}</button>
      </div>
    </div>
    <div className="px4-model-params-context px4-muted">
      <div className="px4-model-params-target">
        <span>{uiText('运行模型', 'Running model')} <b>{running || '—'}</b> · {uiText('实例 {0}', 'Instance {0}', instance)}</span>
        <span>{uiText('目标飞控', 'Flight controller')} <b>{currentLink && connection ? `SYS ${connection.target.system} / COMP ${connection.target.component}` : '—'}</b>
          {currentLink && (connection?.armed === false ? uiText(' · 已上锁', ' · Disarmed') : uiText(' · 已解锁', ' · Armed'))}</span>
      </div>
      {profile && <small className="px4-model-params-profile-meta">
        {profile.source === 'file' ? uiText('创建来源 参数文件', 'Created from parameter file') : uiText('创建来源 飞控读取', 'Read from PX4')}
        {uiText(' · 最后修改 {0}', ' · Last modified {0}', modifiedTime(profile.updatedAtMs))}
        {board?.revision?.number && uiText(' · 模型版本 v{0}', ' · Model version v{0}', board.revision.number)}
      </small>}
      {!dialog && notice && <small role="status">{notice}</small>}
    </div>
    {!writable && <small className="px4-muted">{uiText('在本地设置中开启“允许写入仿真机模型”后可添加、更新或设置默认项。', 'Enable simulator model writes in Local Settings to add, update, or set a default.')}</small>}
    {mismatch && <small className="px4-error-text">{uiText('运行模型与管理模型不同。可核对，写入和采集操作需先切换到对应模型。', 'The running model differs from the selected model. Check is available; switch models before writing or capturing.')}</small>}
    {!dialog && error && <p role="alert" className="px4-error-text">{error}</p>}
    {!!importResults.length && <ul className="px4-model-params-results" aria-label={uiText('导入结果', 'Import results')}>
      {importResults.map(result => <li key={result.name} className={result.verified ? undefined : 'px4-error-text'}><code>{result.name}</code> {result.detail}</li>)}
    </ul>}
    <section className="px4-model-params-comparison" aria-label={uiText('核对结果', 'Comparison results')}>
      <div className="px4-model-params-comparison-tools">
        <h3>{uiText('核对结果', 'Comparison results')}</h3>
        {checked && <>
          <div className="px4-model-params-filters" role="group" aria-label={uiText('核对结果分类', 'Comparison categories')}>
            {comparisonFilters.map(status => <button key={status} type="button" aria-pressed={comparisonFilter === status}
              onClick={() => setComparisonFilter(status)}>{statusText[status]} {counts[status]}</button>)}
          </div>
          <div className="px4-model-params-buttons px4-model-params-selection">
            <button type="button" disabled={locked || selectedDifferences.length === differences.length}
              onClick={() => setComparisonSelection(new Set(differences.map(row => row.saved.name)))}>{uiText('全选不同参数', 'Select all differing parameters')}</button>
            <button type="button" disabled={locked || !selectedDifferences.length}
              onClick={() => setComparisonSelection(new Set())}>{uiText('清空选择', 'Clear selection')}</button>
            <small className="px4-muted" role="status">{uiText('已选 {0} 项', '{0} selected', selectedDifferences.length)}</small>
            <label className="px4-model-params-force-write" title={uiText('允许尝试写入超出元数据范围的模型值', 'Allow attempts to write model values outside the metadata range')}>
              <input type="checkbox" checked={forceWrite} disabled={locked || !differences.some(row => row.canForceImport)}
                onChange={event => setComparison({ ...checked, forceWrite: event.target.checked })} />
              {uiText('强制写入', 'Force write')}
            </label>
          </div>
        </>}
      </div>
      {checked ?
        <div key={comparisonFilter} className="px4-table-scroll"><table><thead><tr>
          <th aria-label={uiText('选择', 'Select')} /><th>{uiText('参数', 'Parameter')}</th><th>{uiText('模型值', 'Model value')}</th><th>{uiText('飞控值', 'PX4 value')}</th><th>{uiText('结果', 'Result')}</th>
        </tr></thead><tbody>
          {visibleRows.map(row => <tr key={row.saved.name} className={comparisonSelection.has(row.saved.name) ? 'selected' : undefined}>
            <td><input type="checkbox" aria-label={uiText('选择 {0}', 'Select {0}', row.saved.name)}
              checked={comparisonSelection.has(row.saved.name)} disabled={locked || row.status !== 'different'}
              onChange={() => setComparisonSelection(previous => toggleSelection(previous, row.saved.name))} /></td>
            <td><code>{row.saved.name}</code></td><td>{valueText(row.saved)}</td><td>{row.live ? valueText(row.live) : '—'}</td>
            <td>{statusText[row.status]}{row.importError && <small className="px4-muted" title={row.importError}> · {forceWrite && row.canForceImport
              ? uiText('可强制写入', 'Force write available') : uiText('不可写入', 'Read only / invalid')}</small>}</td>
          </tr>)}
          {!visibleRows.length && <tr><td colSpan={5} className="px4-muted">{uiText('此分类没有参数', 'No parameters in this category')}</td></tr>}
        </tbody></table></div>
      : <p className="px4-muted">
        {profile ? uiText('选择或切换参数集后，点击“模型参数核对”。', 'Check the model parameters after selecting a parameter set.') : uiText('添加第一套参数后即可核对。', 'Add a parameter set to get started.')}
      </p>}
    </section>
    <dialog ref={dialogElement} className="px4-model-params-dialog" aria-labelledby="px4-profile-dialog-title"
      onCancel={event => { event.preventDefault(); if (!working) setDialog(undefined); }}>
      <div className="px4-model-params-dialog-content">
        <h2 id="px4-profile-dialog-title">{dialog === 'add' ? uiText('添加参数集', 'Add parameter set') : updating
          ? uiText('模型参数更新', 'Update model parameters') : uiText('模型参数导入', 'Import model parameters')}</h2>
        <p className="px4-muted">{model}{reviewing && profile && ` · ${profile.name} · SYS ${connection?.target.system} / COMP ${connection?.target.component}`}</p>
        {dialog === 'add' && <>
          <label>{uiText('参数集名称', 'Parameter set name')}<input type="text" value={draftName} maxLength={64} disabled={working} onChange={event => setDraftName(event.target.value)} /></label>
          {duplicateName && <small className="px4-error-text">{uiText('该模型已有同名参数集', 'This model already has a parameter set with that name.')}</small>}
          <label>{uiText('参数来源', 'Parameter source')}<select value={draftSource} disabled={working} onChange={event => {
            setDraftSource(event.target.value as ParameterProfile['source']); setDraftParameters([]); setChosen(new Set()); setDraftLink(''); setSearch(''); setNotice(''); setError('');
          }}>
            <option value="file">{uiText('QGC 参数文件', 'QGC parameter file')}</option><option value="controller">{uiText('当前飞控', 'Current flight controller')}</option>
          </select></label>
          {draftSource === 'file' ? <label>{uiText('选择 .params 文件', 'Choose .params file')}<input type="file" accept=".params,.param,.txt" disabled={working} onChange={chooseFile} /></label>
            : <button type="button" disabled={locked || !canRead || mismatch} onClick={capture}>{uiText('读取当前飞控参数', 'Read current flight controller parameters')}</button>}
        </>}
        {reviewing && <p>{updating ? uiText('保存勾选的飞控值并提交模型版本。', 'Save the selected PX4 values and commit a model version.')
          : uiText('将勾选的模型值写入目标飞控并逐项回读。', 'Write the selected model values to the target and verify each by readback.')}</p>}
        {forcedReviewCount > 0 && <small className="px4-muted">
          {uiText('将尝试强制写入 {0} 项。飞控仍可能拒绝写入。', 'Force write will be attempted for {0} entries. PX4 may still reject them.', forcedReviewCount)}
        </small>}
        {dialog === 'import' && reviewScope.length > importCandidates.length && <small className="px4-muted">
          {uiText('预览已跳过 {0} 项不可写入的参数。', 'The preview excludes {0} parameters that cannot be written to PX4.', reviewScope.length - importCandidates.length)}
        </small>}
        {!!(dialog === 'add' ? draftParameters.length : reviewing) && <>
          <div className="px4-model-params-buttons">
            <input type="search" aria-label={uiText('筛选参数名称', 'Filter parameter names')} placeholder={uiText('筛选参数名称', 'Filter parameter names')}
              disabled={working} value={search} onChange={event => setSearch(event.target.value)} />
            {dialog === 'add' && <button type="button" disabled={working || chosen.size === draftParameters.length}
              onClick={() => setChosen(new Set(draftParameters.map(parameter => parameter.name)))}>{uiText('全选', 'Select all')}</button>}
            <button type="button" disabled={working || !activeNames.length} onClick={() => setChosen(previous => new Set([...previous, ...activeNames]))}>{uiText('选中显示项', 'Select shown')}</button>
            <button type="button" disabled={working || !chosen.size} onClick={() => setChosen(new Set())}>{uiText('清空选择', 'Clear selection')}</button>
            <small>{uiText('已选 {0} 项', '{0} selected', chosenCount)}</small>
          </div>
          <div className="px4-model-params-review">
            {dialog === 'add' ? addRows.map(parameter => <label key={parameter.name}>
              <input type="checkbox" checked={chosen.has(parameter.name)} disabled={working} onChange={() => toggle(parameter.name)} />
              <code>{parameter.name}</code><span>{valueText(parameter)}</span>
            </label>) : reviewRows.map(row => row.live && <label key={row.saved.name}>
              <input type="checkbox" checked={chosen.has(row.saved.name)} disabled={working} onChange={() => toggle(row.saved.name)} />
              <code>{row.saved.name}
                {!updating && forceWrite && row.canForceImport && <small className="px4-muted"> · {uiText('强制写入', 'Force write')}</small>}
                {!updating && row.rebootRequired && <small className="px4-muted"> · {uiText('需重启', 'Restart required')}</small>}
              </code>
              <span>{updating ? `${valueText(row.saved)} → ${valueText(row.live)}` : `${valueText(row.live)} → ${valueText(row.saved)}`}</span>
            </label>)}
          </div>
        </>}
        {error && <p role="alert" className="px4-error-text">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        <div className="px4-model-params-buttons px4-model-params-dialog-actions">
          <button type="button" disabled={working} onClick={() => setDialog(undefined)}>{uiText('取消', 'Cancel')}</button>
          <button type="button" className="px4-primary" disabled={locked || !chosenCount || (dialog === 'add'
            ? !writable || !draftName.trim() || duplicateName || (draftSource === 'controller' && (draftLink !== currentLink || mismatch))
            : !!(updating ? updateUnavailable : importUnavailable))}
            onClick={dialog === 'add' ? addProfile : confirmReview}>
            {dialog === 'add' ? uiText('保存参数集', 'Save parameter set') : updating ? uiText('确认保存并留版', 'Save and create version') : uiText('确认写入飞控', 'Confirm write to PX4')}
          </button>
        </div>
      </div>
    </dialog>
  </div>;
}
