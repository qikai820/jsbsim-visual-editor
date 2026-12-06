import { uiText } from './i18n';
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import MovingPlatformPreview from './components/MovingPlatformPreview';

function Preview() {
  const [params, setParams] = useState<Record<string, number>>({ 'moving-platform/contact-mode': 2, 'scenario/mode': 3 });
  const change = (key: string, value: number) => setParams(p => ({ ...p, [key]: value }));
  return <main style={{ maxWidth: 1400, margin: 'auto', padding: '28px 32px', color: '#e0edf1', fontFamily: 'system-ui,sans-serif' }}>
    <header style={{ display: 'flex', justifyContent: 'space-between', gap: 24, alignItems: 'end' }}>
      <div><div style={{ letterSpacing: 3, color: '#70bbc0', fontSize: 12 }}>JSBSIM · MOVING PLATFORM</div><h1 style={{ fontSize: 30, margin: '10px 0' }}>{uiText("移动平台工作船", "Mobile platform working boat")}</h1><p style={{ margin: 0, color: '#a7bec9' }}>{uiText("下载船体 + 参数化起降甲板 + 双杆导向", "Download the hull + Parametric Deck + Double-bar direction")}</p></div>
      <span style={{ border: '1px solid #49666c', borderRadius: 20, padding: '7px 14px', fontSize: 12 }}>{uiText("离线 GLB · Kenney / CC0", "Offline GLB & Kenney / CC0")}</span>
    </header>
    <MovingPlatformPreview params={params} large />
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 24, fontSize: 14, alignItems: 'center' }}>
      <label>{uiText("接触显示 ", "Exposure Display ")}<select value={params['moving-platform/contact-mode']} onChange={e => change('moving-platform/contact-mode', Number(e.target.value))}><option value="0">{uiText("甲板", "Deck")}</option><option value="1">{uiText("双杆", "Double pole.")}</option><option value="2">{uiText("甲板与双杆", "Decks and double poles.")}</option></select></label>
      <label>{uiText("场景 ", "Scene ")}<select value={params['scenario/mode']} onChange={e => change('scenario/mode', Number(e.target.value))}><option value="0">{uiText("静止", "Freeze.")}</option><option value="2">{uiText("3 m/s 轻晃", "3 m/s Swing")}</option><option value="3">{uiText("5 m/s 强晃", "5 m/s Swing")}</option></select></label>
      {([['moving-platform/deck-length-m', '甲板长', 4], ['moving-platform/deck-width-m', '甲板宽', 3], ['guide-rail/length-m', '杆长', 1.5]] as const).map(([key, label, value]) => <label key={key}> {label} <input type="number" min="0.1" step="0.1" aria-label={label} value={params[key] ?? value} onChange={e => { if (Number.isFinite(e.target.valueAsNumber) && e.target.valueAsNumber > 0) change(key, e.target.valueAsNumber); }} style={{ width: 60 }} /> m</label>)}
      <a href="/scenery/moving-platform/moving-platform.glb" download style={{ color: '#85d7d1' }}>{uiText("下载完整视景 GLB", "Download Full View GLB")}</a>
      <a href="/scenery/moving-platform/vessel.glb" download style={{ color: '#85d7d1' }}>{uiText("原始船体", "Original hull")}</a>
      <a href="https://kenney.nl/assets/watercraft-kit" style={{ color: '#85d7d1' }}>{uiText("原始资源与许可 ↗", "Original resources and permits")}</a>
    </div>
    <p style={{ fontSize: 12, color: '#8ca7b5', marginTop: 20 }}>{uiText("本页为模型与摇摆预览。运行视景由平台遥测驱动；船体、驾驶舱与甲板网格随船运动参与碰撞，原起落架负责着舰支撑与摩擦。需更新支持船体网格的仿真固件。", "This page contains a preview of models and swings. The operating view is driven by platform telemetry; the hull, cockpit and deck grids collide with the movement of the ship, and the original landing shelf is responsible for support and friction.")}</p>
  </main>;
}
createRoot(document.getElementById('root')!).render(<Preview />);
