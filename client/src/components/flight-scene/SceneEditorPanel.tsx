import { uiText } from '../../i18n';
import { useEffect, useRef, useState } from 'react';
import { IEA_22MW_BLADE_NAME, type SceneEditor } from './useSceneEditor';
import type { SceneModelOrigin } from './useSceneModelOrigin';
import { defaultSceneTransform, MAX_VISUAL_GROUND_OFFSET_M, sceneObjectVisible, type Triple } from '../../sim/sceneDocument';
import { isTauri } from '../../utils/tauriApi';

function NumberField({ label, value, min = -1e7, max = 1e7, digits = 4, step = .1, onChange }: {
  label: string; value?: number; min?: number; max?: number; digits?: number; step?: number; onChange: (n: number) => void;
}) {
  const formatted = value === undefined ? '' : String(Number(value.toFixed(digits)));
  const [draft, setDraft] = useState(formatted);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (document.activeElement !== input.current) setDraft(formatted); }, [formatted]);
  return <input ref={input} aria-label={label} type="number" step={step} min={min} max={max} value={draft} placeholder={uiText("等待模型配置", "Waiting for model configuration")}
    onChange={event => { setDraft(event.target.value); const n = event.target.valueAsNumber;
      if (Number.isFinite(n) && n >= min && n <= max) onChange(n); }}
    onBlur={() => setDraft(formatted)} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />;
}

