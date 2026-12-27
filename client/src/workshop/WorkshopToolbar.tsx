import { useLanguage } from '../i18n';
import { useUrdfSession } from '../urdf/session';
import { demoActions, toolbarIcons, projectViews, type WorkshopCommand, type WorkshopToolbarState } from './toolbar';
import { isProject, projects } from './project';
import './WorkshopToolbar.css';

function Icon({ name }: { name: keyof typeof toolbarIcons }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d={toolbarIcons[name]} /></svg>;
}

export default function WorkshopToolbar({ state, send }: {
  state: WorkshopToolbarState;
  send: (command: WorkshopCommand) => void;
}) {
  const { isZh } = useLanguage();
  const [icon, zh, en] = demoActions[state.action];
  const views = projectViews(state.project);
  const project = projects.find(p => p.id === state.project)!;
  const title = isZh ? project.zh : project.en;
  const controls = (command: Extract<WorkshopCommand, string>, label: string) => ({
    type: 'button' as const,
    'data-workshop-command': command,
    'aria-label': label,
    title: label,
    disabled: state.modal,
    onClick: () => send(command),
  });
  return (
    <>
      <label className="workshop-project" title={title}>
        <Icon name="cube" />
        <select aria-label={isZh ? '装配工程' : 'Assembly project'} value={state.project} disabled={state.modal}
          onChange={event => {
            const id = event.currentTarget.value;
            if (isProject(id)) send({ project: id });
          }}>
          {projects.map(p => <option key={p.id} value={p.id}>{isZh ? p.zh : p.en}</option>)}
        </select>
      </label>
      {(state.view === 'work' || (state.project !== 'quad' && state.view === 'dual')) && (
        <button className="workshop-drawer" {...controls('library-drawer', isZh ? '模型库与装配树' : 'Parts and assembly tree')}
          aria-expanded={state.drawer}><Icon name="library" /></button>
      )}
      <div className="workshop-modes" role="group" aria-label={isZh ? '车间视图' : 'Workshop view'}>
        {views.map(([view, glyph, label, english]) => (
          <button key={view} {...controls(view, isZh ? label : english)} aria-pressed={state.view === view}>
            <Icon name={glyph} /><span>{isZh ? label : english}</span>
          </button>
        ))}
      </div>
      <div className="workshop-actions">
        {(state.project==='w6'||state.project==='f450') && <button type="button"
          data-workshop-command="urdf" disabled={state.modal}
          title={isZh?'编辑当前装配并启动 PX4 闭环':'Edit assembly and run PX4 SITL'}
          onClick={()=>useUrdfSession.setState({editor:state.project==='w6'?'w6':'arm'})}>
          <Icon name="cube" /><span>URDF<span className="workshop-long"> · PX4</span></span>
        </button>}
        <button {...controls('review', isZh ? '模型参数' : 'Model parameters')}
          title={state.message || (isZh ? '模型参数' : 'Model parameters')} aria-haspopup="dialog">
          <i data-sync={state.sync} /><Icon name="parameters" />
          <span>{isZh ? '模型' : 'Model'}<span className="workshop-long">{isZh ? '参数' : ' parameters'}</span></span>
        </button>
        <button {...controls('openCat', isZh ? '装配模型库' : 'Model catalog')} aria-haspopup="dialog">
          <Icon name="catalog" />
          <span><span className="workshop-long">{isZh ? '装配' : 'Model '}</span>{isZh ? '模型库' : 'Catalog'}</span>
        </button>
        <button {...controls('reset', isZh ? '重置' : 'Reset')}>
          <Icon name="reset" /><span>{isZh ? '重置' : 'Reset'}</span>
        </button>
        <button {...controls('play', isZh ? zh : en)} disabled={state.modal || state.playDisabled}>
          <Icon name={icon} /><span>{isZh ? zh : en}</span>
        </button>
      </div>
    </>
  );
}
