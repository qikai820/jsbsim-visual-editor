import {assemblyLinks} from '../urdf/parts';
import {useUrdfSession} from '../urdf/session';
import {useJve} from '../project/state';
import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { compileAssembly } from './compile';
import { model as f450, presets, type Trial } from './f450/assembly';
import { modelName } from './assembly';
import { slotModel, type BindWorkshop } from './slots';
import { getLocalSimulator } from '../utils/tauriApi';
import WorkshopToolbar from './WorkshopToolbar';
import { isProject } from './project';
import { targetOrigin, workshopOrigin, type WorkshopCommand, type WorkshopToolbarState } from './toolbar';
import { requestWorkshopFrame, type WorkshopMcpHandler } from './mcp';

// Keep the two-canvas renderer and its CSS isolated from the graph editor.
// The workshop supplies structured dimensions. Only the host generates files for native IPC.
let queue = Promise.resolve();
interface WorkshopHostHandle { request: WorkshopMcpHandler }
export default forwardRef<WorkshopHostHandle, {
  active: boolean;
  toolbarHost?: HTMLDivElement | null;
  slots: Record<string, string>;
  bindingRef: RefObject<BindWorkshop>;
  onFlight?: (trial: Trial) => void;
}>(function WorkshopHost({ active, toolbarHost, slots, bindingRef, onFlight }, ref) {
  const frame = useRef<HTMLIFrameElement>(null);
  useImperativeHandle(ref, () => ({
    request: (id, request) => requestWorkshopFrame(() => frame.current?.contentWindow, id, request),
  }), []);
  const [toolbar, setToolbar] = useState<WorkshopToolbarState | null>(null);
  // A null host means the toolbar is temporarily unmounted. Keep the same frame URL.
  const hosted = toolbarHost !== undefined;
  const locate=useUrdfSession(s=>s.locate);
  const snapshot=useUrdfSession(s=>s.joined?s.saved?.assembly:undefined);
  useEffect(()=>{
    const target=frame.current?.contentWindow;
    if(!active||!target||!toolbar)return;
    const mapping=assemblyLinks(snapshot);
    target.postMessage({type:'workshop.links',project:mapping?.project,
      links:mapping&&Array.from(mapping.parts,([link,p])=>({id:p.id,link}))},targetOrigin);
    if(locate&&mapping?.project===locate.project&&!toolbar.modal){
      target.postMessage({type:'workshop.locate',...locate},targetOrigin);
      useUrdfSession.setState({locate:undefined});
    }
    function receive(event:MessageEvent){
      if(!mapping||event.source!==target||!workshopOrigin(event.origin)||
        event.data?.type!=='workshop.focusLink'||event.data.project!==mapping.project)return;
      const {id,link}=event.data;
      if(typeof link==='string'&&typeof id==='string'&&mapping.parts.get(link)?.id===id)
        useUrdfSession.setState({focusLink:link});
    }
    window.addEventListener('message',receive);
    return ()=>window.removeEventListener('message',receive);
  },[active,locate,snapshot,!!toolbar,toolbar?.modal,toolbar?.project]);
  const revision=useJve(s=>s.workshopRevision);
  const preset = useJve(s=>s.workshop) ?? new URLSearchParams(location.search).get('assembly');
  const query = new URLSearchParams();
  if (hosted) query.set('toolbar', 'host');
  if (isTauri() && onFlight) query.set('sitl','1');
  if (isProject(preset)) query.set('assembly', preset);
  function send(command: WorkshopCommand) {
    const source = frame.current?.contentWindow;
    if (!active || !source) return;
    if (command === 'review' || command === 'openCat') source.focus();
    source.postMessage({ type: 'workshop.command', command }, targetOrigin);
  }
  useEffect(() => {
    if (!active) frame.current?.contentWindow?.postMessage({ type: 'workshop.hide' }, targetOrigin);
  }, [active]);
  useEffect(() => {
    if (!active || !onFlight || !isTauri()) return;
    function start(e: MessageEvent) {
      if (e.source !== frame.current?.contentWindow || !workshopOrigin(e.origin) ||
          e.data?.type !== 'workshop.f450.start') return;
      const {preset, ramp} = e.data;
      if (presets.includes(preset) && f450.ramps.includes(ramp)) onFlight?.({preset,ramp});
    }
    window.addEventListener('message',start);
    return () => window.removeEventListener('message',start);
  }, [active,onFlight]);
  useEffect(() => {
    if (!active || !isTauri() || !slots || !bindingRef) return;
    let disposed = false;
    const local = getLocalSimulator().then(state => !!state?.active && state.ready, () => false);
    async function sendSlots() {
      const managed = await local;
      if (!disposed) frame.current?.contentWindow?.postMessage({ type: 'workshop.slots', slots, managed }, targetOrigin);
    }
    async function receive(event: MessageEvent) {
      const source = frame.current?.contentWindow;
      if (!source || event.source !== source || !workshopOrigin(event.origin)) return;
      if (event.data?.type === 'workshop.requestSlots') return sendSlots();
      if (event.data?.type !== 'workshop.bind') return;
      const { id, previous, assembly, revision } = event.data;
      const reply = (data: object) => source.postMessage({ type: 'workshop.bound', revision, ...data }, targetOrigin);
      try {
        if (!bindingRef.current || !Object.prototype.hasOwnProperty.call(slots, id) || slots[id] !== previous)
          throw Error('实例已更改，请重新选择。');
        const model = slotModel(modelName(assembly), id);
        const success = await bindingRef.current(id, previous, model, compileAssembly(assembly, id, event.data.solver));
        reply({ success });
      } catch (error) {
        reply({ error: String(error) });
      }
    }
    void sendSlots();
    window.addEventListener('message', receive);
    return () => { disposed = true; window.removeEventListener('message', receive); };
  }, [active, slots, bindingRef]);
  useEffect(() => {
    function receive(event: MessageEvent) {
      const source = frame.current?.contentWindow;
      if (!source || event.source !== source || !workshopOrigin(event.origin)) return;
      if (event.data?.type === 'workshop.toolbar') {
        setToolbar(event.data.state);
        return;
      }
      if (event.data?.type !== 'workshop.save') return;
      const { revision, assembly } = event.data;
      const reply = (data: object) =>
        source.postMessage(
          { type: 'workshop.saved', revision, ...data },
          targetOrigin,
        );
      queue = queue.then(async () => {
        try {
          const files = compileAssembly(assembly);
          const model = modelName(assembly);
          const status = useJve.getState().workshop
            ? model + ' 的工程草稿已更新，可在工程管理器中收录。'
            : isTauri()
            ? await invoke<string>('publish_workshop_model', { model, files })
            : model + ' 已在浏览器中生成，可导出模型包。';
          reply({ status });
        } catch (error) {
          reply({ error: String(error) });
        }
      });
    }
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, []);
  return (
    <>
      {active && toolbarHost && toolbar && createPortal(
        <WorkshopToolbar state={toolbar} send={send} />, toolbarHost,
      )}
      <iframe
        key={revision}
        ref={frame}
        src={'./workshop.html' + (query.toString() ? '?' + query : '')}
        onLoad={() => {
          if (hosted) frame.current?.contentWindow?.postMessage({ type: 'workshop.requestToolbar' }, targetOrigin);
        }}
        title="组装车间"
        style={{
          // WebKitGTK can apply page zoom twice when a display:none iframe
          // returns after a resize. Keep its viewport in layout off the flex row.
          position: 'absolute',
          inset: 0,
          visibility: active ? 'visible' : 'hidden',
          width: '100%',
          height: '100%',
          border: 0,
        }}
      />
    </>
  );
});
