import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { XMLParser } from 'fast-xml-parser';

const root = fileURLToPath(new URL('..', import.meta.url));
const directory = await mkdtemp(join(tmpdir(), 'jsbsim-inline-function-'));
const bundle = join(directory, 'render.cjs');
try {
  await build({
    stdin: {
      resolveDir: root,
      loader: 'tsx',
      contents: `
        import { renderToStaticMarkup } from 'react-dom/server';
        import { ReactFlowProvider } from '@xyflow/react';
        import FunctionBlockNode from './client/src/components/expression/FunctionBlockNode';
        import { InlineFunctionEditContext } from './client/src/components/expression/InlineFunctionBlock';
        import SignalEndNode from './client/src/components/expression/SignalEndNode';
        import OperatorBlock from './client/src/components/expression/OperatorBlock';
        import SignalBlockNode from './client/src/components/expression/SignalBlockNode';
        import { treeToGraph } from './client/src/utils/expressionConverter';
        export { estimateSignalEndpointSize } from './client/src/utils/diagramPortGeometry';
        export { expressionAtPath, replaceExpressionAtPath, changeExpressionOperation } from './client/src/utils/expressionConverter';
        export { assignActuatorNumbers, buildSignalGraph, graphToChannels, setFunctionInputs } from './client/src/utils/signalGraph';
        const renderNode = element => renderToStaticMarkup(<ReactFlowProvider>{element}</ReactFlowProvider>);
        export const render = node => renderNode(<SignalBlockNode {...node} />);
        export const renderEditable = node => renderNode(<InlineFunctionEditContext.Provider value={{
          changeConstant: () => {}, selectBlock: () => {},
        }}><SignalBlockNode {...node} /></InlineFunctionEditContext.Provider>);
        export const renderEnd = node => renderNode(<SignalEndNode {...node} />);
        export const renderExpression = expr => {
          const graph = treeToGraph(expr);
          const node = graph.nodes.find(node => node.id === graph.rootId);
          return renderNode(<FunctionBlockNode {...node} selected />);
        };
        export const renderOperator = (inputs, outputs) => renderNode(
          <OperatorBlock node={{ id: 'operator', data: {} }} kind="summer" inputs={inputs} outputs={outputs} />
        );
      `,
    },
    outfile: bundle, bundle: true, platform: 'node', format: 'cjs', jsx: 'automatic', loader: { '.css': 'empty' },
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{
      name: 'server-render-language',
      setup(bundler) {
        bundler.onResolve({ filter: /^\.\.\/i18n$/ }, () => ({ path: 'language', namespace: 'test' }));
        bundler.onLoad({ filter: /^language$/, namespace: 'test' }, () => ({
          contents: 'export const useLanguage = () => ({ isZh: true });',
        }));
      },
    }],
  });
  const { render, renderEditable, renderEnd, renderExpression, renderOperator, assignActuatorNumbers,
    buildSignalGraph, graphToChannels, setFunctionInputs, expressionAtPath, replaceExpressionAtPath,
    changeExpressionOperation, estimateSignalEndpointSize } = createRequire(import.meta.url)(bundle);
  const name = 'aero/coefficient/Cmde';
  const source = process.argv[2] ? await readFile(process.argv[2], 'utf8') : `<function name="${name}"><product>
    <property>aero/qbar-area</property><property>metrics/cbarw-ft</property>
    <property>fcs/elevator-pos-rad</property><value>-1.28</value>
  </product></function>`;
  const xml = source.match(/<function name="aero\/coefficient\/Cmde">[\s\S]*?<\/function>/)?.[0];
  assert.ok(xml, 'Cmde function found in the model');
  const { function: { product } } = new XMLParser().parse(xml);
  const signals = product.property;
  const expression = { kind: 'product', children: [
    ...signals.map(name => ({ kind: 'property', name })), { kind: 'value', value: Number(product.value) },
  ] };
  const channels = [{ name: 'PITCH', items: [{ type: 'function', name, expression }] }];
  const { nodes, edges } = buildSignalGraph(channels, [], { layout: false });
  const node = nodes.find(node => node.data.name === name);
  const html = render(node);
  const portRows = (markup, height) => [...markup.matchAll(/style="top:([\d.]+)%"/g)]
    .map(match => Math.round((height - 2) * Number(match[1]) / 100 + 1));
  assert.match(html, /width:139px;height:146px/);
  assert.deepEqual(portRows(html, 146), [25, 73, 121, 73]);
  for (const y of [24, 72, 120]) assert.match(html, new RegExp('d="M 0 ' + y + ' H '));
  for (const role of ['source', 'sink']) {
    const terminal = nodes.find(item => item.data.signalRole === role);
    const markup = renderEnd(terminal);
    assert.match(markup, /min-width:44px;max-width:240px;height:24px/);
    assert.doesNotMatch(markup, /信号源|信号输出/);
    assert.ok(markup.includes('<span class="sig-end-label" dir="rtl"><bdi dir="ltr">' + terminal.data.signalName.split('/').pop() + '</bdi></span>'));
    assert.ok(markup.includes('title="' + terminal.data.signalName + '"'));
    assert.ok(markup.includes('data-handleid="' + (role === 'source' ? 'out' : 'in') + '"'));
  }
  const throttleEndpoint = renderEnd({ id: 'throttle', data: { signalRole: 'sink', signalName: 'fcs/throttle-pos-norm[12]' } });
  assert.match(throttleEndpoint, /<bdi dir="ltr">throttle-pos-norm\[12\]<\/bdi>/);
  assert.match(throttleEndpoint, /title="fcs\/throttle-pos-norm\[12\]"/);
  assert.deepEqual(estimateSignalEndpointSize('fcs/a'), { width: 44, height: 24 });
  assert.ok(estimateSignalEndpointSize('fcs/throttle-pos-norm[12]').width > 126);
  assert.equal(estimateSignalEndpointSize('fcs/' + 'servo-'.repeat(12) + '[12]').width, 240);
  const multiOutput = renderOperator([{ id: 'in' }], ['out-0', 'out-1', 'out-2', 'out-3']);
  assert.match(multiOutput, /height:194px/);
  assert.deepEqual(portRows(multiOutput, 194), [97, 25, 73, 121, 169]);
  assert.equal([...html.matchAll(/class="inline-function-wire"/g)].length, 5);
  assert.match(html, /class="inline-function-operator inline-function-result"[^>]*><svg[^>]*aria-label="×"[^>]*><text[^>]*>×<\/text><\/svg><\/div>/);
  assert.match(html, /value="-1\.28"/);
  assert.doesNotMatch(html, /aero\/|metrics\/|fcs\//);
  const connectedEdges = edges.filter(edge => edge.source === node.id || edge.target === node.id);
  assert.equal(connectedEdges.length, 4);
  assert.ok(connectedEdges.every(edge => edge.label === undefined && edge.data.signal));

  const previewExpression = { kind: 'product', children: [
    { kind: 'property', name: 'fcs/input' }, { kind: 'value', value: 0.017 }, { kind: 'urandom' },
  ] };
  const previewNode = { id: 'preview', data: { itemType: 'function', expression: previewExpression, inputs: ['fcs/input'] } };
  for (const manualSize of [undefined, { width: 340, height: 190 }]) {
    const preview = renderEditable({ ...previewNode, data: { ...previewNode.data, manualSize, inlineSelectedPath: [2] } });
    const [, width, height] = preview.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/).map(Number);
    if (!manualSize) assert.deepEqual([width + 2, height + 2], [139, 74]);
    const boxes = Array.from(preview.matchAll(/style="left:([\d.]+)px;top:([\d.]+)px;width:(\d+)px;height:(\d+)px"/g),
      match => match.slice(1).map(Number));
    assert.equal(boxes.length, 3);
    const left = Math.min(...boxes.map(([x]) => x));
    const right = Math.max(...boxes.map(([x, , w]) => x + w));
    const top = Math.min(...boxes.map(([, y]) => y));
    const bottom = Math.max(...boxes.map(([, y, , h]) => y + h));
    assert.equal(left + right, width, 'The visible diagram is centered horizontally');
    assert.equal(top + bottom, height, 'The visible diagram is centered vertically');
    assert.ok(top > 0 && left > 0);
    assert.ok(boxes[0][1] + boxes[0][3] < boxes[1][1], 'Neighboring operands have space between them');
    assert.ok(boxes[0][0] + boxes[0][2] < boxes[2][0], 'The operator column has a separate wire corridor');
    assert.match(preview, new RegExp(`class="inline-function-wire" d="M [\\d.]+ ${height / 2} H ${width}"`));
    assert.match(preview, /<button[^>]*class="inline-function-operator nodrag nopan"[^>]*aria-label="编辑均匀随机"[^>]*aria-pressed="true"/);
    assert.equal([...preview.matchAll(/aria-pressed="true"/g)].length, 1, 'Only the selected inner operator is highlighted');
    assert.match(preview, /<input[^>]*value="0.017"/);
    assert.doesNotMatch(preview, /readonly/);
  }
  assert.doesNotMatch(renderEditable({ ...previewNode, data: { ...previewNode.data, disabled: true } }), /aria-label="编辑均匀随机"/);

  const nested = { kind: 'not', child: { kind: 'mod', left: previewExpression, right: { kind: 'value', value: 3 } } };
  const random = changeExpressionOperation(expressionAtPath(nested, [0, 0, 2]), 'random');
  const changedNested = replaceExpressionAtPath(nested, [0, 0, 2], random);
  assert.equal(changedNested.child.left.children[2].kind, 'random');
  assert.equal(nested.child.left.children[2].kind, 'urandom');
  assert.equal(changedNested.child.right, nested.child.right);
  assert.deepEqual(changeExpressionOperation(previewExpression, 'sum'), { kind: 'sum', children: previewExpression.children });
  assert.equal(changeExpressionOperation(previewExpression, 'quotient'), previewExpression, 'Changing an operator cannot drop an operand');

  const sumName = 'fcs/gimbal-outer-rad[0]';
  const sum = render({ id: 'sum', data: { itemType: 'summer', name: sumName,
    inputs: ['fcs/gimbal-travel-rad', 'fcs/gimbal-trim-rad'], cliptoMin: '-1', cliptoMax: '1' } });
  assert.ok(sum.includes(`title="${sumName}\n限幅 [-1, 1]"`));
  assert.match(sum, /<text[^>]*>Σ<\/text>/);
  assert.doesNotMatch(sum, /diagram-caption|diagram-clip/);
  assert.match(sum, /data-handleid="in-1"/);
  assert.match(sum, /data-handleid="out"/);

  const sensor = render({ id: 'sensor', data: { itemType: 'sensor', name: 'fcs/long_rad',
    inputs: ['fcs/long-ideal-rad'], cliptoMin: '-1', cliptoMax: '1' } });
  assert.match(sensor, /<text[^>]*>sensor<\/text>/);
  assert.ok(sensor.includes('title="fcs/long_rad\n限幅 [-1, 1]"'));
  assert.doesNotMatch(sensor, /diagram-caption|diagram-clip/);
  assert.match(sensor, /data-handleid="in-0"/);
  assert.match(sensor, /data-handleid="out"/);

  const gainCases = [
    ['pure_gain', { gain: { value: '-2.125' } }, '-2.13'],
    ['pure_gain', { gain: { value: '-0.000125' } }, '0.00'],
    ['scheduled_gain', { gain: { value: 'fcs/gimbal-travel-rad' } }, 'fcs/gimbal-travel-rad', 'gimbal-travel-rad'],
    ['pure_gain', {}, '1.00'],
  ];
  for (const [itemType, compProps, value, label = value] of gainCases) {
    const gain = render({ id: 'gain', data: { itemType, compProps, name: 'fcs/scaled',
      inputs: ['fcs/command'], cliptoMin: '-1', manualSize: { width: 200, height: 80 } } });
    assert.match(gain, /class="diagram-block\s+diagram-gain-block\b/);
    assert.match(gain, /<path d="M 0 0 L 198 39 L 0 78 Z"/);
    assert.ok(gain.includes(`<bdi dir="ltr">${label}</bdi>`));
    assert.ok(gain.includes(`title="fcs/scaled\n增益 ${value}\n限幅 [-1, ∞]"`));
    assert.doesNotMatch(gain, /diagram-caption|diagram-clip|class="operator-symbol/);
    assert.deepEqual(portRows(gain, 80), [40, 40]);
    assert.match(gain, /data-handleid="in-0"/);
    assert.match(gain, /data-handleid="out"/);
  }
  const compactGain = render({ id: 'compact-gain', data: { itemType: 'pure_gain', inputs: ['fcs/command'],
    compProps: { gain: { value: '-fcs/gimbal-travel-rad' } } } });
  assert.match(compactGain, /width:112px;height:48px/);
  assert.match(compactGain, /<path d="M 0 0 L 110 23 L 0 46 Z"/);
  assert.match(compactGain, /<bdi dir="ltr">-gimbal-travel-rad<\/bdi>/);

  const [left, right] = expression.children;
  const operatorSamples = [
    [{ kind: 'product', children: [left, right] }, '×'],
    [{ kind: 'sum', children: [left, right] }, 'Σ'],
    [{ kind: 'pow', base: left, exponent: right }, '^'],
    [{ kind: 'sqrt', child: left }, '√'],
    [{ kind: 'and', children: [left, right] }, '∧'],
    [{ kind: 'or', children: [left, right] }, '∨'],
    [{ kind: 'not', child: left }, '¬'],
  ];
  for (const [expr, symbol] of operatorSamples) {
    const node = renderExpression(expr);
    assert.ok(node.includes(`>${symbol}</text>`));
    assert.doesNotMatch(node, /diagram-caption|fn-block-add-port/);
  }

  const signalField = value => ({ value, attrs: {} });
  const effectors = [{ name: 'Effectors', items: [
    { type: 'actuator', name: 'fcs/elevator-actuator' },
    { type: 'actuator', name: 'Front Right', output: 'fcs/throttle-pos-norm[0]', componentProps: {
      input: signalField('fcs/throttle-cmd-norm[0]'), clipto_min: signalField('0'), clipto_max: signalField('1'),
    } },
    { type: 'actuator', name: 'ESC1', output: 'fcs/esc-out[4]', componentProps: { lag: signalField('9.6') } },
    { type: 'actuator', name: 'fcs/board-esc[12]' },
  ] }];
  const effectorsGraph = buildSignalGraph(effectors, [], { layout: false });
  const actuators = effectorsGraph.nodes.filter(node => node.data.itemType === 'actuator');
  assert.deepEqual(actuators.map(node => node.data.actuatorNumber), ['2', '0', '1', '12']);
  for (const node of actuators) {
    const html = render(node);
    assert.match(html, /class="diagram-symbol-center diagram-actuator-symbol"><svg[^>]*aria-label="作动器输出"/);
    assert.match(html, /<path d="M 8 36 H 24 V 16 H 56 V 36 H 72"[^>]*><\/path><\/svg><span class="diagram-caption">\d+<\/span><\/div>/);
    assert.doesNotMatch(html, /diagram-clip/);
  }
  const frontRight = render(actuators[1]);
  assert.ok(frontRight.includes('title="Front Right\nfcs/throttle-pos-norm[0]\n限幅 [0, 1]"'));
  assert.match(frontRight, /data-handleid="in-0"/);
  assert.match(frontRight, /data-handleid="out"/);
  assert.deepEqual(graphToChannels(effectorsGraph.nodes, effectorsGraph.edges, effectors), effectors);

  const draft = { data: { itemType: 'actuator', name: '' } };
  assignActuatorNumbers([...actuators, draft]);
  assert.equal(draft.data.actuatorNumber, '3');
  draft.data.name = 'Actuator2';
  assignActuatorNumbers([...actuators, draft]);
  assert.equal(actuators[0].data.actuatorNumber, '3');
  assert.equal(draft.data.actuatorNumber, '2');

  const replacement = [signals[0], 'metrics/other-chord-ft', signals[2]];
  const changed = setFunctionInputs(structuredClone(expression), replacement);
  changed.children[3].value = -0.85;
  const changedChannels = [{ name: 'PITCH', items: [{ type: 'function', name, expression: changed }] }];
  const revised = buildSignalGraph(changedChannels);
  assert.deepEqual(graphToChannels(revised.nodes, revised.edges, channels), changedChannels);
  assert.equal(expression.children[1].name, signals[1]);
  const lookup = { kind: 'table', tableType: '2D', var1: signals[0], var2: signals[1],
    breakpoints1: [0, 1], breakpoints2: [0, 1], data: [[0, 1], [2, 3]] };
  const withTable = buildSignalGraph([{ name: 'PITCH', items: [{
    type: 'function', name, expression: { kind: 'product', children: [lookup, { kind: 'value', value: 2 }] },
  }] }], [], { layout: false });
  const owner = withTable.nodes.find(node => node.data.name === name);
  const separateTable = withTable.nodes.find(node => node.data.kind === 'tablePreview');
  assert.ok(withTable.edges.some(edge => edge.source === separateTable.id && edge.target === owner.id));
  assert.doesNotMatch(render(owner), /inline-function-table/);
  console.log('PASS: triangular gains, numbered actuators, operator-only blocks, aligned wires, and signal/constant serialization.');
} finally {
  await rm(directory, { recursive: true, force: true });
}
