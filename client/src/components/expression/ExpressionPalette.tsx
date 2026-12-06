import type { DragEvent } from 'react';
import { uiText, useLanguage } from '../../i18n';
import AviationIcon from '../AviationIcon';
import OperatorSymbol from './OperatorSymbol';
import PaletteFrame from './PaletteFrame';
import { BLOCK_DEFS, expressionBlockName } from '../../utils/expressionConverter';
import { useComponentHelpMenu } from '../help/useComponentHelpMenu';

const blocks = Object.values(BLOCK_DEFS);
const trigonometry = new Set(['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'toradians', 'todegrees', 'atan2']);
const groups = [
  { name: '输入与查表', englishName: 'Inputs & Lookup',
    blocks: blocks.filter(({ category }) => category === 'input' || category === 'table') },
  { name: '算术运算', englishName: 'Arithmetic',
    blocks: blocks.filter(({ category }) => category === 'math') },
  { name: '三角函数', englishName: 'Trigonometry',
    blocks: [...trigonometry].map(kind => BLOCK_DEFS[kind]) },
  { name: '数学函数', englishName: 'Math Functions',
    blocks: blocks.filter(({ category, kind }) => category === 'func' && !trigonometry.has(kind)) },
  { name: '比较与逻辑', englishName: 'Comparison & Logic',
    blocks: blocks.filter(({ category }) => category === 'logic') },
];

interface ExpressionPaletteProps {
  onAddBlock: (kind: string) => void;
}

export default function ExpressionPalette({ onAddBlock }: ExpressionPaletteProps) {
  const { isZh } = useLanguage();
  const { openHelpMenu, componentHelp } = useComponentHelpMenu();
  const handleDragStart = (event: DragEvent<HTMLButtonElement>, kind: string) => {
    event.dataTransfer.setData('application/expression-block', kind);
    event.dataTransfer.effectAllowed = 'copy';
  };

  return (
    <PaletteFrame title={uiText('运算块', 'Expression Blocks')} storageKey="jsbsim-expression-palette-collapsed"
      className="expression-palette"
      action={<button type="button" className="expr-palette-item monitor-palette-button" draggable
        onContextMenu={event => openHelpMenu(event, { family: 'aircraft', type: 'scope' })}
        onDragStart={event => handleDragStart(event, 'scope')} onClick={() => onAddBlock('scope')}>
        <AviationIcon type="scope" size={15} />{uiText('示波器', 'Scope')}
      </button>}>
      {groups.map(({ name, englishName, blocks }) => (
        <details key={name} open>
          <summary>{isZh ? name : englishName}</summary>
          <div className="palette-frame-items">
            {blocks.map(({ kind, color }) => {
              const label = expressionBlockName(kind, isZh);
              return <button
                key={kind}
                type="button"
                className="expr-palette-item"
                style={{ borderLeftColor: color }}
                onClick={() => onAddBlock(kind)}
                onContextMenu={event => openHelpMenu(event, { family: 'expression', type: kind })}
                draggable
                onDragStart={event => handleDragStart(event, kind)}
                aria-label={label}
                title={uiText('{0}（点击或拖拽）', '{0} (click or drag)', label)}
              >
                <OperatorSymbol kind={kind} />
                <span className="expr-palette-name">{label}</span>
              </button>;
            })}
          </div>
        </details>
      ))}
      {componentHelp}
    </PaletteFrame>
  );
}
