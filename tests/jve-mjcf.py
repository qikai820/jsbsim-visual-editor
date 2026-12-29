"""Check the editor's local regression fixtures with the official MuJoCo loader."""
import base64
import hashlib
import io
import json
from pathlib import Path
import sys
import zipfile

import mujoco as mj
import numpy as np


def fields(model):
    return {
        mj.mj_id2name(model, mj.mjtObj.mjOBJ_TEXT, i):
            model.text_data[a:a + n - 1]
        for i, (a, n) in enumerate(zip(model.text_adr, model.text_size))
    }


def check(path):
    model = mj.MjModel.from_xml_path(str(path))
    ext = fields(model)
    header = json.loads(ext['jve.project'])
    archive = base64.b64decode(ext['jve.archive'], validate=True)
    assert header['version'] == 1
    assert hashlib.sha256(archive).hexdigest() == header['archiveSha256']
    with zipfile.ZipFile(io.BytesIO(archive)) as package:
        project = json.loads(package.read('project.jveproj'))
        assert header['active'] == project['active']
        assert header['models'] == project['models']
        assert package.testzip() is None
    if header['active'] == 'WorkshopW6_07':
        assert (model.nbody - 1, model.njnt - 1, model.neq, model.nu, model.nsensor) == (19, 10, 2, 6, 20)
        assert np.isclose(model.body_mass.sum(), 11.819)
        assert model.actuator('L_Wheel_drive').id != model.actuator('R_Wheel_drive').id
    if header['active'] == 'MorphQuad':
        assert model.site('jve_thruster_7').id >= 0
        assert np.isclose(model.body_mass.sum(), 4.56)
    data = mj.MjData(model)
    mj.mj_step(model, data, nstep=150)
    assert np.isfinite(data.qpos).all() and not np.any(data.warning.number)
    assert np.isclose(data.time, 150 * model.opt.timestep)
    xml = mj.MjSpec.from_string(path.read_text(encoding='utf-8')).to_xml()
    assert fields(mj.MjModel.from_xml_string(xml)) == ext
    print(f'PASS {path.name} {model.nbody - 1} bodies, {model.neq} constraints, 150 steps, project preserved')


if __name__ == '__main__':
    print('MuJoCo', mj.__version__)
    for filename in sys.argv[1:]:
        check(Path(filename))
