"""Offline W6 regression. Requires a full WorkshopW6_07.jve and mujoco==4.2.0."""
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET

import mujoco as mj

editor = Path(__file__).resolve().parents[1]
bundle = editor / 'src-tauri/resources/builtin-simulation'
source = Path(sys.argv[1]).resolve().read_bytes()
assert mj.mj_version() == 4002000 and source.count(b'mass="2.053"') == 1


def compare(report, model, torque=0):
    assert report['compiled_mjcf'] and report['joints'] == 10
    assert math.isclose(report['mass_kg'], model.body_subtreemass[1], abs_tol=1e-8)
    d = mj.MjData(model)
    d.ctrl[model.actuator('L_Wheel_drive').id] = torque
    mj.mj_step(model, d, nstep=round(report['steps'] * report['dt'] / model.opt.timestep))
    mj.mj_forward(model, d)
    assert abs(d.xpos[1, 2] + report['down_m']) < 1e-7
    assert abs(math.degrees(math.asin(d.xmat[1, 6])) - report['pitch_deg']) < 1e-5
    print('PASS', report['model'], report['mass_kg'], 'kg', report['steps'], 'steps', torque, 'Nm')


def run(work, delta):
    directory = work / str(delta)
    directory.mkdir()
    project = directory / 'model.jve'
    project.write_bytes(source.replace(b'mass="2.053"', b'mass="2.253"') if delta else source)
    model = mj.MjModel.from_xml_path(str(project))
    env = dict(os.environ, JVE_ACTIVE='WorkshopW6_07', JVE_CASE=str(directory))
    env.pop('JVE_TEST_PUBLISH', None)
    subprocess.run(['cargo', 'test', '--offline', '--manifest-path', 'src-tauri/Cargo.toml',
                    '--bin', 'jsbsim-visual-editor', 'jve::runtime::tests::saved_project', '--',
                    '--ignored'], check=True, cwd=editor, env=env)
    report = json.loads((directory / 'pc.json').read_text())
    compare(report, model)
    name = report['model']
    folder = directory / 'runtime' / 'aircraft' / name
    assert (folder / 'model.mjb').stat().st_size < len(source) / 100
    xml = folder / (name + '.xml')
    tree = ET.parse(xml)
    assert not tree.findall('input') and not tree.findall('output')
    # Channel 4 is the left wheel, but the corresponding MJCF actuator is 1.
    prop = ET.SubElement(tree.find('flight_control'), 'property', value='0.6')
    prop.text = 'robot/joint[4]/target'
    tree.write(xml, encoding='unicode')
    cmd = [bundle / 'bin/jsbsim_realtime', '--root', directory / 'runtime', '--model', name,
           '--steps', '110', '--no-network', '--no-log', '--no-realtime', '--output', directory / 'logs']
    output = subprocess.check_output(cmd, cwd=directory, text=True, timeout=15)
    compare(json.loads(output.split('RESULT ')[-1]), model, .6)
    (folder / 'model.mjb').unlink()
    failed = subprocess.run(cmd, cwd=directory, capture_output=True, text=True, timeout=15)
    assert failed.returncode != 0 and 'model.mjb' in failed.stdout + failed.stderr
    return (folder / 'w6.urdf').read_bytes(), report['mass_kg']


with tempfile.TemporaryDirectory() as temp:
    a, b = [run(Path(temp), v) for v in (False, True)]
    assert a[0] == b[0] and math.isclose(b[1] - a[1], .2)
    print('PASS unchanged URDF, edited outer MJCF and missing MJB refusal')
