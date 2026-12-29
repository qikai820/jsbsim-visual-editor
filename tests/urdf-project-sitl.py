"""Run only saved UI snapshots, in fresh, isolated local PX4 SITL instances."""
from contextlib import ExitStack
import fcntl
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import xml.etree.ElementTree as ET

root = Path(os.environ.get('JSBSIM_REALTIME_ROOT', Path(__file__).resolve().parents[2] / 'jsbsim_realtime')).resolve()
out = Path(sys.argv[1]).resolve()


def available(i):
    try:
        with ExitStack() as stack:
            lock = Path(f'/tmp/px4_lock-{i}')
            if lock.is_symlink():
                return False
            if lock.exists():
                if not lock.is_file() or lock.stat().st_uid != os.getuid():
                    return False
                fcntl.lockf(stack.enter_context(lock.open('r+')), fcntl.LOCK_EX | fcntl.LOCK_NB)
            for port in range(26900+4*i, 26904+4*i):
                s = stack.enter_context(socket.socket(socket.AF_INET, socket.SOCK_DGRAM))
                s.bind(('0.0.0.0', port))
        return True
    except OSError:
        return False


def check(model):
    request = json.loads((out / (model+'.request.json')).read_text())
    workshop = model == 'full-slot'
    if workshop:
        assert request['project']['main']['name'] == 'W6PX4.xml'
        robot = ET.fromstring(request['xml'])
        assert robot.get('name').startswith('WorkshopW6_') and len(robot.findall('joint')) >= 10
    else:
        project = json.loads((out / (model+'.project.json')).read_text())
        assert project['version'] == 4
        assert project['files']['urdf']['xml'] == request['xml']
        assert project['project']['aircraft']['urdf'] == request['binding']
        for k in ['main', 'references']:
            assert project['files'][k] == request['project'][k]
    instance = next(i for i in range(29, 9, -1) if available(i))
    folder = out / ('sitl-'+model)
    folder.mkdir()
    (folder/'request.json').write_text(json.dumps(request))
    print('Starting', model, instance, request['preset'], flush=True)
    with (folder/'frames.log').open('w') as log, subprocess.Popen(
            [sys.executable, '-B', '-u', 'simulation/urdf_sitl.py', str(folder), str(instance)],
            cwd=root, stdin=subprocess.PIPE, stdout=log) as proc:
        try:
            status = proc.wait(timeout=150)
        except BaseException:
            proc.stdin.close()
            raise
        assert not status, status
    arm = model == 'F450_PX4'
    library = folder / ('run/px4-f450/jsbsim' if arm else 'legs/aviation')
    if workshop:
        model = 'W6PX4'
    aircraft = library / 'aircraft' / model
    assert (aircraft/request['binding']['file']).read_text() == request['xml']
    xml = ET.parse(aircraft/(model+'.xml'))
    assert xml.find('urdf').attrib == request['binding']
    if arm:
        assert xml.find('input').get('name') == '127.0.0.1'
        assert all(o.get('host') == '127.0.0.1' for o in xml.findall('output'))
        assert xml.find("system[@name='Arm clearance skids']") is not None
    else:
        assert xml.findtext('metrics/wingspan') == ('0.4616' if workshop else '0.4617')
    report = json.loads((folder/'summary.json').read_text())
    frames = [json.loads(line[6:])['frame'] for line in (folder/'frames.log').read_text().splitlines()
              if line.startswith('@SITL {"frame"')]
    assert frames and abs(frames[0]['mass']-report['mass']) < .0001
    print('PASS' if report['passed'] else 'FAIL', model, len(frames), report, flush=True)
    assert report['passed']
    if arm:
        assert report['lifted'] and report['released']
    else:
        assert report['px4_cycles'] == report['steps']


for name in sys.argv[2:] or ['W6PX4','F450_PX4']:
    check(name)
