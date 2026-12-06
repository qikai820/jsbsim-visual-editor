import { uiText } from '../i18n';
import type { LocalSerialPort } from '../utils/tauriApi';
import EditableComboBox from './EditableComboBox';
import SerialAssistantIcon from './SerialAssistantIcon';

export default function SerialPortPicker({ ports, value, disabled, onChange, onRefresh, refreshing }: {
  ports: LocalSerialPort[];
  value: string;
  disabled: boolean;
  onChange: (path: string) => void;
  onRefresh: () => void;
  refreshing: boolean;
}) {
  return <EditableComboBox className="serial-assistant-port" label={uiText("本机串口（{0}）", "This is a series ({0})", ports.length)} ariaLabel={uiText("本机串口或设备路径", "Current serial or device path")}
    options={ports.map(port => ({ value: port.path, label: port.label }))} value={value} disabled={disabled} onChange={onChange}
    placeholder={uiText("选择串口或输入设备路径", "Select a serial port or enter the device path")} labelAction={<button className="serial-assistant-refresh" type="button" aria-label={uiText("刷新串口", "Refresh Thread")} title={uiText("刷新串口", "Refresh Thread")} disabled={refreshing || disabled} onClick={onRefresh}><SerialAssistantIcon name="refresh" /></button>} />;
}