export default function SceneEditorPanel({ model, modelOrigin, sceneLoaded, sceneRevision, sceneContacts, editor, groundAltitude, onSceneFile, onCollapse, airframeGroundCorrection, platformEnabled, libraryInstall }: {
  model: string; sceneLoaded: number | null; sceneRevision: number | null; sceneContacts: number | null;
  modelOrigin?: SceneModelOrigin;
  editor: SceneEditor; groundAltitude: number | null; onSceneFile: (file: File) => void;
  libraryInstall?: { enabled: boolean; run: () => void; message: string; error: string };
  onCollapse?: () => void;
  airframeGroundCorrection?: number | null;
  platformEnabled?: boolean;
}) {
  const modelInput = useRef<HTMLInputElement>(null), folderInput = useRef<HTMLInputElement>(null), sceneInput = useRef<HTMLInputElement>(null);
  const [onlineUrl, setOnlineUrl] = useState(''), [replaceScenery, setReplaceScenery] = useState(true);
  const selected = editor.document.objects.find(object => object.id === editor.selectedId);
  const hasGeoreference = !!editor.document.georeference;
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = list.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!row || !list.current) return;
    const bounds = list.current.getBoundingClientRect(), item = row.getBoundingClientRect();
    if (item.top < bounds.top) list.current.scrollTop -= bounds.top - item.top;
    if (item.bottom > bounds.bottom) list.current.scrollTop += item.bottom - bounds.bottom;
  }, [editor.selectedId]);
  useEffect(() => { folderInput.current?.setAttribute('webkitdirectory', ''); }, []);
  return <aside className="scene-inspector scene-editor" aria-label={uiText("场景编辑器", "Scene editor")}>
    <header><strong>{uiText("场景编辑", "Scene Edit")}</strong><div className="scene-panel-buttons"><button className="scene-action" disabled={editor.busy} onClick={() => editor.save(groundAltitude)}>{uiText("保存", "Save")}</button><button className="scene-action" onClick={() => editor.setEnabled(false)}>{uiText("完成", "Completed")}</button>{onCollapse && <button className="scene-action" onClick={onCollapse} aria-label={uiText("收起场景属性", "Collapse scene properties")}>{uiText("收起", "Collapse")}</button>}</div></header>
    {editor.busy && <div className="scene-editor-message"><p role="status">{editor.busyMessage}</p>
      {editor.canCancel && <button className="scene-action" onClick={editor.cancel}>{uiText("取消加载", "Unload")}</button>}</div>}
    {editor.error && <p className="scene-editor-message scene-editor-error" role="alert">{editor.error}</p>}
    {editor.notice && <p className="scene-editor-message" role="status">{editor.notice}</p>}
    <fieldset disabled={editor.busy}>
      <details className="scene-editor-section" open>
        <summary>{uiText("传感器场景包", "Sensor scene package")}</summary>
        {!libraryInstall && <p className="scene-muted">{model ? <>{uiText("上传目标 ", "Uploading target ")}<strong>{model}</strong></> : uiText("请选择要上传的仿真模型。", "Select the simulation model that you want to upload.")}</p>}
        {!hasGeoreference && <p className="scene-muted">{uiText("请先在“仿真碰撞地图”中设置场景原点和基准海拔。", "Set the scene site and base altitude in the Simulation Collision Map first.")}</p>}
        {!isTauri && <p className="scene-muted">{uiText("上传需要在桌面上位机中操作。", "Uploads need to be handled on the desktop slot.")}</p>}
        <div className="scene-editor-actions">
          <button className="scene-action" disabled={libraryInstall ? !libraryInstall.enabled : !isTauri || !model || !hasGeoreference}
            onClick={libraryInstall?.run ?? (() => void editor.uploadSensorScene(model))}>{uiText("生成并上传传感器场景包", "Generate and upload sensor scenarios")}</button>
          <button className="scene-action" disabled={!hasGeoreference}
            onClick={() => void editor.exportSensors()}>{uiText("下载 ZIP", "Download ZIP")}</button>
        </div>
        <p className="scene-muted">{libraryInstall
          ? uiText("安装后，在工具栏的场景库中选择何时应用。", "After installation, use the scene library in the toolbar to apply it.")
          : uiText("从当前布局生成相机 GLB 和 MID-360 碰撞地图。上传并校验后，重新加载目标模型以应用。", "Generates a camera GLB and MID-360 collision map from the current layout. Reload the target model after upload and verification.")}</p>
        {libraryInstall?.error ? <p className="scene-editor-message scene-editor-error" role="alert">{libraryInstall.error}</p>
          : libraryInstall?.message && !editor.busy && <p className="scene-muted" role="status">{libraryInstall.message}</p>}
        <p className="scene-muted">{uiText("运行端：", "Run-end: ")}{sceneLoaded === 1 ? uiText("已加载碰撞地图版本 {0} · {1} · 接触 {2}", "{0} {1} Contact {2}", sceneRevision ?? uiText("未知", "Unknown"), editor.collisionVersion !== null && editor.collisionVersion === sceneRevision ? uiText("与本次导出一致", "Consistent with this export") : uiText("当前布局尚未核对", "The current layout is not yet checked"), sceneContacts ?? uiText("未知", "Unknown")) : sceneLoaded === -1 ? uiText("地图加载失败", "Map Load Failed") : sceneLoaded === 0 ? uiText("未加载碰撞地图", "Unmounted collision maps") : uiText("状态未知 / 数据过期", "Unknown / Expiry")}</p>
      </details>
      {selected && <section>
        <label className="scene-editor-name">{uiText("物体名称", "Name of the object")}<input aria-label={uiText("物体名称", "Name of the object")} maxLength={200} value={selected.name} onChange={event => editor.updateObject(selected.id, { name: event.target.value })} /></label>
        {selected.builtin === 'f35' && <p className="scene-muted">{uiText("F-35A 写实模型，起落架已放下。作者 shangus930 · CC BY 4.0；可独立调整停放位置。", "F-35A writing model, landing gear is down. Author shangus 930 CC BY 4.0; can independently adjust parking position.")}</p>}
        {selected.builtin === 'windsock' && <p className="scene-muted">{uiText("风袋使用所选飞机实例的总环境风，袋尾朝下风向；风速、阵风与湍流驱动外形。布料鼓起和飘动为示意，未做风速标定。碰撞开启时只导出固定底座和立杆。", "The wind bag uses the general ambient wind of the selected aircraft, with its tail heading down to the wind; the wind speed, wind and current-drive drive the shape. The fabric is signaled by drumming and drifting, without wind speed markings. Only fixed base and poles are exported when collisions start.")}</p>}
        <div className="scene-editor-actions scene-transform-modes">{(['translate', 'rotate', 'scale'] as const).map((mode, index) => <button key={mode}
          className={`scene-action ${editor.transformMode === mode ? 'active' : ''}`} aria-pressed={editor.transformMode === mode} onClick={() => editor.setTransformMode(mode)}>{[uiText("移动", "Move"), uiText("旋转", "Rotate"), uiText("缩放", "Scale")][index]}</button>)}</div>
        {(['position', 'rotation', 'scale'] as const).map((key, index) => <div className="scene-transform-field" key={key}>
          <strong>{[uiText("位置 / m", "Location / m"), uiText("旋转 / °", "Rotate / °"), uiText("缩放倍数", "Scale Multiplier")][index]}</strong><div>{(['X', 'Y', 'Z'] as const).map((axis, i) => <label key={axis}><span>{axis}</span>
            <NumberField label={`${[uiText("位置", "Position"), uiText("旋转", "Rotate"), uiText("缩放", "Scale")][index]} ${axis}`} value={selected[key][i]} min={key === 'scale' ? .001 : -1e7}
              onChange={value => { const triple = [...selected[key]] as Triple; triple[i] = value; editor.updateObject(selected.id, { [key]: triple }); }} />
          </label>)}</div>
        </div>)}
        <label className="scene-editor-check"><input type="checkbox" checked={selected.visible} onChange={event => editor.updateObject(selected.id, { visible: event.target.checked })} />{uiText("显示物体", "Show objects")}</label>
        <label className="scene-editor-check"><input type="checkbox" checked={selected.collision !== false} onChange={event => editor.updateObject(selected.id, { collision: event.target.checked })} />{uiText("参与仿真碰撞（重新导出后生效）", "Participation in simulation collisions (effective after re-export)")}</label>
        {selected.builtin && selected.builtin !== 'windsock' && !editor.document.showBase && <p className="scene-muted">{uiText("默认试验场已隐藏，开启后可在视窗中编辑此物体。", "The default test site is hidden and, when opened, edits the object in a window.")}</p>}
        <div className="scene-editor-actions"><button className="scene-action" disabled={!sceneObjectVisible(selected, editor.document.showBase)} onClick={editor.focus}>{uiText("定位物体", "Positioning Objects")}</button>
          {selected.builtin === 'windsock' && <button className="scene-action" disabled={editor.document.objects.length >= 1000} onClick={() => editor.copyWindsock(selected.id)}>{uiText("复制风袋", "Copying windbags")}</button>}
          <button className="scene-action" onClick={() => editor.updateObject(selected.id, defaultSceneTransform(selected))}>{uiText("重置变换", "Reset Change")}</button>
          <button className="scene-action scene-object-delete" onClick={() => editor.removeObject(selected.id)}>{uiText("删除物体", "Delete Object")}</button></div>
        <p className="scene-muted">{uiText("拖动三轴手柄编辑，或输入数值。X 向东、Y 向上、Z 向南，位置相对场景原点的参考地面；旋转顺序 XYZ。变换会用于下一次碰撞地图导出。", "Drag the three-axis handle editor, or enter a number. X is up east, Y, Z south, the reference ground of the relative scene; the rotation order XYZ. The change will be used to export the next collision map.")}</p>
      </section>}
      <details className="scene-editor-section"><summary>{uiText("物体库", "Library of Objects")}</summary>
        <button className="scene-action" disabled={editor.document.objects.length >= 1000}
          onClick={() => void editor.addWindTurbineBlade()}>{uiText("添加 ", "Add ")}{IEA_22MW_BLADE_NAME}</button>
      </details>
      <details className="scene-editor-section"><summary>{uiText("场景与资源", "Scenes and resources")}</summary>
        <label className="scene-editor-name">{uiText("场景名称", "Scene Name")}<input aria-label={uiText("场景名称", "Scene Name")} maxLength={200} value={editor.document.name} onChange={event => editor.updateDocument({ name: event.target.value })} /></label>
        <div className="scene-editor-actions">
          <button className="scene-action" disabled={editor.document.objects.length >= 1000} onClick={editor.addWindsock}>{uiText("添加机场风袋", "Add airport windbags")}</button>
          <button className="scene-action" onClick={() => modelInput.current?.click()}>{uiText("导入 GLB/glTF", "Import GLB/glTF")}</button>
          <button className="scene-action" onClick={() => {
            if (isTauri && /Linux/i.test(navigator.userAgent)) void editor.importDirectory();
            else folderInput.current?.click();
          }}>{uiText("导入目录", "Import Directory")}</button>
          <button className="scene-action" onClick={() => editor.save(groundAltitude)}>{uiText("保存场景", "Save scene")}</button>
          <button className="scene-action" onClick={() => sceneInput.current?.click()}>{uiText("加载场景", "Load scene")}</button>
        </div>
        <input ref={modelInput} aria-label={uiText("导入模型文件", "Import Model File")} type="file" multiple hidden onChange={event => { const files = [...(event.target.files ?? [])]; event.target.value = ''; if (files.length) void editor.importFiles(files); }} />
        <input ref={folderInput} aria-label={uiText("导入模型目录", "Import Model Directory")} type="file" multiple hidden onChange={event => { const files = [...(event.target.files ?? [])]; event.target.value = ''; if (files.length) void editor.importFiles(files); }} />
        <input ref={sceneInput} aria-label={uiText("加载场景文件", "Load scene file")} type="file" accept=".json" hidden onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) onSceneFile(file); }} />
        <p className="scene-muted">{uiText("glTF 请同时选择 .bin 与贴图；有子目录时请导入目录。支持未压缩模型，单次最多 100 MB。", "GlTF selects.bin and paste at the same time; if you have a subdirectorial, import a directory. Supports uncompressed models up to 100 MB in one instance.")}</p>
        <label className="scene-editor-check"><input type="checkbox" checked={editor.document.showBase} onChange={event => editor.updateDocument({ showBase: event.target.checked })} />{uiText("显示默认试验场", "Show Default Test Site")}</label>
        <p className="scene-muted">{uiText("保存为 .scene.json，包含模型、贴图、布局与参考地面海拔；加载后替换当前场景。离开视景前请保存。", "Saves as.sense.json, which contains models, charts, layouts and reference surface elevations; replaces the current scene after loading. Save before leaving the view.")}</p>
      </details>
      <details className="scene-editor-section"><summary>{uiText("在线地景", "Online Landscape")}</summary>
        <label className="scene-editor-name">{uiText("GLB/glTF 模型地址", "GLB/glTF Model Address")}<input aria-label={uiText("在线地景地址", "Online Landscape Address")} type="url" placeholder="https://example.com/airport.glb"
          value={onlineUrl} onChange={event => setOnlineUrl(event.target.value)} /></label>
        <label className="scene-editor-check"><input type="checkbox" checked={replaceScenery} onChange={event => setReplaceScenery(event.target.checked)} />{uiText("替换当前地景，保留飞机和风袋", "Replace the current landscape, keep aircraft and windbags")}</label>
        <div className="scene-editor-actions"><button className="scene-action" disabled={!onlineUrl.trim()} onClick={() => void editor.importOnline(onlineUrl, replaceScenery)}>{uiText("在线加载地景", "Loading Landscape Online")}</button></div>
        <p className="scene-muted">{uiText("使用模型文件直链，自动读取配套贴图；服务器需允许跨域访问（CORS），合计最多 100 MB。加载完成后可保存场景供离线使用。Sketchfab 展示页不能直接替换飞行地景。", "Use the line of the model file to automatically read the accompanying stickers; the server needs to allow cross-domain access (CORS) totalling up to 100 MB. After loading, you can save the scene for offline use. The Sketchfab display page cannot directly replace the flight view.")}</p>
      </details>
      <details className="scene-editor-section"><summary>{uiText("仿真碰撞地图", "Simulation of collision maps")}</summary>
        <p className="scene-muted">{uiText("固定经纬度原点，1 单位 = 1 米。海拔使用仿真 WGS84 椭球高基准；地图必须使用同一基准。", "Fixed longitudinal latitude at 1 unit = 1 m. Altitude uses a simulation of the WGS 84 ellipse height benchmark; maps must use the same benchmark.")}</p>
        {modelOrigin && <div className="scene-muted">
          {modelOrigin.loading ? <p>{uiText("正在从 ", "From ")}{model}{uiText(" 读取初始位置…", " Read Initial Location...")}</p>
            : modelOrigin.error ? <><p role="alert">{modelOrigin.error}</p><button className="scene-action" onClick={modelOrigin.refresh}>{uiText("重新读取模型基准", "Reread Model Benchmarks")}</button></>
            : modelOrigin.origin ? editor.document.georeference === modelOrigin.origin
              ? <p>{modelOrigin.runtime ? uiText("已使用本次仿真首次测得的地面和位置作为地图基准。", "The first ground and position of this simulation has been used as a map benchmark.")
                : uiText("已从 {0} 的初始状态自动获取地图基准，地面海拔来自 {1}。", "Map benchmarking has been automatically obtained from the initial state of {0}, with ground altitude coming from {1}.", model, modelOrigin.groundSource)}</p>
              : <><p>{uiText("当前使用场景保存或手动设置的基准。", "Is currently using the scene to save or manually set the baseline.")}</p><button className="scene-action" onClick={() => editor.applyModelOrigin(modelOrigin.origin, true)}>{modelOrigin.runtime ? uiText("使用本次仿真的地图基准", "Use this simulation of a map baseline") : uiText("使用 {0} 的模型基准", "Use model baseline for {0}", model)}</button></>
            : <p>{uiText("选择仿真模型后自动获取初始位置。", "Automatically retrieves the initial position after selecting a simulation model.")}</p>}
        </div>}
        {(['latitude', 'longitude', 'altitude'] as const).map((key, i) => <label key={key}>{[uiText("原点纬度 / °", "Origin Latitude / °"), uiText("原点经度 / °", "Origin longitude / °"), uiText("基准海拔 / m", "Baseline Altitude / m")][i]}
          <NumberField label={[uiText("原点纬度", "Origin Latitude"), uiText("原点经度", "Origin longitude"), uiText("基准海拔", "Baseline Altitude")][i]} value={editor.document.georeference?.[key]}
            digits={i < 2 ? 7 : 4} step={i < 2 ? .0000001 : .01} min={-[90, 180, 100000][i]} max={[90, 180, 100000][i]}
            onChange={value => editor.updateDocument({ georeference: { latitude: 0, longitude: 0, altitude: 0, ...editor.document.georeference, [key]: value } })} /></label>)}
        <label>{uiText("飞机包络半径 / m", "Airlock Radius / m")}<NumberField label={uiText("飞机包络半径", "Airlock radius")} min={.01} value={editor.document.collisionRadius ?? .5} onChange={value => editor.updateDocument({ collisionRadius: value })} /></label>
        <label>{uiText("视景地面高度偏移 / m", "Visual ground offset / m")}<NumberField label={uiText("视景地面高度偏移", "Visual ground offset")} min={-MAX_VISUAL_GROUND_OFFSET_M} max={MAX_VISUAL_GROUND_OFFSET_M}
          step={.01} value={editor.document.visualGroundOffsetM ?? 0} onChange={value => editor.updateDocument({ visualGroundOffsetM: value })} /></label>
        <p className="scene-muted">{uiText("手动微调视景地面。正值抬高地面，负值降低地面。", "Adjust the visual ground height. Positive values raise the ground, and negative values lower it.")}</p>
        <p className="scene-muted">{platformEnabled
          ? uiText("所选模型使用移动平台，机体与甲板的相对高度来自遥测。", "Telemetry sets the height of the selected aircraft relative to the deck.")
          : airframeGroundCorrection != null
            ? uiText("所选机体的自动贴地修正 {0} m", "Automatic visual ground correction for the selected aircraft: {0} m", airframeGroundCorrection.toFixed(3))
            : uiText("每架飞机在地面启动并稳定后，自动校正一次机体外形高度。", "Each aircraft adjusts its visual height once it settles after a ground start.")}</p>
        <button className="scene-action" onClick={editor.exportCollision}>{uiText("导出仿真碰撞地图", "Export Simulation Collision Map")}</button>
        <p className="scene-muted">{uiText("CG 球形包络，起落架保留原接地点；不是精确机体或损伤模型。导出不代表已加载。物体编辑后必须重新导出并加载。远景背景、阴影与网格辅助线不参与碰撞。", "CG Sphere Convey, with the landing gear remaining in place; it is not a precise body or damage model. Export does not mean that it has been loaded. The object must be edited and re-exported and loaded. Vision background, shadows and grid guides do not collide.")}</p>
      </details>
      <details className="scene-editor-section" open><summary>{uiText("场景物体 · ", "Scene objects... ")}{editor.document.objects.length}</summary>
        <p className="scene-muted">{uiText("风袋 ", "Windbag. ")}{editor.document.objects.filter(object => object.builtin === 'windsock').length}{uiText(" 个。可连续添加或复制，选中后拖动三轴手柄或输入位置。风袋独立于默认试验场显示。", ". You can add or copy them consecutively, drag the three-axis handles or enter position after selection. The wind bag is shown independently of the default test site.")}</p>
        <div className="scene-object-list" ref={list}>{editor.document.objects.map(object => <button className={`scene-object-row ${object.id === editor.selectedId ? 'selected' : ''}`} key={object.id}
          aria-pressed={object.id === editor.selectedId} data-scene-object={object.id} data-scene-source={object.builtin ? 'builtin' : 'model'} onClick={() => editor.setSelectedId(object.id)} onDoubleClick={editor.focus}>
          <span>{sceneObjectVisible(object, editor.document.showBase) ? '◇' : '◌'}</span><span>{object.name}</span>
        </button>)}</div>
        <p className="scene-muted">{uiText("跑道、机库、停机坪、F-35、风袋和每棵树都可单独选择；也可导入外部模型。", "Runways, hangars, aprons, F-35, wind bags and each tree can be selected individually; external models can also be imported.")}</p>
      </details>

    </fieldset>
  </aside>;
}
