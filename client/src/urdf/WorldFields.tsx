import {useState} from 'react';
import {useUrdfSession} from './session';
import type {Config} from './binding';
import {uiText as tr} from '../i18n';

// These fields are persisted in the model's runtime config. An isolated
// structure preview and the PX4 grip scenarios have their own test worlds.
export default function WorldFields(){
  const raw=useUrdfSession(s=>s.config);
  const [error,fail]=useState('');
  if(!raw)return null;
  const config:Config=JSON.parse(raw);
  const world=config.dynamics??config.urdf_world;
  if(!world||(!world.payload&&world.table_height_m==null))return null;
  const box=world.payload;
  function apply(form:HTMLFormElement){
    if(!world)return;
    const data=new FormData(form);
    function read(name:string,n:number,positive=false){
      const input=String(data.get(name)??'').trim();
      const a=input.split(/\s+/).map(Number);
      if(!input||a.length!==n||a.some(x=>!Number.isFinite(x)||(positive?x<=0:n===1&&x<0)))
        throw Error(tr('数值无效，请检查','Check field')+' '+name);
      return a;
    }
    try{
      const before=JSON.stringify(config);
      if(world.table_height_m!=null)world.table_height_m=read('table_height_m',1)[0];
      if(box){
        box.mass_kg=read('mass_kg',1)[0];
        if(box.size_m)box.size_m=read('size_m',3,true);
        if(box.position_m)box.position_m=read('position_m',3);
      }
      if(JSON.stringify(config)!==before)useUrdfSession.setState({config:JSON.stringify(config,null,2)+'\n',configDirty:true});
      fail('');
    }catch(e){fail(String(e));}
  }
  return <form className="ue-world" onSubmit={e=>{e.preventDefault();apply(e.currentTarget)}}>
    <strong>{tr('运行环境','Model world')}</strong>
    {world.table_height_m!=null&&<label>{tr('桌面高度','Table')} (m)<input type="text" name="table_height_m" defaultValue={world.table_height_m}/></label>}
    {box&&<label>{tr('载荷质量','Load')} (kg)<input type="text" name="mass_kg" defaultValue={box.mass_kg}/></label>}
    {box?.size_m&&<label>{tr('长宽高','Size')} (m)<input type="text" name="size_m" defaultValue={box.size_m.join(' ')}/></label>}
    {box?.position_m&&<label>NED (m)<input type="text" name="position_m" defaultValue={box.position_m.join(' ')}/></label>}
    {error&&<small role="alert">{error}</small>}
    <button type="submit">{tr('应用到工程配置','Apply to project')}</button>
    <small>{tr('结构预览和 PX4 测试使用各自的场景。','Preview and PX4 trials use separate scenarios.')}</small>
  </form>;
}
