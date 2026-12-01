import { useState, type FormEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { requestToolboxIdentificationEdit } from '../flight-test/windowBridge';
import { editIdentificationModel, type IdentificationEditResponse } from '../utils/modelIdentificationEditor';
import type { Identification, IdentificationChangePreview, IdentificationRange } from '../utils/modelIdentificationApply';
import './Px4ModelIdentification.css';

const rangeText = (range: IdentificationRange, digits: number) =>
  `${range.min.toFixed(digits)}–${range.max.toFixed(digits)}`;

function ChangePreview({ overview, busy, applied, confirm, cancel }: {
  overview: IdentificationChangePreview; busy: boolean; applied: string; confirm: () => void; cancel: () => void;
}) {
  const [tableOpen, setTableOpen] = useState(false);
  const inputChanges = overview.inputs.filter(row => row.before !== row.after);
  return <section className="px4-identification-preview" aria-label="模型变更预览">
    <header><h4>模型变更预览</h4>
      {!applied && <div className="px4-identification-actions">
        <button type="button" disabled={busy} onClick={cancel}>关闭预览</button>
        {overview.changed && <button className="px4-primary" type="button" disabled={busy} onClick={confirm}>
          {busy ? '正在应用…' : '确认应用'}
        </button>}
      </div>}
    </header>
    <p><b>{overview.model}</b> · <code>{overview.path}</code></p>
    {applied ? <p role="status">已应用到 {applied} 的本地模型。可在主窗口保存工程或同步 XML。</p>
      : !overview.changed ? <p role="status">当前模型已采用此修正。</p> : null}
    <table aria-label="模型参数原值与将修改的值">
      <thead><tr><th>模型参数</th><th>原值</th><th>{applied ? '已应用值' : '将修改为'}</th></tr></thead>
      <tbody>
        <tr><th scope="row">默认母线电压</th><td>{overview.voltageBefore === null ? '未配置' : overview.voltageBefore + ' V'}</td><td>{overview.voltageAfter} V</td></tr>
        {inputChanges.map(row => <tr key={row.motor}><th scope="row">电机 {row.motor} 输入</th>
          <td><code>{row.before}</code></td><td><code>{row.after}</code></td></tr>)}
        {overview.thrust.map(row => <tr key={row.command}><th scope="row">单组静推力 · 指令 {row.command.toFixed(4)}</th>
          <td>{row.beforeN.toFixed(3)} N</td><td>{row.afterN.toFixed(3)} N</td></tr>)}
      </tbody>
    </table>
    <p>静推力按同一母线电压 {overview.voltageAfter} V、模型基准海拔 {overview.altitudeM.toFixed(0)} m 估算。</p>
    {!!overview.dutyChanges.length && <details onToggle={event => setTableOpen(event.currentTarget.open)}>
      <summary>查看占空比查表变更（{overview.dutyChanges.length} 项，四组共用）</summary>
      {tableOpen && <div className="px4-identification-table-scroll"><table>
        <thead><tr><th>电机指令</th><th>电压（V）</th><th>原占空比</th><th>{applied ? '已应用占空比' : '新占空比'}</th></tr></thead>
        <tbody>{overview.dutyChanges.map(row => <tr key={`${row.command}-${row.voltage}`}>
          <td>{row.command.toFixed(6)}</td><td>{row.voltage.toFixed(6)}</td>
          <td>{row.before.toFixed(9)}</td><td>{row.after.toFixed(9)}</td>
        </tr>)}</tbody>
      </table></div>}
    </details>}
  </section>;
}

export default function Px4ModelIdentification({ nativeWindow = false }: { nativeWindow?: boolean }) {
  const [address, setAddress] = useState('');
  const [mass, setMass] = useState('');
  const [result, setResult] = useState<Identification | null>(null);
  const [running, setRunning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [preview, setPreview] = useState<Extract<IdentificationEditResponse, { action: 'preview' }> | null>(null);
  const [applying, setApplying] = useState<'preview' | 'apply' | null>(null);
  const [applied, setApplied] = useState('');
  const disabled = running || saving || applying !== null;
  const edit = nativeWindow ? requestToolboxIdentificationEdit : editIdentificationModel;

  const clearResult = () => {
    setResult(null);
    setPreview(null);
    setApplied('');
    setError('');
    setSaved('');
  };

  const identify = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (disabled || !address.trim()) return;
    setRunning(true);
    clearResult();
    try {
      setResult(await invoke<Identification>('identify_flight_model', {
        address: address.trim(),
        flightMassKg: mass ? Number(mass) : null,
      }));
    } catch (e) {
      setError(String(e));
    } finally {
      setRunning(false);
    }
  };

  const exportParameters = async () => {
    if (!result?.vertical_model || disabled) return;
    setSaving(true);
    setError('');
    setSaved('');
    try {
      const path = await invoke<string | null>('save_flight_model_identification', {
        text: JSON.stringify(result, null, 2) + '\n',
      });
      if (path) setSaved(path);
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  const previewModel = async () => {
    if (!result?.vertical_model || disabled) return;
    setApplying('preview');
    setPreview(null);
    setApplied('');
    setError('');
    try {
      const response = await edit({ action: 'preview', result });
      if (response.action === 'preview') setPreview(response);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setApplying(null);
    }
  };

  const applyModel = async () => {
    if (!preview?.overview.changed || disabled || applied) return;
    setApplying('apply');
    setError('');
    try {
      const response = await edit({ action: 'apply', token: preview.token });
      if (response.action === 'apply') setApplied(response.model);
    } catch (e) {
      setPreview(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setApplying(null);
    }
  };

  const model = result?.vertical_model;
  return <div className="px4-identification">
    <form className="px4-identification-card" onSubmit={identify} aria-busy={running}>
      <h3>MorphQuad2 模型辨识</h3>
      <p>从机架 19002 的实飞日志修正近悬停推力。</p>
      <div className="px4-identification-inputs">
        <label>
          Flight Review 日志地址
          <input type="url" placeholder="https://review.example/plot_app?log=…" value={address}
            onChange={event => { setAddress(event.target.value); clearResult(); }} required disabled={disabled} />
        </label>
        <label>
          实飞起飞质量（kg，可选）
          <input type="number" min="0.001" step="any" placeholder="6.8（设计值）" value={mass}
            onChange={event => { setMass(event.target.value); clearResult(); }} disabled={disabled} />
        </label>
        <button className="px4-primary" type="submit" disabled={disabled || !address.trim()}>
          {running ? '正在辨识…' : '生成修正参数'}
        </button>
      </div>
      {running && <p role="status">正在下载 ULog 并检验推力修正。</p>}
    </form>
    {error && <div className="px4-notice error" role="alert">{error}</div>}
    {result && <section className="px4-identification-card" aria-label="辨识结果">
      <header>
        <h3>辨识结果</h3>
        {model && <div className="px4-identification-actions">
          <button type="button" disabled={disabled} onClick={() => void exportParameters()}>
            {saving ? '正在导出…' : '导出参数 JSON'}
          </button>
          <button className="px4-primary" type="button" disabled={disabled} onClick={() => void previewModel()}>
            {applying === 'preview' ? '正在比较…' : '应用到模型'}
          </button>
        </div>}
      </header>
      <p role="status">{model
        ? '留出数据验证通过，已生成近悬停推力参数。'
        : '留出数据的误差降幅未达到 2%，本次未生成修正参数。'}</p>
      <dl>
        {model && <>
          <div><dt>参考电压下的推力倍率</dt><dd>{model.scale.toFixed(4)} ×</dd></div>
          <div><dt>参考电压</dt><dd>{model.voltage_ref_v.toFixed(1)} V</dd></div>
        </>}
        <div><dt>留出段垂直比力 RMSE</dt><dd>{result.validation.baseline_rmse_m_s2.toFixed(3)}
          {' → '}{result.validation.corrected_rmse_m_s2.toFixed(3)} m/s²</dd></div>
        <div><dt>有效拟合 / 留出数据</dt><dd>{result.validation.fit_windows}
          {' / '}{result.validation.holdout_windows} 秒</dd></div>
        <div><dt>拟合电机指令范围</dt><dd>{rangeText(result.motor_command, 3)}</dd></div>
        <div><dt>拟合母线电压范围</dt><dd>{rangeText(result.bus_voltage_v, 2)} V</dd></div>
        <div><dt>质量</dt><dd>{result.mass_kg} kg{result.mass_from_user ? '（实飞输入）' : '（设计值）'}</dd></div>
      </dl>
      {model && <details>
        <summary>查看单组共轴桨推力</summary>
        <table>
          <thead><tr><th>电机指令</th><th>原推力（N）</th><th>{model.voltage_ref_v} V 下修正推力（N）</th></tr></thead>
          <tbody>{model.corrected_pair_curve_near_hover.map(point => <tr key={point.command}>
            <td>{point.command.toFixed(4)}</td><td>{point.nominal_thrust_n.toFixed(3)}</td>
            <td>{point.corrected_thrust_n_at_reference_v.toFixed(3)}</td>
          </tr>)}</tbody>
        </table>
      </details>}
      {preview && <ChangePreview key={preview.token} overview={preview.overview} busy={applying === 'apply'}
        applied={applied} confirm={() => void applyModel()} cancel={() => setPreview(null)} />}
      {saved && <p role="status">已导出到 {saved}</p>}
    </section>}
  </div>;
}
