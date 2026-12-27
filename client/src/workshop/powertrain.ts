import { propellers } from './assembly';

// Battery-side current is duty * winding current in FGBrushLessDCMotor.
// Solve V*d^2 - (rpm/Kv)*d - I_bat*R = 0 at each static operating point.
// The propeller still accelerates under shaft torque, with independent inertia.
export function staticDrive(index: number) {
  const { motor, bench, noLoadA, diameter } = propellers[index];
  const voltage = bench.voltage_V, kv = motor.parameters.kv_rpm_V!;
  const ohms = motor.parameters.resistance_mohm! / 1000;
  const d = diameter * 0.0254, density = 1.225, sound = 340.294;
  const curve = bench.samples.map(({ throttle_pct, rpm, current_A, thrust_N }) => {
    const emf = rpm / kv, rev = rpm / 60;
    const duty = (emf + Math.sqrt(emf ** 2 + 4 * voltage * ohms * current_A)) / (2 * voltage);
    const watts = emf * (current_A / duty - noLoadA);
    return {
      command: throttle_pct / 100, duty, rpm,
      tipMach: Math.PI * d * rev / sound,
      ct: thrust_N / (density * rev ** 2 * d ** 4),
      cp: watts / (density * rev ** 3 * d ** 5),
    };
  });
  if (curve.some((p, i) => !(p.duty > 0 && p.duty <= 1 && p.ct > 0 && p.cp > 0) ||
    (i && (curve[i-1].rpm >= p.rpm || curve[i-1].duty >= p.duty || curve[i-1].command >= p.command))))
    throw Error('动力台架数据无效 ' + bench.id);
  return { motor: motor.id, prop: bench.prop, bench: bench.id, voltage, kv, noLoadA, ohms, density, sound, curve };
}

const rows = (values: number[][]) => values.map(v => '        ' + v.map(x => +x.toFixed(10)).join(' ')).join('\n');
export function escXml(drive: ReturnType<typeof staticDrive>, i: number) {
  const table = rows([[0, 0], ...drive.curve.map(p => [p.command, p.duty])]);
  return `
    <fcs_function name="ESC ${i}">
      <function><table><independentVar>fcs/throttle-cmd-norm[${i}]</independentVar><tableData>
${table}
      </tableData></table></function>
      <clipto><min>0</min><max>1</max></clipto><output>fcs/throttle-pos-norm[${i}]</output>
    </fcs_function>`;
}

export function propTables({ curve }: ReturnType<typeof staticDrive>) {
  // At rest, helical tip Mach indexes shaft speed for a given diameter and
  // speed of sound. These multipliers are not calibrated for axial inflow.
  const ref = curve.find(p => p.command === 0.65)!;
  const table = (key: string, values: number[][]) =>
    `<table name="${key}" type="internal"><tableData>\n${rows(values)}\n    </tableData></table>`;
  return [
    table('C_THRUST', [-1, 0, 1].map(j => [j, ref.ct])),
    table('C_POWER', [-1, 0, 1].map(j => [j, ref.cp])),
    table('CT_MACH', curve.map(p => [p.tipMach, p.ct / ref.ct])),
    table('CP_MACH', curve.map(p => [p.tipMach, p.cp / ref.cp])),
  ].join('\n  ');
}

// Invert the same piecewise Ct, Cp and ESC tables used by JSBSim, so the
// open-loop bench script distributes thrust, not squared throttle commands.
export function staticThrottle(index: number, fraction: number) {
  const { curve, kv, voltage, ohms, noLoadA, density } = staticDrive(index);
  const { diameter, bench } = propellers[index];
  const d = diameter * 0.0254;
  const target = fraction * bench.samples.find(s => s.throttle_pct === 65)!.thrust_N;
  if (target <= 0) return 0;
  const last = curve[curve.length - 1];
  if (target >= bench.samples[bench.samples.length - 1].thrust_N) return 1;
  const right = curve.findIndex((_, i) => bench.samples[i].thrust_N >= target);
  const b = curve[right], a = curve[Math.max(0, right-1)];
  let lo = right === 0 ? 0 : a.rpm, hi = b.rpm;
  const coef = (rpm: number, k: 'ct' | 'cp') =>
    right === 0 ? b[k] : a[k] + (b[k]-a[k]) * (rpm-a.rpm)/(b.rpm-a.rpm);
  for (let j = 0; j < 32; j++) {
    const rpm = (lo + hi) / 2;
    if (coef(rpm, 'ct') * density * (rpm/60)**2 * d**4 < target) lo = rpm;
    else hi = rpm;
  }
  const amps = noLoadA + coef(hi, 'cp') * density * (hi/60)**2 * d**5 * kv/60;
  const duty = (hi / kv + ohms * amps) / voltage;
  const n = curve.findIndex(p => p.duty >= duty);
  if (n < 0) return last.command;
  const prev = curve[n-1] ?? { duty: 0, command: 0 };
  return prev.command + (duty - prev.duty) / (curve[n].duty - prev.duty) * (curve[n].command - prev.command);
}
