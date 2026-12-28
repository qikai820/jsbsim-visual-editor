import f450 from './f450/model.json';

// The project picker, model catalog and model compiler use the same identities.
export const projects = [
  {
    id: 'quad',
    model: 'WorkshopQuad',
    zh: '四旋翼抓取平台',
    en: 'Quadrotor gripper',
    spec: '四轴动力、自由机架与三轴机械臂',
  },
  {
    id: 'arm',
    model: 'WorkshopArm',
    zh: '机械臂试验台',
    en: 'Arm test bench',
    spec: '固定底座、三轴机械臂与平行夹爪',
  },
  {
    id: 'voliro_t',
    model: 'WorkshopVoliroT',
    zh: 'Voliro-T',
    en: 'Voliro-T',
    spec: '双侧共轴倾转、上下双尾桨与起落架',
  },
  {
    id: 'w6',
    model: 'WorkshopW6',
    zh: 'W6 双轮足机器人',
    en: 'W6 wheel-legged robot',
    spec: '双侧五连杆、轮毂驱动与线束',
  },
  { id: 'f450', model: f450.aircraft, zh: 'F450_PX4', en: 'F450_PX4', spec: '四旋翼、伸臂与双指抓取试验' },
] as const;
export const projectModel = (id: Project) => projects.find(project => project.id === id)!.model;

export type Project = (typeof projects)[number]['id'];
export function isProject(value: unknown): value is Project {
  return projects.some(p => p.id === value);
}
const key = 'workshop.project';
export const quadKey = 'workshop.assembly.v1';
export const armKey = 'workshop.arm.v1';

export function currentProject(): Project {
  const requested = new URLSearchParams(location.search).get('assembly');
  if (isProject(requested)) return requested;
  try {
    const saved = localStorage.getItem(key);
    if (!requested && isProject(saved)) return saved;
    // Earlier versions shared a single draft between the two mounting modes.
    if (JSON.parse(localStorage.getItem(quadKey) || 'null')?.standalone) return 'arm';
  } catch {
    /* The workspace also works without persistent storage. */
  }
  return 'quad';
}
export function rememberProject(id: Project) {
  try {
    localStorage.setItem(key, id);
  } catch {
    /* Session only. */
  }
  const url = new URL(location.href);
  if (!url.searchParams.has('assembly') && !url.searchParams.has('replay')) return;
  url.searchParams.delete('assembly');
  url.searchParams.delete('replay');
  try {
    history.replaceState(history.state, '', url);
  } catch {
    // Some embedded webviews restrict history changes on custom protocols.
  }
}
