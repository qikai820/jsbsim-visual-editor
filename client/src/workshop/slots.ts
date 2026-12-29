// Keep the live workshop draft separate from each explicitly generated aircraft.
export const slotId = /^(?:0[1-9]|[12]\d|3[0-2])$/;
export const isSlotModel = (model: string) =>
  /^Workshop(?:Quad|Arm|VoliroT|W6)_\d{2}$/.test(model) && slotId.test(model.slice(-2));

export function slotModel(base: string, id?: string) {
  if (id === undefined) return base;
  if (!slotId.test(id)) throw Error('无效的装配实例编号');
  return base + '_' + id;
}

export type BindWorkshop = (id: string, previous: string, model: string, files: Record<string, string>) => Promise<boolean>;

export type WorkshopSolver = 'jsbsim' | 'combined' | 'mujoco';
const solverOptions = {
  jsbsim: {label:'JSBSim', hint:'原生机体与起落架接地，URDF 关节和抓取功能停用。'},
  combined: {label:'MuJoCo · 联合仿真', hint:'JSBSim 计算气动与推进，MuJoCo 统一积分并处理碰撞。'},
  mujoco: {label:'MuJoCo · 独立机器人', hint:'整机质量和关节均由 URDF 提供，运行时只积分一次。'},
} as const;

// The binding UI and the compiler must agree on what each template can run.
export function assemblySolvers(base: string) {
  const choices: WorkshopSolver[] = base === 'WorkshopVoliroT' ? ['jsbsim','combined']
    : base === 'WorkshopQuad' ? ['combined','jsbsim']
    : base === 'WorkshopW6' || base === 'WorkshopArm' ? ['mujoco'] : [];
  return choices.map(value => ({value,...solverOptions[value]}));
}
