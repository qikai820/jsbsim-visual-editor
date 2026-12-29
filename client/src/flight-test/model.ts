import { uiText } from '../i18n';
/** Editable test tree. Execution is compiled to JSBSim event XML, never eval(). */
export const MAX_TEST_SECONDS=14400;
export const MAX_TEST_BYTES=4*1024*1024;
export const MAX_TEST_BLOCKS=400;
export const MAX_EXECUTION_NODES=1024;
export type BlockType = 'observe'|'launch_reference'|'mode'|'arm'|'disarm'|'takeoff'|'land'|'pulse'|'axes'|'neutral'|'throttle'|'channel'|'altitude'|'manual_takeoff'|'manual_recover'|'input_mode'|'attitude'|'attitude_delta'|'heading'|'wait'|'wait_state'|'assert'|'loop'|'branch'|'parallel'|'mark';
export type Params = Record<string, number|string>;
export type TestBlock = { id:string; type:BlockType; p:Params; body?:TestBlock[]; yes?:TestBlock[]; no?:TestBlock[]; lanes?:TestBlock[][] };
export type TestDocument = { version:1; name:string; aircraft:string; initialize:string; blocks:TestBlock[]; duration:number; rateHz:number; throttle:number; clock:'realtime'|'simulation'; onFinish:'hold'|'land'|'release'; onAbort:'hold'|'land'|'release'; requirements?:Record<string,number> };
export const AXES = ['roll','pitch','yaw','throttle'] as const;
export const AXIS_LABEL: Record<string,string> = { get roll() { return uiText("横滚", "Roll"); },get pitch() { return uiText("俯仰", "Pitch"); },get yaw() { return uiText("偏航", "Yaw"); },get throttle() { return uiText("油门", "Throttle"); } };
export const CHANNELS: Record<string,string> = {
  get 'vector-switch'() { return uiText('矢量模式开关（自动映射）', 'Vector Mode Switch (Auto Mapping)'); },
  get 'vector-roll-rate'() { return uiText('矢量横滚速率（RC_MAP_VEC_ROLL）', 'Vector Roll Rate (RC_MAP_VEC_ROLL)'); },
  get 'vector-pitch-rate'() { return uiText('矢量俯仰速率（RC_MAP_VEC_PITCH）', 'Vector Pitch Rate (RC_MAP_VEC_PITCH)'); },
  get 'level-switch'() { return uiText('矢量回平（RC_MAP_LEVEL_SW）', 'Vector Auto-Level (RC_MAP_LEVEL_SW)'); },
  ...Object.fromEntries(Array.from({length:18},(_,i)=>['rc'+(i+1),'RC'+(i+1)])),
  ...Object.fromEntries(Array.from({length:6},(_,i)=>['aux'+(i+1),'AUX'+(i+1)])),
};
export const FIELDS: Record<string,string> = { get 'relative-alt-m'() { return uiText("相对高度 m", "Relative Altitude m"); },get 'roll-deg'() { return uiText("横滚 °", "Roll °"); },get 'pitch-deg'() { return uiText("俯仰 °", "Pitch °"); },get 'roll-rate-rad-s'() { return uiText("横滚角速度 rad/s", "Roll Rate rad/s"); },get 'pitch-rate-rad-s'() { return uiText("俯仰角速度 rad/s", "Pitch Rate rad/s"); },get 'roll-abs-deg'() { return uiText("横滚绝对值 °", "Absolute Roll °"); },get 'pitch-abs-deg'() { return uiText("俯仰绝对值 °", "Absolute Pitch °"); },get 'groundspeed-mps'() { return uiText("地速 m/s", "Ground Speed m/s"); },get 'armed'() { return uiText("已解锁", "Armed"); },get 'landed'() { return uiText("已落地", "Landed"); },get 'mode'() { return uiText("模式代码", "Mode Code"); },get 'height-above-launch-m'() { return uiText("本次起飞高度 m", "Height Above Launch m"); },get 'local-x-m'() { return uiText("本地北向位置 m", "Local North Position m"); },get 'local-y-m'() { return uiText("本地东向位置 m", "Local East Position m"); },get 'climb-rate-mps'() { return uiText("爬升速度 m/s", "Climb Rate m/s"); },get 'yaw-rate-abs-rad-s'() { return uiText("偏航角速度绝对值 rad/s", "Absolute Yaw Rate rad/s"); },get 'sim/rail-contact-mask'() { return uiText("仿真·双杆真实接触掩码", "Simulation · Rail Contact Mask"); },get 'sim/rail-valid-mask'() { return uiText("仿真·双杆有效掩码", "Simulation · Valid Rail Mask"); },get 'sim/rail-released-mask'() { return uiText("仿真·双杆已释放掩码", "Simulation · Released Rail Mask"); } ,
  get 'hil/samples'() { return uiText("闭环有效样本数", "Valid Closed-Loop Samples"); },
  get 'hil/attempts'() { return uiText("闭环探测次数", "Closed-Loop Probes"); },
  get 'hil/timeouts'() { return uiText("闭环超时次数", "Closed-Loop Timeouts"); },
  get 'hil/throttle-confirmed'() { return uiText("25% 油门已回读", "25% Throttle Confirmed"); },
  get 'hil/last-ms'() { return uiText("最近闭环延迟 ms", "Latest Closed-Loop Latency ms"); },
  get 'hil/median-ms'() { return uiText("闭环延迟中位数 ms", "Median Closed-Loop Latency ms"); },
  get 'hil/max-ms'() { return uiText("最大闭环延迟 ms", "Max Closed-Loop Latency ms"); },
};
export const fieldPath=(field:string)=>field.startsWith('sim/')||field.startsWith('hil/')?'test/'+field:'test/fc/'+field;
export const MODES: Record<string,number> = { POSCTL:3,ALTCTL:2,STABILIZED:7,HOLD:4,MANUAL:1,ACRO:5,OFFBOARD:6 };
export const DEFS: Record<BlockType,{label:string;group:string;p:Params}> = {
  observe:{get label() { return uiText("连续状态检查", "Continuous State Check"); },group:'流程控制',p:{field:'height-above-launch-m',min:2.7,max:3.3,duration:10,reference:'absolute'}},
  launch_reference:{get label() { return uiText("记录本次起飞高度", "Record Launch Reference"); },group:'流程控制',p:{}},
  mode:{get label() { return uiText("模式", "Mode"); },group:'飞控动作',p:{mode:'POSCTL',timeout:8}},arm:{get label() { return uiText("解锁", "Arm"); },group:'飞控动作',p:{timeout:8}},disarm:{get label() { return uiText("上锁", "Disarm"); },group:'飞控动作',p:{timeout:8}},
  takeoff:{get label() { return uiText("起飞", "Takeoff"); },group:'飞控动作',p:{altitude:5,timeout:40}},land:{get label() { return uiText("降落", "Land"); },group:'飞控动作',p:{timeout:60}},
  pulse:{get label() { return uiText("打杆", "Stick Pulse"); },group:'遥控输入',p:{axis:'roll',value:20,duration:1}},axes:{get label() { return uiText("多轴打杆", "Multi-Axis Stick Input"); },group:'遥控输入',p:{roll:20,pitch:0,yaw:-15,throttle:50,duration:2}},
  neutral:{get label() { return uiText("姿态回中", "Center Attitude Input"); },group:'遥控输入',p:{}},throttle:{get label() { return uiText("基准油门", "Baseline Throttle"); },group:'遥控输入',p:{value:50}},
  channel:{get label() { return uiText("通道控制", "Channel control"); },group:'遥控输入',p:{channel:'vector-switch',action:'set',value:100}},
  altitude:{get label() { return uiText("油门控高", "Throttle Altitude Control"); },group:'遥控输入',p:{target:5,duration:20,tolerance:.2,hover:50,min:25,max:75,slew:25,response:8,damping:12,trim:1.5,deadzone:6}},
  input_mode:{get label() { return uiText("姿态输入路径", "Attitude Input Path"); },group:'遥控输入',p:{input:'normal'}},
  manual_takeoff:{get label() { return uiText("手动油门起飞", "Manual Throttle Takeoff"); },group:'遥控输入',p:{target:10,climb:.5,tolerance:.3,settle:3,timeout:120,hover:50,max:75,slew:10}},
  manual_recover:{get label() { return uiText("回位", "Return to Position"); },group:'遥控输入',p:{reference:'return',mode:'current',heading:'keep',position:.5,speed:.2,settle:2,maxSpeed:3,maxTilt:20,acceleration:3,rate:30,timeout:120}},
  heading:{get label() { return uiText("航向步进", "Heading Step"); },group:'遥控输入',p:{target:30,hold:10,tolerance:3,rate:10,settle:2,timeout:45}},
  attitude:{get label() { return uiText("姿态角步进", "Attitude Step"); },group:'遥控输入',p:{roll:0,pitch:10,hold:10,tolerance:3,rate:15,settle:.5,timeout:40}},
  attitude_delta:{get label() { return uiText("姿态角增量", "Attitude Increment"); },group:'遥控输入',p:{roll:0,pitch:10,hold:10,tolerance:3,rate:15,settle:.5,timeout:40}},
  wait:{get label() { return uiText("等待", "Wait"); },group:'流程控制',p:{duration:1}},wait_state:{get label() { return uiText("等待状态", "Wait for State"); },group:'流程控制',p:{field:'relative-alt-m',op:'ge',value:3,timeout:10}},
  assert:{get label() { return uiText("检查", "Assert"); },group:'流程控制',p:{field:'roll-abs-deg',op:'le',value:10,timeout:3}},loop:{get label() { return uiText("重复", "Repeat"); },group:'流程控制',p:{count:2}},
  branch:{get label() { return uiText("如果", "If"); },group:'流程控制',p:{field:'relative-alt-m',op:'ge',value:3}},parallel:{get label() { return uiText("并行", "Parallel"); },group:'流程控制',p:{join:'all',timeout:20}},mark:{get label() { return uiText("标记", "Event Marker"); },group:'流程控制',p:{text:'测试事件'}},
};
export const copy = <T,>(v:T):T => JSON.parse(JSON.stringify(v));
let serial=0;
export function makeBlock(type:BlockType):TestBlock { const n:TestBlock={id:'b'+Date.now().toString(36)+(++serial).toString(36),type,p:copy(DEFS[type].p)};if(type==='mark')n.p.text=uiText("测试事件", "Test Event");if(type==='loop')n.body=[];if(type==='branch'){n.yes=[];n.no=[];}if(type==='parallel')n.lanes=[[],[]];return n; }
export function childLanes(n:TestBlock):Array<{slot:string;name:string;blocks:TestBlock[]}> { if(n.type==='parallel')return (n.lanes||[]).map((blocks,i)=>({slot:String(i),name:uiText("分支 {0}", "Branch {0}", String.fromCharCode(65+i)),blocks}));return (['body','yes','no'] as const).filter(k=>n[k]).map(slot=>({slot,name:slot==='body'?uiText("执行", "Execute"):slot==='yes'?uiText("满足", "If True"):uiText("否则", "Otherwise"),blocks:n[slot]!})); }
export function flatten(blocks:TestBlock[]):TestBlock[]{return blocks.flatMap(n=>[n,...childLanes(n).flatMap(l=>flatten(l.blocks))]);}
export function laneAt(blocks:TestBlock[],key:string):TestBlock[]|undefined {if(key==='root')return blocks;const [id,slot]=key.split(':');const n=flatten(blocks).find(n=>n.id===id);return n?.type==='parallel'?n.lanes?.[Number(slot)]:n?.[slot as 'body'|'yes'|'no'];}
export function locate(blocks:TestBlock[],id:string,key='root'):{blocks:TestBlock[];index:number;lane:string}|undefined{for(let i=0;i<blocks.length;i++){if(blocks[i].id===id)return{blocks,index:i,lane:key};for(const l of childLanes(blocks[i])){const found=locate(l.blocks,id,blocks[i].id+':'+l.slot);if(found)return found;}}}
export function duplicate(n:TestBlock):TestBlock {const out=copy(n);function visit(b:TestBlock){b.id=makeBlock(b.type).id;childLanes(b).forEach(l=>l.blocks.forEach(visit));}visit(out);return out;}
export function defaultDocument():TestDocument {return {version:1,name:uiText("并行打杆测试", "Parallel Stick Input Test"),aircraft:'voliro_t',initialize:'reset',duration:60,rateHz:50,throttle:.5,clock:'realtime',onFinish:'hold',onAbort:'hold',blocks:[
  {id:'b1',type:'mode',p:{mode:'POSCTL',timeout:8}},
  {id:'b2',type:'parallel',p:{join:'all',timeout:10},lanes:[[{id:'b3',type:'pulse',p:{axis:'roll',value:20,duration:3}}],[{id:'b4',type:'pulse',p:{axis:'yaw',value:-15,duration:1.5}},{id:'b5',type:'mark',p:{text:uiText("偏航完成", "Yaw Complete")}}]]},
  {id:'b6',type:'wait',p:{duration:1}},
]};}
export function validateDocument(input:unknown):asserts input is TestDocument {
  const d=input as TestDocument;
  if(!d||d.version!==1||typeof d.name!=='string'||d.name.length>100||typeof d.aircraft!=='string'||!d.aircraft.trim()||d.aircraft.length>128||typeof d.initialize!=='string'||!d.initialize.trim()||d.initialize.length>128||!Array.isArray(d.blocks))throw Error(uiText("测试文件结构或机型/初始化标签无效", "Invalid test structure, aircraft, or initialization name."));
  if(!Number.isFinite(d.duration)||d.duration<1||d.duration>MAX_TEST_SECONDS||!Number.isFinite(d.rateHz)||d.rateHz<20||d.rateHz>100||!Number.isFinite(d.throttle)||d.throttle<0||d.throttle>1)throw Error(uiText("测试时长、发送频率或基准油门无效", "Invalid test duration, send rate, or baseline throttle."));
  if(!['realtime','simulation'].includes(d.clock)||![d.onFinish,d.onAbort].every(v=>['hold','land','release'].includes(v)))throw Error(uiText("测试时钟或退出策略无效", "Test clock or exit strategy invalid"));
  if(d.requirements!==undefined&&(!d.requirements||Array.isArray(d.requirements)||Object.entries(d.requirements).some(([k,v])=>!['manual-tilt-deg','altitude-tilt-deg','vector-tilt-deg','morphquad-servo-range-deg','xcd20-takeoff','hil-closed-loop','voliro-t-attitude','ground-hover-cycle'].includes(k)||!Number.isFinite(v)||(k==='hil-closed-loop'?![1,2].includes(v):k==='xcd20-takeoff'?![0,1].includes(v):['voliro-t-attitude','ground-hover-cycle'].includes(k)?v!==1:v<=0||v>120))))throw Error(uiText("测试所需配置无效", "The configuration required for the test is invalid"));
  const hilLatency = d.requirements?.['hil-closed-loop'];
  if(hilLatency===2&&(d.throttle!==0||d.duration>180))throw Error(uiText("闭环台架测试从零油门开始，脚本最长 180 秒", "Close ring shelf test starts with zero gas. Scripts have a maximum of 180 seconds."));
  const seen=new Set<string>();
  function walk(list:TestBlock[],depth:number){if(depth>8||!Array.isArray(list))throw Error(uiText("积木嵌套过深或结构无效", "The building blocks are too deep or structurally invalid"));for(const n of list){
    if(!n||typeof n.id!=='string'||!/^b[a-z0-9_]{0,80}$/i.test(n.id)||seen.has(n.id)||!Object.prototype.hasOwnProperty.call(DEFS,n.type)||!n.p||typeof n.p!=='object')throw Error(uiText("积木类型或标识无效", "The type of building blocks or the marking is invalid"));seen.add(n.id);if(seen.size>MAX_TEST_BLOCKS)throw Error(uiText("最多支持 {0} 个积木", "Up to {0} blocks supported", MAX_TEST_BLOCKS));
    for(const [k,v]of Object.entries(DEFS[n.type].p)){if(n.type==='manual_recover'&&['mode','heading'].includes(k)&&n.p[k]===undefined)continue;if(typeof n.p[k]!==typeof v||(typeof n.p[k]==='number'&&!Number.isFinite(n.p[k])))throw Error(DEFS[n.type].label+uiText(" 参数无效：", " Parameters invalid:")+k);}
    if(Object.keys(n.p).some(k=>!Object.prototype.hasOwnProperty.call(DEFS[n.type].p,k))||(n.body!==undefined&&n.type!=='loop')||((n.yes!==undefined||n.no!==undefined)&&n.type!=='branch')||(n.lanes!==undefined&&n.type!=='parallel'))throw Error(uiText("积木包含不支持的参数或子流程", "The building contains unsupported parameters or sub-processes"));
    const p=n.p,num=(k:string,min:number,max:number)=>{if(Number(p[k])<min||Number(p[k])>max)throw Error(DEFS[n.type].label+uiText(" 参数越界：", " Parameters crossed:")+k);};
    const flowOnly = ['observe','wait','wait_state','assert','loop','branch','parallel','mark'].includes(n.type);
    if(hilLatency===1&&!flowOnly)throw Error(uiText("只读闭环延迟采集脚本只能使用流程控制积木", "Only process-control blocks can be used to delay the collection of scripts in closed loop only"));
    if(hilLatency===2&&!flowOnly&&n.type!=='arm'&&n.type!=='disarm'&&!(n.type==='mode'&&p.mode==='MANUAL')&&!(n.type==='throttle'&&[0,25].includes(Number(p.value))))throw Error(uiText("闭环台架测试使用手动模式、解锁、上锁和 0% / 25% 油门", "The closed ring stand test uses manual mode, unlocking, locking and 0%/ 25% gas door"));
    if(!hilLatency&&String(p.field).startsWith('hil/'))throw Error(uiText("闭环计时字段仅用于闭环延迟采集脚本", "Closed circle time fields are used only for closed loop delayed collection of scripts"));
    if(p.duration!==undefined)num('duration',.02,n.type==='altitude'?MAX_TEST_SECONDS:300);if(p.timeout!==undefined)num('timeout',.1,n.type==='parallel'?MAX_TEST_SECONDS:3600);
    if(n.type==='pulse'){if(!AXES.includes(p.axis as typeof AXES[number]))throw Error(uiText("打杆轴无效", "It's not working."));num('value',p.axis==='throttle'?0:-100,100);}
    if(n.type==='axes')for(const a of AXES)num(a,a==='throttle'?0:-100,100);
    if(n.type==='throttle')num('value',0,100);if(n.type==='takeoff')num('altitude',.5,1000);
    if(n.type==='observe'){if(!Object.prototype.hasOwnProperty.call(FIELDS,String(p.field))||!['absolute','start'].includes(String(p.reference))||Number(p.min)>Number(p.max))throw Error(uiText("连续状态检查范围或字段无效", "The continuous status check range or field is invalid"));num('min',-1e9,1e9);num('max',-1e9,1e9);}
    if(n.type==='channel'){if(!Object.prototype.hasOwnProperty.call(CHANNELS,String(p.channel))||!['set','release'].includes(String(p.action)))throw Error(uiText("通道控制目标或动作无效", "Passage control target or action invalid"));num('value',-100,100);}
    if(n.type==='altitude'){
      num('target',.5,1000);num('tolerance',.05,5);num('hover',5,95);num('min',0,49);num('max',51,100);num('slew',1,100);num('response',.1,100);num('damping',0,100);num('trim',0,20);num('deadzone',0,20);
      if(Number(p.hover)<Number(p.min)||Number(p.hover)>Number(p.max)||Number(p.deadzone)>Math.min(50-Number(p.min),Number(p.max)-50))throw Error(uiText("油门控高：悬停杆位和中位死区须在油门限制内", "Oil gate control high: suspended pole position and medium dead area to be within gas door limits"));
    }
    if(['attitude','attitude_delta'].includes(n.type)){num('roll',-140,140);num('pitch',-140,140);num('hold',.1,60);num('tolerance',.5,10);num('rate',1,30);num('settle',.1,5);if(Number(p.timeout)<=Number(p.hold)+Number(p.settle))throw Error(uiText("姿态角步进超时须大于到位稳定和停留时间", "Attitude angles must move faster than the stable time available to stay"));}
    if(n.type==='heading'){num('target',-180,180);num('hold',.1,60);num('tolerance',.5,10);num('rate',1,30);num('settle',.1,5);if(Number(p.timeout)<=Number(p.hold)+Number(p.settle))throw Error(uiText("航向超时须大于稳定和保持时间", "The course must be longer than stable and sustained."));}
    if(n.type==='input_mode'&&!['normal','vector'].includes(String(p.input)))throw Error(uiText("姿态输入路径无效", "The attitude input path is invalid"));
    if(n.type==='manual_takeoff'){num('target',.5,100);num('climb',.1,2);num('tolerance',.05,1);num('settle',1,10);num('hover',5,70);num('max',51,100);num('slew',1,30);if(Number(p.max)<Number(p.hover)||Number(p.timeout)<Number(p.settle)+10)throw Error(uiText("手动起飞油门或超时配置无效", "The manual take-off door or overtime configuration is invalid."));}
    if(n.type==='manual_recover'){if(!['capture','return','stop'].includes(String(p.reference)))throw Error(uiText("回位原点选项无效", "Unable to return point option"));if(!['current','MANUAL','ALTCTL','POSCTL'].includes(String(p.mode??'current'))||!['keep','reference'].includes(String(p.heading??'keep')))throw Error(uiText("回位模式或航向选项无效", "No return mode or course options are valid"));num('position',.1,2);num('speed',.05,.5);num('settle',1,10);num('maxSpeed',.3,5);num('maxTilt',3,20);num('acceleration',.2,3);num('rate',5,60);if(Number(p.timeout)<=Number(p.settle)+5)throw Error(uiText("回位超时须大于稳定时间加 5 秒", "Return time must be greater than stabilization time plus 5 seconds"));}
    if(n.type==='mode'&&!Object.prototype.hasOwnProperty.call(MODES,String(p.mode)))throw Error(uiText("飞行模式无效", "Invalid flight mode."));
    if(['wait_state','assert','branch'].includes(n.type)&&(!Object.prototype.hasOwnProperty.call(FIELDS,String(p.field))||!['ge','le','gt','lt','eq','ne'].includes(String(p.op))))throw Error(uiText("状态条件无效", "Status condition invalid"));
    if(n.type==='loop'&&(!Number.isInteger(p.count)||Number(p.count)<1||Number(p.count)>20||!Array.isArray(n.body)))throw Error(uiText("循环次数须为 1～20", "The number of cycles must be 1 to 20"));
    if(n.type==='parallel'&&(!['all','any'].includes(String(p.join))||!Array.isArray(n.lanes)||n.lanes.length<2||n.lanes.length>4))throw Error(uiText("并行组须为 2～4 个分支", "Parallel groups shall consist of 2-4 branches"));
    if(n.type==='branch'&&(!Array.isArray(n.yes)||!Array.isArray(n.no)))throw Error(uiText("条件分支结构无效", "Conditional branch structure invalid"));
    if(n.type==='mark'&&String(p.text).length>200)throw Error(uiText("事件名称过长", "Event name is too long"));
    childLanes(n).forEach(l=>walk(l.blocks,depth+1));
  }}walk(d.blocks,0);
}
