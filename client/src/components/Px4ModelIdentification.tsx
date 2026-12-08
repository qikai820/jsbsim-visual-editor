import { getLanguage, uiText } from '../i18n';
import { useState, type FormEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { requestToolboxIdentificationEdit } from '../flight-test/windowBridge';
import { editIdentificationModel, type IdentificationEditResponse } from '../utils/modelIdentificationEditor';
import type { Identification, IdentificationChangePreview, IdentificationRange } from '../utils/modelIdentificationApply';
import Px4InertiaIdentification from './Px4InertiaIdentification';
import Px4GroundEffectIdentification from './Px4GroundEffectIdentification';
import './Px4ModelIdentification.css';

const rangeText = (range: IdentificationRange, digits: number) =>
  `${range.min.toFixed(digits)}–${range.max.toFixed(digits)}`;

function ChangePreview({ overview, busy, applied, confirm, cancel }: {
  overview: IdentificationChangePreview; busy: boolean; applied: string; confirm: () => void; cancel: () => void;
}) {
  const [tableOpen, setTableOpen] = useState(false);
  const inputChanges = overview.inputs.filter(row => row.before !== row.after);
  return <section className="px4-identification-preview" aria-label={uiText("模型变更预览", "Model Change Preview")}>
    <header><h4>{uiText("模型变更预览", "Model Change Preview")}</h4>
      {!applied && <div className="px4-identification-actions">
        <button type="button" disabled={busy} onClick={cancel}>{uiText("关闭预览", "Close Preview")}</button>
        {overview.changed && <button className="px4-primary" type="button" disabled={busy} onClick={confirm}>
          {busy ? uiText("正在应用…", "Applying...") : uiText("确认应用", "Confirm application")}
        </button>}
      </div>}
    </header>
    <p><b>{overview.model}</b> · <code>{overview.path}</code></p>
    {applied ? <p role="status">{uiText("已应用到 ", "Applyd to ")}{applied}{uiText(" 的本地模型。可在主窗口保存工程或同步 XML。", ". You can save projects or sync XML in the main window.")}</p>
      : !overview.changed ? <p role="status">{uiText("当前模型已采用此修正。", "The current model has been amended accordingly.")}</p> : null}
    <table aria-label={uiText("模型参数原值与将修改的值", "The original value of the model parameter and the value to be modified")}>
      <thead><tr><th>{uiText("模型参数", "Model parameters")}</th><th>{uiText("原值", "Original value")}</th><th>{applied ? uiText("已应用值", "Applyd") : uiText("将修改为", "Modify to")}</th></tr></thead>
      <tbody>
        <tr><th scope="row">{uiText("默认母线电压", "Default bus voltage")}</th><td>{overview.voltageBefore === null ? uiText("未配置", "Unconfigured") : overview.voltageBefore + ' V'}</td><td>{overview.voltageAfter} V</td></tr>
        {inputChanges.map(row => <tr key={row.motor}><th scope="row">{uiText("电机 ", "Electrical ")}{row.motor}{uiText(" 输入", " Input")}</th>
          <td><code>{row.before}</code></td><td><code>{row.after}</code></td></tr>)}
        {overview.thrust.map(row => <tr key={row.command}><th scope="row">{uiText("单组静推力 · 指令 ", "Single-group static thrust, command. ")}{row.command.toFixed(4)}</th>
          <td>{row.beforeN.toFixed(3)} N</td><td>{row.afterN.toFixed(3)} N</td></tr>)}
      </tbody>
    </table>
    <p>{uiText("静推力按同一母线电压 ", "The static thrust is on the same main line. ")}{overview.voltageAfter}{uiText(" V、模型基准海拔 ", " V. Model reference altitude ")}{overview.altitudeM.toFixed(0)}{uiText(" m 估算。", " M Estimate.")}</p>
    {!!overview.dutyChanges.length && <details onToggle={event => setTableOpen(event.currentTarget.open)}>
      <summary>{uiText("查看占空比查表变更（", "View changes to the space ratio table (%2) ")}{overview.dutyChanges.length}{uiText(" 项，四组共用）", " Items, four groups shared)")}</summary>
      {tableOpen && <div className="px4-identification-table-scroll"><table>
        <thead><tr><th>{uiText("电机指令", "Electric command")}</th><th>{uiText("电压（V）", "& Voltage")}</th><th>{uiText("原占空比", "Original Duty Cycle")}</th><th>{applied ? uiText("已应用占空比", "Application of gap ratio") : uiText("新占空比", "New share of vacant")}</th></tr></thead>
        <tbody>{overview.dutyChanges.map(row => <tr key={`${row.command}-${row.voltage}`}>
          <td>{row.command.toFixed(6)}</td><td>{row.voltage.toFixed(6)}</td>
          <td>{row.before.toFixed(9)}</td><td>{row.after.toFixed(9)}</td>
        </tr>)}</tbody>
      </table></div>}
    </details>}
  </section>;
}

export default function Px4ModelIdentification({ nativeWindow = false }: { nativeWindow?: boolean }) {
  const [method, setMethod] = useState<'thrust' | 'inertia' | 'ground'>('thrust');
  return <div className="px4-identification">
    <div className="px4-identification-methods" role="group" aria-label={uiText('辨识项目', 'Identification method')}>
      <button type="button" aria-pressed={method === 'thrust'} onClick={() => setMethod('thrust')}>
        {uiText('近悬停推力', 'Near-hover thrust')}
      </button>
      <button type="button" aria-pressed={method === 'inertia'} onClick={() => setMethod('inertia')}>
        {uiText('惯量估计', 'Inertia estimation')}
      </button>
      <button type="button" aria-pressed={method === 'ground'} onClick={() => setMethod('ground')}>
        {uiText('地效辨识', 'Ground-effect identification')}
      </button>
    </div>
    <div hidden={method !== 'thrust'}><ThrustIdentification nativeWindow={nativeWindow} /></div>
    <div hidden={method !== 'inertia'}><Px4InertiaIdentification /></div>
    <div hidden={method !== 'ground'}><Px4GroundEffectIdentification /></div>
  </div>;
}

function ThrustIdentification({ nativeWindow }: { nativeWindow: boolean }) {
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
        language: getLanguage(),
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
  return <>
    <form className="px4-identification-card" onSubmit={identify} aria-busy={running}>
      <h3>{uiText("MorphQuad2 模型辨识", "MorphQuad2 model recognition")}</h3>
      <p>{uiText("从机架 19002 的实飞日志修正近悬停推力。", "Fix near-suspension thrust from the actual flight log of the shelf 19002.")}</p>
      <div className="px4-identification-inputs">
        <label>{uiText("Flight Review 日志地址", "Flight Review Log Address")}<input type="url" placeholder="https://review.example/plot_app?log=…" value={address}
            onChange={event => { setAddress(event.target.value); clearResult(); }} required disabled={disabled} />
        </label>
        <label>{uiText("实飞起飞质量（kg，可选）", "Flying take-off mass (kg, optional)")}<input type="number" min="0.001" step="any" placeholder={uiText("6.8（设计值）", "6.8 (design value)")} value={mass}
            onChange={event => { setMass(event.target.value); clearResult(); }} disabled={disabled} />
        </label>
        <button className="px4-primary" type="submit" disabled={disabled || !address.trim()}>
          {running ? uiText("正在辨识…", "I'm identifying...") : uiText("生成修正参数", "Generate correction parameters")}
        </button>
      </div>
      {running && <p role="status">{uiText("正在下载 ULog 并检验推力修正。", "Downloading ULog and testing thrust correction.")}</p>}
    </form>
    {error && <div className="px4-notice error" role="alert">{error}</div>}
    {result && <section className="px4-identification-card" aria-label={uiText("辨识结果", "Identify results.")}>
      <header>
        <h3>{uiText("辨识结果", "Identify results.")}</h3>
        {model && <div className="px4-identification-actions">
          <button type="button" disabled={disabled} onClick={() => void exportParameters()}>
            {saving ? uiText("正在导出…", "Exporting...") : uiText("导出参数 JSON", "Export Parameters JSON")}
          </button>
          <button className="px4-primary" type="button" disabled={disabled} onClick={() => void previewModel()}>
            {applying === 'preview' ? uiText("正在比较…", "Compared...") : uiText("应用到模型", "Apply to Models")}
          </button>
        </div>}
      </header>
      <p role="status">{model
        ? uiText("留出数据验证通过，已生成近悬停推力参数。", "The near-suspension thrust parameters have been generated by allowing data validation to pass.")
        : uiText("留出数据的误差降幅未达到 2%，本次未生成修正参数。", "The error reduction of 2 per cent for which data are set aside has not been achieved and no correction parameters have been generated this time.")}</p>
      <dl>
        {model && <>
          <div><dt>{uiText("参考电压下的推力倍率", "Thrust rate under reference voltage")}</dt><dd>{model.scale.toFixed(4)} ×</dd></div>
          <div><dt>{uiText("参考电压", "Reference voltage")}</dt><dd>{model.voltage_ref_v.toFixed(1)} V</dd></div>
        </>}
        <div><dt>{uiText("留出段垂直比力 RMSE", "Leave a vertical stretch, RMSE")}</dt><dd>{result.validation.baseline_rmse_m_s2.toFixed(3)}
          {' → '}{result.validation.corrected_rmse_m_s2.toFixed(3)} m/s²</dd></div>
        <div><dt>{uiText("有效拟合 / 留出数据", "Effective alignment / setting up of data")}</dt><dd>{result.validation.fit_windows}
          {' / '}{result.validation.holdout_windows}{uiText(" 秒", " Sec")}</dd></div>
        <div><dt>{uiText("拟合电机指令范围", "Scope of the proposed power coupling directive")}</dt><dd>{rangeText(result.motor_command, 3)}</dd></div>
        <div><dt>{uiText("拟合母线电压范围", "It's going to fit the main-line charge range.")}</dt><dd>{rangeText(result.bus_voltage_v, 2)} V</dd></div>
        <div><dt>{uiText("质量", "Quality")}</dt><dd>{result.mass_kg} kg{result.mass_from_user ? uiText("（实飞输入）", "(In-flight input)") : uiText("（设计值）", "(Design value)")}</dd></div>
      </dl>
      {model && <details>
        <summary>{uiText("查看单组共轴桨推力", "Look for a single group of coaxial propellers.")}</summary>
        <table>
          <thead><tr><th>{uiText("电机指令", "Electric command")}</th><th>{uiText("原推力（N）", "& Numeric thrust")}</th><th>{model.voltage_ref_v}{uiText(" V 下修正推力（N）", " & Revising Push under V")}</th></tr></thead>
          <tbody>{model.corrected_pair_curve_near_hover.map(point => <tr key={point.command}>
            <td>{point.command.toFixed(4)}</td><td>{point.nominal_thrust_n.toFixed(3)}</td>
            <td>{point.corrected_thrust_n_at_reference_v.toFixed(3)}</td>
          </tr>)}</tbody>
        </table>
      </details>}
      {preview && <ChangePreview key={preview.token} overview={preview.overview} busy={applying === 'apply'}
        applied={applied} confirm={() => void applyModel()} cancel={() => setPreview(null)} />}
      {saved && <p role="status">{uiText("已导出到 ", "Exported to ")}{saved}</p>}
    </section>}
  </>;
}
