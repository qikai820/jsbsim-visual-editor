"""Check exported editor fixtures with the sibling JSBSim/MuJoCo offline benches."""
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

editor = Path(__file__).resolve().parents[1]
rt = Path(os.environ.get('JSBSIM_REALTIME_ROOT', editor.parent / 'jsbsim_realtime')).resolve()
export = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(rt / 'simulation/w6'))
from run import prepare as prepare_w6
from f450_arm import setup, read_mcap

def simulate(work, name, edited):
    root = work / 'aviation'
    if name == 'w6':
        steps = prepare_w6('open', root)
        script = 'W6PX4.xml'
        binary = rt / 'build/w6/sim/bin/jsbsim_realtime'
        target = root / 'aircraft/W6PX4/w6.urdf'
    else:
        steps = 1800
        setup(root, rt / 'data/aviation', 'moving', 0, 2)
        script = 'F450Arm.xml'
        binary = rt / 'build/pc-mujoco/bin/jsbsim_realtime'
        target = root / 'aircraft/F450_PX4/arm.urdf'
    assert target.read_bytes() == (editor / 'examples/urdf' / target.name).read_bytes()
    if edited:
        shutil.copyfile(export / target.name, target)
    result = subprocess.run([binary, '--root', root, '--script', script,
                             '--no-realtime', '--no-network', '--steps', str(steps),
                             '--output', work / 'log'], capture_output=True, text=True,
                            env=dict(os.environ, JSBSIM_DEBUG='0'), timeout=30)
    assert result.returncode == 0, (result.stdout[-500:], result.stderr[-500:])
    status = json.loads(next(s[7:] for s in result.stdout.splitlines() if s.startswith('RESULT ')))
    assert status['steps'] == steps and status['dt'] == .002
    assert not status['log_failed'] and not status['log_dropped']
    rows = []
    for topic, record in read_mcap(Path(status['log']))[1]:
        if topic != '/jsbsim/telemetry':
            continue
        row = {k.removeprefix('/01/jsbsim/'):v for k,v in record['properties'].items()}
        assert all(math.isfinite(v) for v in row.values())
        assert abs(record['timestamp'] - (len(rows)+1)*.002) < 1e-7
        rows.append(row)
    assert len(rows) == steps
    mass = rows[0]['robot/system/mass-kg']
    peak = max(r['robot/joint[0]/position'] for r in rows)
    print(name, 'export' if edited else 'original', steps, 'steps', mass, 'kg', 'peak J0', peak, flush=True)
    return mass, peak

for name in ['w6','arm']:
    with TemporaryDirectory() as d:
        mass, peak = simulate(Path(d), name, False)
    with TemporaryDirectory() as d:
        new_mass, new_peak = simulate(Path(d), name, True)
    if name == 'w6':
        assert abs(mass-11.819)<1e-5 and abs(new_mass-mass-(.600-1.1875))<1e-5
    else:
        assert abs(peak-.20)<.003 and abs(new_peak-.08)<.003
print('PASS exported URDF mass and travel limits in JSBSim/MuJoCo')
