"""Convert verified JVE entries to a private simulator model. Runs in the embedded Python."""
import base64
import ctypes as c
import json
import re
import resource
import sys
import xml.etree.ElementTree as ET


def check(ok, message):
    if not ok:
        raise ValueError(message)


def parse(xml):
    check('<!DOCTYPE' not in xml.upper() and '\0' not in xml, '禁止 DTD 或空字符')
    return ET.fromstring(xml)


def compile_model(xml, library):
    root = parse(xml)
    check(root.tag == 'mujoco', '缺少 MJCF 主模型')
    for node in root.iter():
        check(node.tag not in ('include', 'plugin', 'extension', 'replicate', 'attach', 'composite', 'flexcomp')
              and not any(attr.lower().startswith('file') or attr in ('plugin', 'content_type')
                          for attr in node.attrib), '请使用独立 MJCF，运行时不加载外部文件或插件')
    # The compiler is isolated from the editor process. Only the official
    # double-precision compiler matching the PC and NuttX ABI is supported.
    lib = c.CDLL(library)
    check(lib.mj_version() == 4002000, '需要 MuJoCo 4.2.0')
    ptr, size = c.c_void_p, c.c_int64

    def bind(name, result, *args):
        fn = getattr(lib, name)
        fn.restype, fn.argtypes = result, args
        return fn

    error = c.create_string_buffer(2048)
    spec = bind('mj_parseXMLString', ptr, c.c_char_p, ptr, ptr, c.c_int)(xml.encode(), None, error, len(error))
    check(spec, error.value.decode(errors='replace') or 'MJCF 解析失败')
    try:
        model = bind('mj_compile', ptr, ptr, ptr)(spec, None)
        if not model:
            raise ValueError(bind('mjs_getError', c.c_char_p, ptr)(spec).decode(errors='replace'))
        try:
            n = bind('mj_sizeModel', size, ptr)(model)
            check(32 <= n <= 8 * 1024 * 1024, 'MJB 大小超出仿真机限制')
            buf = c.create_string_buffer(n)
            bind('mj_saveModel', None, ptr, ptr, ptr, size)(model, None, buf, n)
            return {'base64': base64.b64encode(buf.raw).decode()}
        finally:
            bind('mj_deleteModel', None, ptr)(model)
    finally:
        bind('mj_deleteSpec', None, ptr)(spec)


def convert(name, alias, files, native, library):
    src, dst = 'aircraft/' + name + '/', 'aircraft/' + alias + '/'
    main = src + name + '.xml'
    cfg = 'config/models/' + name + '.json'
    config = json.loads(files.get(cfg, '{}'))
    aircraft = parse(files[main])
    check(aircraft.tag == 'fdm_config', '缺少 JSBSim 模型入口')
    binding = aircraft.find('urdf')
    dynamics = config.get('dynamics', {})
    check(binding is None or not dynamics, '重复的动力学配置')
    backend = binding.get('backend', 'mujoco') if binding is not None else dynamics.get('backend', 'jsbsim')
    standalone = backend in ('mujoco', 'bullet') and not any(aircraft.findall(t) for t in ('input', 'output'))
    out = {}
    if standalone:
        check(not config.get('urdf_world'), '独立 MJCF 的地面与环境需在主模型中定义')
        if binding is None:
            check(not set(dynamics) - {'backend', 'model', 'substeps', 'fixed_base'},
                  '请将独立模型的环境设置移入 MJCF')
            binding = ET.Element('urdf', file=dynamics['model'], backend='mujoco',
                                 substeps=str(dynamics.get('substeps', 2)),
                                 fixed_base=json.dumps(dynamics.get('fixed_base', False)))
            config.pop('dynamics')
            aircraft.insert(0, binding)
        check(src + binding.get('file', '') in files, '缺少 URDF 关节映射')
        binding.set('mjb', 'model.mjb')
        out[dst + 'model.mjb'] = compile_model(native, library)
    elif binding is not None:
        check('mjb' not in binding.attrib, '联合或外设模型不能加载独立 MJB')
    if dynamics.get('aircraft') == name:
        dynamics['aircraft'] = alias
    aircraft.set('name', alias)
    # Isolate shared engine and system definitions from already installed
    # aircraft. Preserve the original .jve and its editor-only resources.
    shared = {}
    for path in files:
        if path.startswith(('engine/', 'systems/')) and path.endswith('.xml'):
            directory, stem = path[:-4].split('/', 1)
            check(stem not in shared, '全局组件重名 ' + stem)
            shared[stem] = (directory, alias + '_' + stem)
    for path, text in files.items():
        if path == cfg:
            continue
        if path.startswith(src):
            target = dst + (alias + '.xml' if path == main else path[len(src):])
        elif path == 'scripts/' + name + '.xml':
            target = 'scripts/' + alias + '.xml'
        elif path.startswith(('engine/', 'systems/')) and path.endswith('.xml'):
            target = '/'.join(shared[path[:-4].split('/', 1)[1]]) + '.xml'
        else:
            continue
        if path.endswith('.xml'):
            tree = aircraft if path == main else parse(text)
            for node in tree.iter():
                ref = node.get('file')
                if ref:
                    check(re.fullmatch(r'[\w./-]+', ref) and not ref.startswith('/') and '..' not in ref,
                          '非法引用 ' + ref)
                    key = ref.removesuffix('.xml')
                    if key in shared and src + key + '.xml' not in files:
                        node.set('file', shared[key][1] + ('.xml' if ref.endswith('.xml') else ''))
                if node.tag == 'use' and node.get('aircraft') == name:
                    node.set('aircraft', alias)
            out[target] = ET.tostring(tree, encoding='unicode')
        elif path.endswith('.urdf'):
            parse(text)
            out[target] = text
    out['config/models/' + alias + '.json'] = json.dumps(config, allow_nan=False)
    # PC dry runs must never open a model-defined USB device or HIL socket.
    # Keep the actual deployment carrier intact for the regular HIL workflow.
    for node in aircraft.findall('input') + aircraft.findall('output'):
        aircraft.remove(node)
    check(not aircraft.findall('child'), '工程试跑暂不支持子机')
    return {'files': out, 'trial': ET.tostring(aircraft, encoding='unicode')}


if __name__ == '__main__':
    resource.setrlimit(resource.RLIMIT_CPU, (15, 16))
    resource.setrlimit(resource.RLIMIT_AS, (1024**3, 1024**3))
    try:
        json.dump(convert(**json.load(sys.stdin), library=sys.argv[1]), sys.stdout)
    except Exception as exc:
        sys.exit('JVE 编译失败  ' + str(exc)[:1200])
