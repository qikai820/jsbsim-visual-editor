"""Refresh the offline workshop template from the sibling simulation library."""
import argparse
import json
from pathlib import Path
import xml.etree.ElementTree as ET

editor = Path(__file__).resolve().parents[1]
target = editor / 'client/src/workshop/voliro/templates.json'
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--check', action='store_true')
parser.add_argument('--project', type=Path, default=editor.parent / 'jsbsim_realtime')
args = parser.parse_args()
library = args.project / 'data/aviation'
source = library / 'aircraft/voliro_t'
geometry = json.loads((editor / 'client/src/sim/voliroTGeometry.json').read_text())
if geometry != json.loads((source / 'data/airframe_geometry_20261111.json').read_text()):
    raise SystemExit('Flight scene and simulation geometry differ')
model = 'WorkshopVoliroT'
base = f'aircraft/{model}/'
files = {}


def xml(node):
    return '<?xml version="1.0"?>\n' + ET.tostring(node, encoding='unicode').strip() + '\n'


def bind(root, path, key, count=1):
    items = root.findall(path)
    if len(items) != count:
        raise ValueError(path)
    for item in items:
        item.text = '{{' + key + '}}'


# Use complete physical and sensor systems, without the board's HIL endpoints.
root = ET.parse(source / 'voliro_t.xml').getroot()
root.set('name', model)
for node in list(root):
    if node.tag in ('input', 'output'):
        root.remove(node)
root.find('fileheader/description').text = 'Voliro-T common tilt workshop model. See assembly.json.'
for tag, field in [('emptywt', 'massKg'), ('ixx', 'ixx'), ('iyy', 'iyy'), ('izz', 'izz')]:
    bind(root, 'mass_balance/' + tag, field)
bind(root, 'ground_reactions/contact/spring_coeff', 'spring', 3)
bind(root, 'ground_reactions/contact/damping_coeff', 'damping', 3)
files[base + model + '.xml'] = xml(root)
for node in root.findall('./*[@file]'):
    name = Path(node.attrib['file']).with_suffix('.xml').name
    path = source / name
    if name == 'TailPropulsion.xml':
        # Keep the two engine files private to this generated model.
        tail = ET.parse(path).getroot()
        for tag, label in [('engine', 'Motor'), ('engine/thruster', 'Prop')]:
            parts = tail.findall(tag)
            if len(parts) != 2 or len({part.attrib['file'] for part in parts}) != 1:
                raise ValueError('Expected a matched pair of M5/M6 tail drives')
            new_name = model + label
            files['engine/' + new_name + '.xml'] = (library / 'engine' / (parts[0].attrib['file'] + '.xml')).read_text()
            for part in parts:
                part.set('file', new_name)
        files[base + name] = xml(tail)
    elif name == 'VoliroTActuators.xml':
        actuator = ET.parse(path).getroot()
        bind(actuator, ".//actuator[@name='vt_shared_pitch']/rate_limit", 'servoRate')
        files[base + name] = xml(actuator)
    elif name == 'VoliroTRotorSpeeds.xml':
        speeds = ET.parse(path).getroot()
        prop = speeds.find("./property[.='fcs/voliro_t/rpm-model/front-max-rpm']")
        prop.set('value', '{{maxRpm}}')
        files[base + name] = xml(speeds)
    else:
        files[base + name] = path.read_text()
files[base + 'initGrnd.xml'] = (source / 'initfile.xml').read_text()
text = json.dumps(files, indent=2, ensure_ascii=False, sort_keys=True) + '\n'
if args.check:
    if target.read_text() != text:
        raise SystemExit('Stale offline template. Run python3 scripts/sync-workshop-voliro.py')
else:
    target.write_text(text)
print('Voliro-T offline template verified:', len(files), 'files')
