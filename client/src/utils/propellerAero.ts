import { getLanguage, uiText } from '../i18n';
import type { AeroFactorTable, AircraftEdge, AircraftNode, ExprTable, PropellerAero } from '../types';
import type { ModelProject } from './modelChanges';
import { validateTable } from './tableData';
import { convertUnit } from './unitConverter';

export const groundFactorNames = ['THRUST_FACTOR', 'TORQUE_FACTOR'] as const;
export const coaxialFactorNames = ['FIRST_THRUST_FACTOR', 'SECOND_THRUST_FACTOR',
  'FIRST_TORQUE_FACTOR', 'SECOND_TORQUE_FACTOR'] as const;

export function supportsPropellerAero(node: Pick<AircraftNode, 'data'>): boolean {
  const { _thruster_kind: kind, _source_file: source, file } = node.data.params;
  return node.data.componentType === 'propeller' && (!kind || kind === 'propeller' || (!!source && file !== source));
}

export function coaxialMounts(nodes: AircraftNode[], edges: AircraftEdge[]) {
  const propellers = new Map(nodes.filter(node => node.data.componentType === 'propeller')
    .map(node => [node.id, node]));
  return nodes.filter(node => node.data.componentType === 'engine' && !node.data.params.disabled)
    .sort((a, b) => Number(!!b.data.params._propulsion_inline) - Number(!!a.data.params._propulsion_inline))
    .flatMap((engine, index) => {
      const linked = new Set(edges.flatMap(edge => edge.source === engine.id ? [edge.target]
        : edge.target === engine.id ? [edge.source] : []));
      const mounts = [...linked].flatMap(id => propellers.has(id) ? [propellers.get(id)!] : []);
      return mounts.length === 1 && supportsPropellerAero(mounts[0]) && !mounts[0].data.params.disabled
        ? [{ engine, propeller: mounts[0], index }] : [];
    });
}

export function hubSpacingMeters(first: AircraftNode, second: AircraftNode): number | null {
  const a = first.data.params.location, b = second.data.params.location;
  if (!a || !b) return null;
  const delta = ['x', 'y', 'z'].map(axis => convertUnit(Number(a[axis] ?? 0), a.unit || 'IN', 'M')
                                        - convertUnit(Number(b[axis] ?? 0), b.unit || 'IN', 'M'));
  return delta.every(Number.isFinite) ? Math.hypot(...delta) : null;
}

export function factorTableExpression(table: ExprTable, dimension: '1D' | '2D', isZh: boolean): ExprTable {
  return { ...table, var1: dimension === '1D' ? 'h ÷ R' : isZh ? '第一桨 RPM' : 'First propeller RPM',
    var2: dimension === '2D' ? isZh ? '第二桨 RPM' : 'Second propeller RPM' : '', var3: '' };
}

export function neutralFactorTable(name: string, dimension: '1D' | '2D'): AeroFactorTable {
  return { name, expression: {
    kind: 'table', tableType: dimension, var1: '', var2: '', var3: '', breakpoints3: [],
    breakpoints1: dimension === '1D' ? [0, 3] : [0, 1000],
    breakpoints2: dimension === '1D' ? [] : [0, 1000],
    data: dimension === '1D' ? [[1], [1]] : [[1, 1], [1, 1]],
  } };
}

export function validateFactorTable(table: ExprTable, dimension: '1D' | '2D', isZh: boolean): string[] {
  const tr = (zh: string, en: string) => isZh ? zh : en;
  if (table.tableType !== dimension) return [tr(`需要 ${dimension} 插值表`, `A ${dimension} table is required`)];
  const errors = validateTable(factorTableExpression(table, dimension, isZh), isZh);
  if (table.breakpoints1.length < 2 || (dimension === '2D' && table.breakpoints2.length < 2))
    errors.push(tr('每个轴至少保留两个断点', 'Each axis needs at least two breakpoints'));
  if (table.data.some(row => row.some(factor => !(factor > 0))))
    errors.push(tr('修正系数必须大于 0', 'Factors must be positive'));
  if (dimension === '1D') {
    if (table.breakpoints1.some(height => height < 0)) errors.push(tr('h ÷ R 不能小于 0', 'h ÷ R must be nonnegative'));
    if (table.data[table.data.length - 1]?.[0] !== 1)
      errors.push(tr('远地末行的修正系数必须为 1', 'The last height factor must be 1'));
  } else {
    if (table.breakpoints1[0] !== 0 || table.breakpoints2[0] !== 0)
      errors.push(tr('两条 RPM 轴必须从 0 开始', 'Both RPM axes must start at 0'));
    if (table.data.some((row, index) => row[0] !== 1 || (index === 0 && row.some(factor => factor !== 1))))
      errors.push(tr('任一桨停转时的边界系数必须为 1', 'Factors must be 1 when either propeller is stopped'));
  }
  return errors;
}

