import { useCallback, useState, type MouseEvent } from 'react';
import { useLanguage } from '../../i18n';
import NodeContextMenu from '../NodeContextMenu';
import ComponentHelpDialog from './ComponentHelpDialog';
import { helpTopicTitle, type HelpTopic } from './helpTopics';

export function useComponentHelpMenu() {
  const { isZh } = useLanguage();
  const [menu, setMenu] = useState<{ x: number; y: number; topic: HelpTopic } | null>(null);
  const [topic, setTopic] = useState<HelpTopic | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const openHelpMenu = (event: MouseEvent, topic: HelpTopic) => {
    event.preventDefault();
    event.stopPropagation();
    setMenu({ x: event.clientX, y: event.clientY, topic });
  };
  const componentHelp = <>
    {menu && <NodeContextMenu x={menu.x} y={menu.y} title={helpTopicTitle(menu.topic, isZh)}
      actions={[]} onClose={closeMenu} onHelp={() => setTopic(menu.topic)} />}
    {topic && <ComponentHelpDialog initialTopic={topic} onClose={() => setTopic(null)} />}
  </>;
  return { openHelpMenu, componentHelp };
}
