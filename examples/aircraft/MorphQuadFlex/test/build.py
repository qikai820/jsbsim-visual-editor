"""Compile JSBSim and the actual PX4 controller cores locally, with no board transport."""
import argparse
from pathlib import Path
import subprocess as sp

here = Path(__file__).resolve().parent
src = here.parents[4]
p = argparse.ArgumentParser(description=__doc__)
p.add_argument('workdir', type=Path)
p.add_argument('--js', type=Path, default=src/'jsbsim_realtime')
p.add_argument('--px4', type=Path, default=src/'PX4-Autopilot')
p.add_argument('--px-build', type=Path)
p.add_argument('--js-build', type=Path)
args = p.parse_args()
work = args.workdir.resolve()
work.mkdir(exist_ok=True,parents=True)
root = args.px4.resolve()
js = args.js.resolve()
lib = args.js_build or work/'jslib'
gen = args.px_build or root/'build/cuav_7-nano_volirot'
if not args.js_build:
    sp.run(['cmake','-S',js,'-B',lib,'-DCMAKE_BUILD_TYPE=Release','-DBUILD_SHARED_LIBS=OFF','-DBUILD_PYTHON_MODULE=OFF','-DSKBUILD=ON','-DBUILD_DOCS=OFF'],check=True)
    sp.run(['cmake','--build',lib,'--target','libJSBSim','-j','6'],check=True)
source = root/'src/modules/control_allocator/VehicleActuatorEffectiveness'
# Reuse PX4's host-only parameter/registration shims, not its synthetic plant.
stub = (source/'test_morphquad_framework.cpp').read_text().split('static void forward(')[0]
assert 'ActuatorEffectiveness::stopMaskedMotorsWithZeroThrust' in stub and 'v = 180.f; break;' in stub
(work/'host_stubs.hpp').write_text(stub.replace('v = 180.f; break;', 'v = 160.f; break;'))
includes = [work,js/'src',source,gen,gen/'src/lib',root/'platforms/common',root/'platforms/common/include',
            root/'platforms/posix/include', root/'src',root/'src/modules',root/'src/include',root/'src/lib',
            root/'src/lib/matrix',root/'src/lib/control_allocation',root/'src/modules/vector_att_control/VectorAttitude',
            root/'src/modules/vector_rate_control']
files = [here/'loop.cpp',source/'ActuatorEffectivenessMorphQuad.cpp',
         root/'src/modules/vector_att_control/VectorAttitude/VectorAttitude.cpp',
         root/'src/modules/vector_pos_control/VectorPosition/VectorPosition.cpp',
         root/'src/modules/vector_pos_control/VectorPosition/ControlMath.cpp',
         root/'src/modules/vector_rate_control/RateControl/rate_control.cpp']
sp.run(['g++','-std=gnu++17','-O2','-D__PX4_POSIX','-D__PX4_LINUX','-D__EXPORT=','-DMODULE_NAME="frame_loop"']
       + ['-I'+str(d) for d in includes] + files + [lib/'src/libJSBSim.a','-pthread','-o',work/'loop'],check=True)
sp.run(['g++','-std=gnu++17','-O2','-I'+str(js/'src'),here/'static.cpp',
        lib/'src/libJSBSim.a','-pthread','-o',work/'static-frame'],check=True)
