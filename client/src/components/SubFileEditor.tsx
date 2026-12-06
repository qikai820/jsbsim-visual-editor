import FloatInput from './FloatInput';
import { useFlowStore } from '../store/flowStore';
import type { EngineDef, ThrusterDef, SystemDef } from '../types';
import SignalPathInput from './SignalPathInput';
import { useLanguage } from '../i18n';

export default function SubFileEditor() {
  const { isZh } = useLanguage();
  const tr = (zh: string, en: string) => isZh ? zh : en;
  const { subFiles, editingSubFileId, updateSubFile, setEditingSubFile } = useFlowStore();
  const subFile = subFiles.find(f => f.id === editingSubFileId);

  if (!subFile) return null;

  const updateData = (data: Record<string, any>) => {
    updateSubFile(subFile.id, { data: { ...subFile.data, ...data } });
  };

  const renderEngineEditor = () => {
    const d = subFile.data as EngineDef;
    return (
      <>
        <div className="sfe-field">
          <label>{tr('发动机类型', 'Engine Type')}</label>
          <select value={d.engineType} onChange={e => updateData({ engineType: e.target.value })}>
            <option value="piston">{tr('活塞', 'Piston')}</option>
            <option value="turbine">{tr('涡轮', 'Turbine')}</option>
            <option value="rocket">{tr('火箭', 'Rocket')}</option>
            <option value="electric">{tr('电动', 'Electric')}</option>
          </select>
        </div>
        {(d.engineType === 'piston' || d.engineType === 'electric') && (
          <div className="sfe-field">
            <label>{tr('最大功率 (HP)', 'Maximum Power (hp)')}</label>
            <FloatInput value={d.maxHP ?? 0} onValueChange={value => updateData({ maxHP: value })} />
          </div>
        )}
        {(d.engineType === 'turbine' || d.engineType === 'rocket') && (
          <div className="sfe-field">
            <label>{tr('最大推力 (lbs)', 'Maximum Thrust (lbf)')}</label>
            <FloatInput value={d.maxThrust ?? 0} onValueChange={value => updateData({ maxThrust: value })} />
          </div>
        )}
        {d.engineType === 'piston' && (
          <>
            <div className="sfe-field">
              <label>{tr('排量 (CID)', 'Displacement (in³)')}</label>
              <FloatInput value={d.displacement ?? 0} onValueChange={value => updateData({ displacement: value })} />
            </div>
            <div className="sfe-field">
              <label>{tr('冲程数', 'Strokes')}</label>
              <input type="number" value={d.cycles || 4} onChange={e => updateData({ cycles: parseInt(e.target.value) || 4 })} />
            </div>
            <div className="sfe-field">
              <label>BSFC (lbs/hp*hr)</label>
              <FloatInput value={d.bsfc ?? 0.45} onValueChange={value => updateData({ bsfc: value })} />
            </div>
            <div className="sfe-field">
              <label>{tr('启动扭矩 (lb*ft)', 'Starter Torque (lb·ft)')}</label>
              <FloatInput value={d.starterTorque ?? 0} onValueChange={value => updateData({ starterTorque: value })} />
            </div>
            <div className="sfe-field">
              <label>{tr('怠速 RPM', 'Idle RPM')}</label>
              <FloatInput value={d.idleRPM ?? 600} onValueChange={value => updateData({ idleRPM: value })} />
            </div>
            <div className="sfe-field">
              <label>{tr('最大 RPM', 'Maximum RPM')}</label>
              <FloatInput value={d.maxRPM ?? 2700} onValueChange={value => updateData({ maxRPM: value })} />
            </div>
            <div className="sfe-field">
              <label>{tr('最小进气压力 (inHg)', 'Minimum Manifold Pressure (inHg)')}</label>
              <FloatInput value={d.minMP ?? 14.7} onValueChange={value => updateData({ minMP: value })} />
            </div>
            <div className="sfe-field">
              <label>{tr('最大进气压力 (inHg)', 'Maximum Manifold Pressure (inHg)')}</label>
              <FloatInput value={d.maxMP ?? 29.92} onValueChange={value => updateData({ maxMP: value })} />
            </div>
          </>
        )}
        {(d.engineType === 'turbine') && (
          <>
            <div className="sfe-field">
              <label>{tr('怠速 RPM', 'Idle RPM')}</label>
              <FloatInput value={d.idleRPM ?? 0} onValueChange={value => updateData({ idleRPM: value })} />
            </div>
            <div className="sfe-field">
              <label>{tr('最大 RPM', 'Maximum RPM')}</label>
              <FloatInput value={d.maxRPM ?? 0} onValueChange={value => updateData({ maxRPM: value })} />
            </div>
          </>
        )}
      </>
    );
  };

  const renderThrusterEditor = () => {
    const d = subFile.data as ThrusterDef;
    return (
      <>
        <div className="sfe-field">
          <label>{tr('推力器类型', 'Thruster Type')}</label>
          <select value={d.thrusterType} onChange={e => updateData({ thrusterType: e.target.value })}>
            <option value="propeller">{tr('螺旋桨', 'Propeller')}</option>
            <option value="direct">{tr('直接', 'Direct')}</option>
            <option value="nozzle">{tr('喷管', 'Nozzle')}</option>
          </select>
        </div>
        {d.thrusterType === 'propeller' && (
          <>
            <div className="sfe-field">
              <label>{tr('直径 (ft)', 'Diameter (ft)')}</label>
              <FloatInput value={d.diameter ?? 0} onValueChange={value => updateData({ diameter: value })} />
            </div>
            <div className="sfe-field">
              <label>{tr('叶片数', 'Blade Count')}</label>
              <input type="number" value={d.numBlades || 2} onChange={e => updateData({ numBlades: parseInt(e.target.value) || 2 })} />
            </div>
            <div className="sfe-field">
              <label>{tr('齿轮比', 'Gear Ratio')}</label>
              <FloatInput value={d.gearRatio ?? 1} onValueChange={value => updateData({ gearRatio: value })} />
            </div>
          </>
        )}
      </>
    );
  };

  const renderSystemEditor = () => {
    const d = subFile.data as SystemDef;
    const props = d.properties || [];

    const addProp = () => {
      updateData({ properties: [...props, { name: '', value: undefined }] });
    };
    const removeProp = (idx: number) => {
      updateData({ properties: props.filter((_, i) => i !== idx) });
    };
    const updateProp = (idx: number, field: string, val: any) => {
      const newProps = [...props];
      newProps[idx] = { ...newProps[idx], [field]: val };
      updateData({ properties: newProps });
    };

    return (
      <>
        <div className="sfe-field">
          <label>{tr('属性列表', 'Properties')}</label>
          <div className="sfe-props-list">
            {props.map((prop, idx) => (
              <div key={idx} className="sfe-prop-row">
                <SignalPathInput
                  placeholder={tr('例如 /sim/model/pushback/kp', 'e.g. /sim/model/pushback/kp')}
                  value={prop.name}
                  onChange={name => updateProp(idx, 'name', name)}
                />
                <FloatInput
                  placeholder={tr('默认值', 'Default Value')}
                  value={prop.value}
                  onValueChange={value => updateProp(idx, 'value', value)}
                  onClear={() => updateProp(idx, 'value', undefined)}
                />
                <button className="sfe-prop-remove" onClick={() => removeProp(idx)}>✗</button>
              </div>
            ))}
            <button className="sfe-prop-add" onClick={addProp}>{tr('+ 添加属性', '+ Add Property')}</button>
          </div>
        </div>
      </>
    );
  };

  return (
    <div className="subfile-editor">
      <div className="sfe-header">
        <button className="sfe-back-btn" onClick={() => setEditingSubFile(null)}>{tr('← 返回', '← Back')}</button>
        <span className="sfe-title">
          {subFile.fileType === 'engine' ? '⚙️' : subFile.fileType === 'thruster' ? '🔄' : '🔗'}
          {' '}{subFile.fileName}
        </span>
      </div>
      <div className="sfe-field">
        <label>{tr('文件名', 'File Name')}</label>
        <input type="text" value={subFile.fileName} onChange={e => updateSubFile(subFile.id, { fileName: e.target.value })} />
      </div>
      {subFile.fileType === 'engine' && renderEngineEditor()}
      {subFile.fileType === 'thruster' && renderThrusterEditor()}
      {subFile.fileType === 'system' && renderSystemEditor()}
    </div>
  );
}
