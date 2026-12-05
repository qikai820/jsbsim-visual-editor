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
        import SignalEndNode from './client/src/components/expression/SignalEndNode';
        import OperatorBlock from './client/src/components/expression/OperatorBlock';
        import SignalBlockNode from './client/src/components/expression/SignalBlockNode';
        export { buildSignalGraph, graphToChannels, setFunctionInputs } from './client/src/utils/signalGraph';
        const renderNode = element => renderToStaticMarkup(<ReactFlowProvider>{element}</ReactFlowProvider>);
        export const render = node => renderNode(<SignalBlockNode {...node} />);
        export const renderEnd = node => renderNode(<SignalEndNode {...node} />);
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
  const { render, renderEnd, renderOperator, buildSignalGraph, graphToChannels, setFunctionInputs } = createRequire(import.meta.url)(bundle);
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
  assert.match(html, /width:224px;height:146px/);
  assert.deepEqual(portRows(html, 146), [25, 73, 121, 73]);
  for (const y of [24, 72, 120]) assert.match(html, new RegExp('d="M 0 ' + y + ' C '));
  for (const role of ['source', 'sink']) {
    const terminal = nodes.find(item => item.data.signalRole === role);
    const markup = renderEnd(terminal);
    assert.match(markup, /width:126px;height:24px/);
    assert.doesNotMatch(markup, /信号源|信号输出/);
    assert.ok(markup.includes('>' + terminal.data.signalName.split('/').pop() + '</span>'));
    assert.ok(markup.includes('title="' + terminal.data.signalName + '"'));
    assert.ok(markup.includes('data-handleid="' + (role === 'source' ? 'out' : 'in') + '"'));
  }
  const multiOutput = renderOperator([{ id: 'in' }], ['out-0', 'out-1', 'out-2', 'out-3']);
  assert.match(multiOutput, /height:194px/);
  assert.deepEqual(portRows(multiOutput, 194), [97, 25, 73, 121, 169]);
  assert.equal([...html.matchAll(/class="inline-function-wire"/g)].length, 5);
  assert.match(html, /value="-1\.28"/);
  assert.doesNotMatch(html, /aero\/|metrics\/|fcs\//);
  const connectedEdges = edges.filter(edge => edge.source === node.id || edge.target === node.id);
  assert.equal(connectedEdges.length, 4);
  assert.ok(connectedEdges.every(edge => edge.label === undefined && edge.data.signal));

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
  console.log('PASS: single-line endpoints, parallel input and output rows, aligned internal wires, and signal/constant serialization.');
} finally {
  await rm(directory, { recursive: true, force: true });
}
