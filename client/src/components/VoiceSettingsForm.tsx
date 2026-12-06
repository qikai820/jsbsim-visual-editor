import { uiText } from '../i18n';
import type { VoiceConfig } from '../voice/model';
export default function VoiceSettingsForm({value,onChange,onSave,onProbe,busy,recorders}:{
  value:VoiceConfig;onChange:(value:VoiceConfig)=>void;onSave:()=>void;onProbe:()=>void;busy:boolean;recorders:string[];
}) {
  const set=(patch:Partial<VoiceConfig>)=>onChange({...value,...patch});
  const api=(key:'llm'|'asr'|'tts',label:string)=> <div className="voice-api-fields">
    <label>{label}{uiText("地址", " Address")}<input aria-label={uiText("{0}地址", "{0} Address", label)} value={value[key].baseUrl} onChange={e=>set({[key]:{...value[key],baseUrl:e.target.value}})}/></label>
    <label>{uiText("模型名称", "Model Name")}<input aria-label={uiText("{0}模型", "{0} Model", label)} value={value[key].model} onChange={e=>set({[key]:{...value[key],model:e.target.value}})}/></label>
    <label>{uiText("API Key（本机服务可留空）", "API Key (in-house service available)")}<input aria-label={`${label}API Key`} type="password" autoComplete="off" value={value[key].apiKey} onChange={e=>set({[key]:{...value[key],apiKey:e.target.value}})}/></label>
  </div>;
  return <div className="voice-settings"><fieldset disabled={busy}>
    <label className="voice-check"><input aria-label={uiText("启用大模型语音操作", "Enable large model voice operations")} type="checkbox" checked={value.enabled} onChange={e=>set({enabled:e.target.checked})}/>{uiText("启用大模型语音操作", "Enable large model voice operations")}</label>
    <p>{uiText("按键录音，也可输入文字。只在你发出指令后访问配置的服务。", "Click to record or enter text. Access to the configuration only after you have given a command.")}</p>
    <h3>{uiText("指令大模型", "Command Large Model")}</h3>
    <label>{uiText("接口协议", "Interface protocol ")}<select aria-label={uiText("大模型接口协议", "Large Model Interface Protocol")} value={value.llmProtocol} onChange={e=>{const llmProtocol=e.target.value as VoiceConfig['llmProtocol'];set({llmProtocol,llm:{...value.llm,baseUrl:llmProtocol==='ollama'?'http://127.0.0.1:11434':'http://127.0.0.1:8000/v1'}});}}><option value="ollama">Ollama</option><option value="openai">{uiText("OpenAI 兼容（本机 / 局域网 / 云端）", "OpenAI Compatibility (inline / local area network / cloud)")}</option></select></label>
    {api('llm','大模型')}
    <label className="voice-check"><input type="checkbox" checked={value.jsonMode} onChange={e=>set({jsonMode:e.target.checked})}/>{uiText("使用结构化 JSON 输出", "Use structured JSON output")}</label>
    <h3>{uiText("语音识别", "Voice recognition")}</h3>
    <label>{uiText("接口协议", "Interface protocol ")}<select aria-label={uiText("语音识别接口协议", "Voice recognition interface protocol")} value={value.asrProtocol} onChange={e=>{const asrProtocol=e.target.value as VoiceConfig['asrProtocol'];set({asrProtocol,asr:{...value.asr,baseUrl:asrProtocol==='openai'?'http://127.0.0.1:8178/v1':'http://127.0.0.1:8080'}});}}><option value="openai">{uiText("OpenAI 兼容转写", "OpenAI compatible transliteration")}</option><option value="whispercpp">whisper.cpp server</option></select></label>
    {api('asr','语音识别')}
    <div className="voice-field-pair"><label>{uiText("语言", "Languages")}<input aria-label={uiText("语音语言", "Voice Language")} value={value.language} onChange={e=>set({language:e.target.value})}/></label><label>{uiText("录音上限（秒）", "Record maximum (sec)")}<input aria-label={uiText("录音时长上限", "Maximum recording time limit")} type="number" min="5" max="60" value={value.maxRecordSeconds} onChange={e=>set({maxRecordSeconds:e.target.valueAsNumber})}/></label></div>
    <label>{uiText("录音程序", "Sound recording program ")}<select aria-label={uiText("录音程序", "Sound recording program")} value={value.recorder} onChange={e=>set({recorder:e.target.value as VoiceConfig['recorder']})}><option value="auto">{uiText("自动（优先 PipeWire）", "Automatic (Prior PipeWire)")}</option><option value="pw-record">pw-record</option><option value="arecord">arecord</option></select></label>
    <label>{uiText("输入设备（留空使用系统默认麦克风）", "Input Device (System default microphone to leave empty)")}<input aria-label={uiText("麦克风设备", "Microphone equipment")} value={value.inputDevice} onChange={e=>set({inputDevice:e.target.value})}/></label>
    <small>{uiText("已检测录音程序：", "Recorded program detected: ")}{recorders.join('、')||uiText("无；仍可使用文字指令", "None; text commands still available")}</small>
    <h3>{uiText("语音播报", "Voice broadcast")}</h3>
    <label className="voice-check"><input aria-label={uiText("启用语音播报", "Enable voice broadcast")} type="checkbox" checked={value.speakReplies} onChange={e=>set({speakReplies:e.target.checked})}/>{uiText("播报操作结果（需要兼容语音合成服务）", "Report operational results (compatible voice synthesis services required)")}</label>
    {value.speakReplies&&<>{api('tts','语音合成')}<label>{uiText("音色", "Sound")}<input aria-label={uiText("播报音色", "Play the sound.")} value={value.ttsVoice} onChange={e=>set({ttsVoice:e.target.value})}/></label></>}
    <label>{uiText("服务请求超时（秒）", "Service request timed out (sec)")}<input aria-label={uiText("语音请求超时", "Voice request timeout")} type="number" min="5" max="180" value={value.timeoutSeconds} onChange={e=>set({timeoutSeconds:e.target.valueAsNumber})}/></label>
    <p>{uiText("填写基础地址：兼容接口通常以 /v1 结尾；Ollama 和 whisper.cpp 填服务根地址。模型需已在对应服务中部署。", "Fill in the basic address: The compatible interface usually ends at /v1; Ollama and whisper.cpp fill out the root of the service. Models need to be deployed within the corresponding service.")}</p>
    <div className="voice-buttons"><button onClick={onProbe}>{uiText("检查服务连接", "Checking connection…")}</button><button className="voice-primary" onClick={onSave}>{uiText("保存语音配置", "Save Speech Configuration")}</button></div>
  </fieldset></div>;
}