export function validatePropellerAero(project: ModelProject): void {
  const isZh = getLanguage() === 'zh-CN';
  const validRatio = (ratio?: number) => ratio === undefined || (Number.isFinite(ratio) && ratio > 0);
  const tablesValid = (tables: AeroFactorTable[], names: readonly string[], dimension: '1D' | '2D') => {
    const seen = new Set<string>();
    for (const table of tables) {
      if (!names.includes(table.name) || seen.has(table.name))
        throw new Error(uiText('重复或未知的推进修正表 {0}', 'Duplicate or unknown propulsion factor table {0}', table.name));
      seen.add(table.name);
      const error = validateFactorTable(table.expression, dimension, isZh)[0];
      if (error) throw new Error(`${table.name} · ${error}`);
    }
    return seen;
  };
  for (const node of project.nodes) {
    if (node.data.componentType !== 'propeller' || node.data.params.disabled) continue;
    const config: PropellerAero | undefined = node.data.params.propeller_aero;
    if (!config) continue;
    const cd = config.diskDragCoefficient;
    if (cd !== undefined && (!Number.isFinite(cd) || cd < 0))
      throw new Error(uiText('{0} 的横向阻力系数必须大于等于 0', 'Disk drag coefficient for {0} must be nonnegative', node.data.label));
    const ground = config.groundEffect;
    if (!ground) continue;
    if (!validRatio(ground.maxCrossflowRatio) || !ground.tables.length)
      throw new Error(uiText('{0} 的地效需要正的横流比上限和至少一张修正表', 'Ground effect for {0} needs a positive crossflow limit and a factor table', node.data.label));
    tablesValid(ground.tables, groundFactorNames, '1D');
  }

  const pairs = project.aircraft?.coaxialPairs;
  if (!pairs?.length) return;
  const mounts = new Map(coaxialMounts(project.nodes, project.edges).map(mount => [mount.engine.id, mount]));
  const used = new Set<string>();
  for (const pair of pairs) {
    const a = mounts.get(pair.firstEngineId), b = mounts.get(pair.secondEngineId);
    if (!a || !b || a === b || used.has(pair.firstEngineId) || used.has(pair.secondEngineId))
      throw new Error(uiText('共轴配对需要两台各连接一副桨的发动机，每台发动机只能配对一次。',
        'A coaxial pair needs two engines with one propeller each. An engine can only belong to one pair.'));
    const spacing = hubSpacingMeters(a.propeller, b.propeller);
    if (spacing === null || spacing <= 0.0000000254)
      throw new Error(uiText('{0} 与 {1} 需要不同的桨毂位置', '{0} and {1} need distinct propeller hub positions', a.engine.data.label, b.engine.data.label));
    used.add(a.engine.id); used.add(b.engine.id);
    const strength = pair.strength ?? 1;
    if (!Number.isFinite(strength) || strength < 0 || strength > 1 || !validRatio(pair.maxFlowRatio))
      throw new Error(uiText('共轴强度需为 0～1，最大来流比需大于 0。', 'Coaxial strength must be 0–1 and the flow limit must be positive.'));
    const tables = tablesValid(pair.tables || [], coaxialFactorNames, '2D');
    if (tables.size && (!tables.has('FIRST_THRUST_FACTOR') || !tables.has('SECOND_THRUST_FACTOR')))
      throw new Error(uiText('共轴实测模式需要两副桨的推力修正表。', 'Calibrated coaxial mode needs both thrust factor tables.'));
  }
}
