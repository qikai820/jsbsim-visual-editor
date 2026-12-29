"""Use the actual preview runner, including XML mounting and private scene frames."""
from pathlib import Path
import json
import os
import sys
import tempfile
import xml.etree.ElementTree as ET

out = Path(sys.argv[1]).resolve()
root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(Path(os.environ.get('JSBSIM_REALTIME_ROOT', root.parent/'jsbsim_realtime'))/'simulation'))
from urdf_preview import simulate

report = []
for case, expected, count in [
        ('w6',11.819,10), ('w6-topology',11.869,10),
        ('arm',1.75,3), ('arm-topology',1.825,4)]:
    arm = case.startswith('arm')
    original = '-' not in case
    src = root/'examples/urdf' if original else out
    name = case+'.urdf'
    model = 'F450_PX4' if arm else 'W6PX4'
    binding = {'file':name, 'backend':'combined' if arm else 'mujoco','substeps':'2' if arm else '4'}
    if arm:
        binding['xyz']='0 0 0.10'
    with tempfile.TemporaryDirectory() as d:
        work = Path(d)
        frames=[]
        result=simulate(work,{'xml':(src/name).read_text(),'binding':binding},frames.append)
        folder = work/'aviation'
        xml = (folder/'aircraft'/model/(model+'.xml')).read_text()
        aircraft = ET.fromstring(xml)
        assert aircraft.find('urdf').attrib==binding
        assert not aircraft.findall('input') and not aircraft.findall('output')
        assert 'dynamics' not in json.loads((folder/'config/models'/(model+'.json')).read_text())
        assert len(result['names'])==count
        assert result['steps']==(1800 if arm else 1000)
        assert len(frames)>=90 and frames[-1]['t']>result['steps']*result['dt']-.1
        assert all(abs(s['mass']-expected)<1e-5 and len(s['positions'])==count for s in frames)
        peak=max(f['positions'][0] for f in frames)
        if arm:
            assert abs(peak-(.2 if original else .08)) < .003
            if not original:
                assert result['names'][-1]=='tip_joint'
        else:
            assert max(f['contacts'] for f in frames)>0
        summary=dict(case=case,mass=frames[-1]['mass'],peakJ0=peak,
                     pitchDeg=frames[-1]['rpy'][1]*180/3.141592653589793,
                     maxContacts=max(f['contacts'] for f in frames),**result)
        print(case,'mass',round(summary['mass'],5),'kg',count,'joints',result['steps'],'steps',
              len(frames),'frames','peak J0',round(peak,6),flush=True)
        report.append(summary)
        sample=out/case
        sample.mkdir(exist_ok=True)
        (sample/(model+'.xml')).write_text(xml)
        (sample/name).write_text((folder/'aircraft'/model/name).read_text())
        (sample/'frames.json').write_text(json.dumps(frames,indent=2)+'\n')
(out/'results.json').write_text(json.dumps(report,indent=2)+'\n')
