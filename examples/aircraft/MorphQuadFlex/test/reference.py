"""Only the bank target and its derivatives are exported. No servo or rate measurements drive the model."""
from pathlib import Path
import sys
import numpy as np
from pyulog import ULog
log = ULog(sys.argv[1],message_name_filter_list=['vector_attitude_reference'])
r = log.get_dataset('vector_attitude_reference').data
t = (r['timestamp']-float(log.start_timestamp))*1e-6
u = np.arange(245,254.001,.02)
result = [np.interp(u,t,r['bank'])]
for name in ['omega_ned','alpha_ned']:
    projected = np.cos(r['heading'])*r[name+'[0]']+np.sin(r['heading'])*r[name+'[1]']
    result.append(np.interp(u,t,projected))
assert -75 < np.degrees(result[0][0]) < -74 and -89 < np.degrees(result[0][-1]) < -88
np.savetxt(Path(__file__).with_name('bank63.dat'),np.array(result).T,fmt='%.9g')
