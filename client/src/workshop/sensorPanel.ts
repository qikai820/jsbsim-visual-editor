import { type Sensor, makeSensor, sensorDef, sensorFields, validateSensor } from './sensors';
import type { Transform } from './construction';

export function sensorPanel(
  p: Sensor & Transform,
  main: HTMLElement,
  connection: string,
  change: () => void,
  refresh: () => void,
) {
  const def = sensorDef(p.device),
    field = (id: string) => document.getElementById(id)!;
  const parameter = (key: string) => {
    const [name, unit, min, high, step] = sensorFields[key];
    const max = key === 'hfov_deg' && p.device === 'camera' ? 175 : high;
    return `<label>${name}<div><input type="number" data-sensor="${key}" id="sensor-${key}" min="${min}" max="${max}" step="${step}" value="${p.params[key]}" title="${min}–${max} ${unit}"><small>${unit}</small></div></label>`;
  };
  const dims = ['mass_g', 'width_mm', 'depth_mm', 'diameter_mm', 'height_mm'];
  const keys = Object.keys(p.params);
  const guide = p.device === 'gps' ? '天线朝向' : p.device === 'camera' ? '镜头视场' : '扫描视场';
  main.innerHTML = `<div class="boom-panel sensor-panel">
 <section><div class="boom-head"><b>${def.vendor} · ${def.model}</b></div>
 <div class="sensor-fields">${keys
   .filter((k) => dims.includes(k))
   .map(parameter)
   .join('')}</div>
 <div class="build-actions"><button id="sensor-guide" aria-pressed="true" type="button">${guide}</button>
 ${p.device === 'camera' ? '<button id="sensor-front">朝前</button><button id="sensor-down">朝下</button>' : '<button id="sensor-front">朝上</button>'}</div>
 <small>方向相对安装坐标系，示意范围已缩短</small></section>
 <section><div class="boom-head"><b>${def.category}参数</b><small>${def.ports[1].standard}</small></div>
 <div class="sensor-fields">${keys
   .filter((k) => !dims.includes(k))
   .map(parameter)
   .join('')}</div>
 <small>${def.note}</small></section>${connection}</div>`;
  field('member-clamp').onclick = () => {
    p.params = makeSensor(p.device).params;
    refresh();
  };
  field('sensor-front').onclick = () => {
    p.rotation = [0, 0, 0];
    refresh();
  };
  if (p.device === 'camera')
    field('sensor-down').onclick = () => {
      p.rotation = [-90, 0, 0];
      refresh();
    };
  field('sensor-guide').onclick = () => {
    const b = field('sensor-guide');
    b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true'));
    change();
  };
  const inputs = Array.from(main.querySelectorAll<HTMLInputElement>('[data-sensor]'));
  for (const input of inputs)
    input.oninput = () => {
      const params = Object.fromEntries(inputs.map((f) => [f.dataset.sensor!, f.valueAsNumber]));
      try {
        validateSensor({ ...p, params });
      } catch (e) {
        field('pose-error').textContent = (e as Error).message;
        return;
      }
      field('pose-error').textContent = '';
      p.params = params;
      change();
    };
}
