#!/usr/bin/env python3
"""Extract only the default 100 g table pose trace from run_robot_sweep.py."""
import argparse
import json
from math import remainder, radians, tau
from pathlib import Path
import sys

root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('mcap', type=Path)
parser.add_argument('--simulator', type=Path, default=root.parent / 'jsbsim_realtime')
args = parser.parse_args()
sys.path.insert(0, str(args.simulator / 'boards/pc/x86_64/tests'))
from mcap_reader import read_mcap

_, messages = read_mcap(args.mcap)
rows = []
for topic, sample in messages:
    if topic != '/jsbsim/telemetry':
        continue
    p = {k.removeprefix('/01/jsbsim/robot/'):v for k,v in sample['properties'].items()}
    if (sample['model'] != 'HoverArm' or p['table-height-m'] != .75 or p['payload/mass-kg'] != .1
            or abs(sample['timestamp'] - (len(rows)+1)*.02) > .0001):
        raise ValueError('Expected 50 Hz HoverArm telemetry from table-100g')
    # NED metres, base roll/pitch/yaw radians, extension and finger travel
    # metres, box NED and roll/pitch/yaw, clearance metres, total grip N.
    values = [p['base/'+a+'-m'] for a in ('north','east','down')]
    values += [remainder(radians(sample[a+'_deg']), tau) for a in ('roll','pitch','yaw')]
    values += [p[f'joint[{i}]/position'] for i in range(3)]
    values += [p['payload/'+a+'-m'] for a in ('north','east','down')]
    values += [p['payload/'+a+'-rad'] for a in ('roll','pitch','yaw')]
    values += [p['payload/clearance-m'], p['payload/grip-n']]
    rows.append(json.dumps([round(v*10000) for v in values],separators=(',',':')))
if len(rows) != 820:
    raise ValueError('Expected 16.4 seconds of samples')
(root / 'client/src/sim/hoverArmTrace.json').write_text('[\n'+',\n'.join(rows)+'\n]\n')
