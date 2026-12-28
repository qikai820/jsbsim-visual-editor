import { $, btn } from './ui';
import { productModelAvailable } from './parts/productPreview';
import { catalogCategory } from './parts/catalog';
import platePack from './parts/plates.parts.json';
import structurePack from './parts/structure.parts.json';
import rotorPack from './parts/rotors.parts.json';
import { base as templates } from './machining/profile';
import { tubeJob } from './machining/jobs';
import { applyJobs } from './machining/apply';
import { editStock } from './machining/editor';
import { isFastenerPart } from './fasteners';
import { fastenerPack } from './parts/fastenerPack';
import { editFastener, fastenerSpec } from './parts/fastenerEditor';
import { sensorPack, sensorDef, makeSensor, initialSensorPosition } from './sensors';
import { defaultBoom, analyzeBoom, clampMass } from './structure';
import { propellers } from './assembly';
import {
  baseCount,
  identity,
  removePiece,
  attach,
  label as pieceLabel,
  validateFrame,
  worldPoses,
} from './construction';

// All projects edit the same piece graph. Native drive/arm replacements are optional.
export function memberTools({
  design,
  catalog,
  treeVisible,
  selectAfterEdit,
  selectedPiece,
  gizmo,
  refresh,
  toast,
  ensureWork,
  pause,
  installFrame,
  fallback,
  placeNew = () => {},
  quad,
  offerLink,
  panel = 'part',
}) {
  const { library, openCatalog, myFasteners, showPart } = catalog;
  const dlg = $('catdlg');
  const history = [];
  let serial = 0;
  let lastMachining;
  function undoMachining() {
    if (!lastMachining || JSON.stringify(design) !== lastMachining.after) {
      toast('此后装配已变化，请在零件加工中调整');
      return;
    }
    const { before, index } = lastMachining;
    lastMachining = undefined;
    installFrame(before);
    selectAfterEdit(index);
  }
  function stockFromPack(part) {
    const index = platePack.parts.indexOf(part);
    openMachining(quad ? Math.min(2, index) : 2, true, index < 2 ? undefined : index - 2, undefined, index);
  }
  function openMachining(index = 0, library = true, material, selected, template) {
    pause();
    if (!quad && index < 2) index = 2;
    const tube =
      selected?.kind === 'tube'
        ? selected
        : (design.items.find(t => quad && t.slot === quad.slot()) ?? design.items.find(t => t.kind === 'tube'));
    const board = selected?.kind === 'plate' ? selected : undefined;
    const children = tube ? design.items.filter(t => t.parent === tube.id) : [];
    const follow = [
      '固定 A 端',
      tube?.slot === undefined ? '' : '联动 M' + (tube.slot + 1),
      ...children.map(pieceLabel),
    ]
      .filter(Boolean)
      .join('、');
    const poses = design.poses;
    editStock($('machining'), {
      index,
      library,
      material,
      independent: !quad,
      linked: quad ? (design.plates?.linked ?? true) : false,
      misaligned:
        poses[18].position.slice(0, 2).some((x, i) => x !== poses[19].position[i]) ||
        poses[18].rotation.some((x, i) => x !== poses[19].rotation[i]),
      jobs: [
        design.plates?.upper,
        design.plates?.lower,
        board?.plate ?? (!quad && template < 2 ? templates().parts[template] : undefined),
        tube && tubeJob(tube.spec, tube.machining),
      ],
      tubeName: tube && pieceLabel(tube),
      plateName: board && pieceLabel(board),
      follow,
      commit(edits, linked, current) {
        const targets = [undefined, undefined, board?.id, tube?.id];
        const next = applyJobs(
          design,
          edits.map(e => ({ ...e, target: targets[e.index] })),
          linked,
          serial,
        );
        const before = structuredClone(design),
          index = gizmo.index;

        if (!quad)
          for (const part of next.frame.items) {
            if (!before.items.some(previous => previous.id === part.id)) placeNew(part);
          }
        installFrame(next.frame);
        serial = next.serial;
        lastMachining = { before, index, after: JSON.stringify(design) };
        selectAfterEdit(next.indices.get(current) ?? next.indices.values().next().value);
        toast('加工已应用 · 孔槽按实际形状计入净质量');
      },
    });
  }
  function machiningButton(index, selected) {
    const button = btn(panel, 'layers', '材料规格与零件加工', () =>
      openMachining(index, false, undefined, selected),
    );
    button.className = 'edit-piece machine';
    button.id = 'editMachining';
    if (lastMachining && lastMachining.after === JSON.stringify(design)) {
      const undo = btn(panel, 'reset', '撤销本次加工', undoMachining);
      undo.className = 'edit-piece';
      undo.id = 'undoMachining';
    }
  }
  function addPart(action, id, partId) {
    ensureWork();
    const source = selectedPiece();
    if (action === 'edit-fastener' && source?.kind === 'fastener') {
      customizeFastener(source.params, source);
      return;
    }
    if (action === 'undo') {
      const last = history.pop();
      if (!last) return;
      const present = new Map(design.items.map(t => [t.id, t]));
      const ids = new Set(last.items.map(t => t.id));
      const merged = [
        ...last.items.map(t => {
          const now = present.get(t.id);
          if (!now) return t;
          if (
            t.parent &&
            (last.cleared || last.removed === t.parent) &&
            JSON.stringify(now) === last.detached.get(t.id)
          )
            return t;
          return now;
        }),
        ...design.items.filter(t => !ids.has(t.id)),
      ];
      try {
        validateFrame({ ...design, items: merged });
      } catch (e) {
        history.push(last);
        toast(e.message);
        return;
      }
      design.items = merged;
      selectAfterEdit(last.index);
      return;
    }
    const saved = { items: JSON.parse(JSON.stringify(design.items)), index: gizmo.index };
    serial = Math.max(serial, ...design.items.map(p => p.id));
    if (action === 'clear' || (action === 'delete' && source)) {
      if (action === 'clear') {
        const world = worldPoses(design);
        design.items = design.items.filter(t => t.kind !== 'tube' && t.kind !== 'clamp');
        for (const t of design.items)
          if (t.parent && !design.items.some(x => x.id === t.parent)) {
            delete t.parent;
            delete t.pivot;
            Object.assign(t, world.get(t.id));
          }
        saved.detached = new Map(design.items.map(t => [t.id, JSON.stringify(t)]));
        saved.cleared = true;
      } else {
        saved.removed = source.id;
        removePiece(design, source);
        saved.detached = new Map(design.items.map(t => [t.id, JSON.stringify(t)]));
      }
      history.push(saved);
      if (history.length > 16) history.shift();
      selectAfterEdit(design.items.length ? Math.min(gizmo.index, baseCount + design.items.length - 1) : fallback);
      return;
    }
    const next = ++serial;
    let item;
    if (action === 'copy' && source) {
      item = JSON.parse(JSON.stringify(source));
      delete item.slot;
      item.position[0] += item.kind === 'sensor' ? (item.params.width_mm ?? item.params.diameter_mm) + 8 : 35;
    } else if (action === 'catalog') {
      const n = design.items.filter(t => t.kind === 'catalog').length;
      item = { ...identity(), ...id, position: [125 + (n % 6) * 30, Math.floor(n / 6) * 30, 65] };
    } else if (action === 'fastener') {
      const n = design.items.filter(t => t.kind === 'fastener').length;
      item = {
        kind: 'fastener',
        ...identity(),
        params: fastenerSpec(id),
        partId,
        position: [120 + (n % 8) * 25, 50 + Math.floor(n / 8) * 25, 70],
      };
    } else if (sensorDef(action)) {
      item = {
        ...identity(),
        ...makeSensor(action),
        position: initialSensorPosition(action, design.items.filter(t => t.device === action).length),
      };
    } else if (action === 'clamp') {
      item = { kind: 'clamp', ...identity(), position: [140, 0, -100], material: id ?? 'CLAMP-AL', diameter: 16 };
    } else {
      item = {
        kind: 'tube',
        ...identity(),
        position: [165, 0, -100],
        spec: { ...defaultBoom(), tube: id ?? 'CFRP-UD', length: 240, diameter: 16 },
      };
    }
    item.id = next;
    if (action !== 'copy') placeNew(item);
    design.items.push(item);
    try {
      if (action === 'clamp' && source?.kind === 'tube') attach(design, item, source, 0);
      validateFrame(design);
    } catch (e) {
      design.items.pop();
      toast(e.message);
      return;
    }
    selectAfterEdit(baseCount + design.items.length - 1);
    if (!gizmo.active) gizmo.toggle(true);
  }
  function mountCatalog(part, grams) {
    const ref = {
      pack: catalog.packOf(part).id,
      part: part.id,
      version: part.version,
      category: catalogCategory(part),
      vendor: part.vendor,
      model: part.model,
    };
    addPart('catalog', { kind: 'catalog', ref, grams });
  }
  // Static installation never changes actuator channels.
  // Do not replace a working drive with an unrelated motor or an unmeasured prop.
  function installOptions(part, pack, pairs) {
    const box = document.createElement('div');
    box.className = 'catalog-install';
    $('info').firstElementChild.after(box);
    if (pairs.length) {
      const drive = document.createElement('div');
      drive.className = 'catalog-install';
      box.before(drive);
      quad.drive(drive, part, pairs);
    }
    const mesh = productModelAvailable(part);
    const builtin = quad && pack === rotorPack && (part.id === 'HB-45' || part.id === 'TAA10K6SP25E5');
    const wire = part.kind === 'wire' && part.parameters.wire_mass_g_m > 0;
    const missing = !wire && !(part.mass_g > 0);
    box.innerHTML =
      (builtin ? '<button class="outline" id="locateInstalled">查看已装部件</button>' : '') +
      '<label for="catalogMass">' +
      (wire ? '线长 (m)' : '单件质量 (g)') +
      '</label>' +
      '<input type="number" id="catalogMass" required min="0" step="any" placeholder="请填写">' +
      '<button class="primary" id="installMass">' +
      (mesh ? '添加到当前工程' : '作为附加质量安装') +
      '</button><small id="massHelp"></small>';
    if (builtin)
      $('locateInstalled').onclick = () => {
        dlg.close();
        quad.locate(part);
      };
    const amount = $('catalogMass');
    amount.value = wire ? '1' : missing ? '' : String(part.mass_g);
    const mass = () => amount.valueAsNumber * (wire ? part.parameters.wire_mass_g_m : 1);
    amount.oninput = () => {
      const valid = mass() > 0 && mass() <= 1e6;
      $('installMass').disabled = !valid;
      $('massHelp').textContent =
        (valid ? '新增 ' + +mass().toFixed(4) + ' g。' : '请填写有效的' + (wire ? '长度。' : '质量。')) +
        (builtin ? '该型号已安装，再次添加将增加总重。' : '') +
        (mesh
          ? '按参考外形固定安装，计入质量，不启用驱动或控制。'
          : '附加质量跟随安装位置，不替换原部件或启用设备功能。');
    };
    amount.oninput();
    $('installMass').onclick = () => {
      dlg.close();
      mountCatalog(part, mass());
    };
  }

  function drivePairs(x) {
    return quad && rotorPack.parts.includes(x)
      ? propellers.flatMap(({ bench }, i) => (bench.motor === x.id || bench.prop === x.id ? [i] : []))
      : [];
  }
  function estimate(x) {
    const selected = selectedPiece();
    const target = selected?.spec ?? quad?.boom() ?? defaultBoom();
    const label = selected ? pieceLabel(selected) : quad ? 'M' + (quad.slot() + 1) : '默认圆管';
    const grams =
      x.kind === 'tube'
        ? analyzeBoom({ ...target, tube: x.id }, !!selected).tubeG
        : clampMass(target.diameter, x.id);
    return ['按 ' + label + ' 尺寸估重', grams.toFixed(2) + ' g / 件'];
  }
  function showPartActions(x, p, special, fastener) {
    const selected = selectedPiece();
    const target = selected?.spec ?? quad?.boom() ?? defaultBoom();
    const label = selected ? pieceLabel(selected) : quad ? 'M' + (quad.slot() + 1) : '默认圆管';

    if (fastener) {
      const actions = document.createElement('div');
      actions.className = 'fastener-catalog-actions';
      actions.id = 'fastener-actions';
      $('info').firstElementChild.after(actions);
      btn(actions.id, 'plus', '添加到装配', () => {
        dlg.close();
        addPart('fastener', x.parameters, x.id);
      }).className = 'primary';
      btn(actions.id, '', '自定义创建', () => customizeFastener(x.parameters)).className = 'outline';
      if (p === myFasteners.pack) {
        const remove = btn(actions.id, '', '删除规格', () => {
          if (!remove.dataset.armed) {
            remove.dataset.armed = '1';
            remove.textContent = '确认删除本机规格？';
            setTimeout(() => {
              delete remove.dataset.armed;
              remove.textContent = '删除规格';
            }, 3500);
            return;
          }
          try {
            myFasteners.remove(x);
            library.reindex();
            openCatalog(catalogCategory(x));
            $('cmsg').textContent = '已删除本机规格，已装配的零件保持不变。';
          } catch (e) {
            $('cmsg').textContent = e.message;
          }
        });
        remove.id = 'fastener-delete';
      }
    }
    if (p === platePack)
      btn('info', 'layers', '选择板材规格与加工', () => {
        dlg.close();
        stockFromPack(x);
      }).className = 'primary bigbtn';
    if (p === sensorPack)
      btn('info', 'cube', '＋ 添加' + x.category, () => {
        dlg.close();
        addPart(x.kind);
      }).className = 'primary bigbtn';
    if (p === structurePack) {
      const tube = x.kind === 'tube';
      btn('info', 'cube', tube ? '＋ 添加独立圆管' : '＋ 添加管夹', () => {
        dlg.close();
        addPart(tube ? 'tube' : 'clamp', x.id);
      }).className = 'primary bigbtn';
      if (tube)
        btn('info', 'layers', '选规格并加工新圆管', () => {
          dlg.close();
          openMachining(4, true, x.id === 'CFRP-UD' ? 2 : 3);
        }).className = 'outline bigbtn';
      if (selected && selected.kind === (tube ? 'tube' : 'clamp')) {
        btn('info', 'layers', '替换' + label + '材料', () => {
          if (tube) {
            if (selected.machining && selected.spec.tube !== x.id) delete selected.machining.rho;
            selected.spec.tube = x.id;
          } else selected.material = x.id;
          dlg.close();
          refresh();
        }).className = 'outline bigbtn';
      } else if (!selected && quad) {
        quad.changeMaterial(target, x, label, tube);
      }
    }
    if (x.kind === 'link') offerLink?.(x);
    if (!special) installOptions(x, p, drivePairs(x));
  }
  function customizeFastener(initial, instance) {
    const fromCatalog = dlg.open;
    editFastener(initial, {
      instance,
      cancel() {
        if (fromCatalog) showPart(catalog.selected());
      },
      commit(params, apply, close) {
        if (instance && apply) {
          instance.params = params;
          delete instance.partId;
          close();
          refresh();
          return;
        }
        const part = myFasteners.save(params);
        close();
        library.reindex();
        if (fromCatalog && !apply) {
          openCatalog(catalogCategory(part), part);
          $('cmsg').textContent = '已保存到本机的“我的规格”。';
        } else {
          if (fromCatalog) dlg.close();
          if (apply) {
            library.visit(part);
            addPart('fastener', params, part.id);
          } else {
            if (!treeVisible()) library.reveal(part);
            toast('已保存到模型库 · 我的规格');
          }
        }
      },
    });
  }

  const actions = {
    showPart: showPartActions,
    support(x, special) {
      if (offerLink && x.kind === 'link') return '按上臂接口匹配';
      return special
        ? '装配模板'
        : drivePairs(x).length
          ? '动力模型 · 五档静推'
          : productModelAvailable(x)
            ? '可固定安装三维模型'
            : '可作为附加质量安装';
    },

    estimate,
    select: quad?.select,
    stock: kind => openMachining(kind === 'plate' ? 0 : 4),
    newFastener(kind, selected) {
      const id = kind === 'bolt' ? 'ISO4017-M6x20' : 'ISO4762-M3x10';
      const sample = selected && isFastenerPart(selected) ? selected : fastenerPack.parts.find(x => x.id === id);
      customizeFastener(sample.parameters);
    },
    quickAdd(part) {
      if (isFastenerPart(part)) return () => addPart('fastener', part.parameters, part.id);
      if (platePack.parts.includes(part)) return () => stockFromPack(part);
      if (sensorPack.parts.includes(part)) return () => addPart(part.kind);
      if (structurePack.parts.includes(part))
        return () => addPart(part.kind === 'tube' ? 'tube' : 'clamp', part.id);
      if (part.mass_g > 0 && part.mass_g <= 1e6 && productModelAvailable(part))
        return () => mountCatalog(part, part.mass_g);
    },
  };

  function buttons(container = 'tools') {
    btn(
      container,
      'layers',
      '管板加工',
      () => {
        const piece = selectedPiece();
        if (piece?.kind === 'tube' || piece?.kind === 'plate')
          openMachining(piece.kind === 'tube' ? 3 : 2, true, undefined, piece);
        else openMachining(gizmo.index === 18 ? 1 : 0);
      },
      false,
      '板材与圆管规格库、外形雕刻、孔槽与截切',
    ).id = 'openMachining';
    btn(container, 'cube', '＋ 圆管', () => addPart('tube'), false, '新增独立圆管').id = 'addTube';
    btn(container, 'layers', '＋ 管夹', () => addPart('clamp'), false, '添加管夹到当前圆管或机身').id = 'addClamp';
    if (history.length) btn(container, 'reset', '撤销移除', () => addPart('undo')).id = 'recoverPiece';
  }
  function clearButton(container = 'lib') {
    if (design.items.some(p => ['tube', 'clamp'].includes(p.kind))) {
      const clear = btn(container, 'layers', '清空管件', () => {
        if (clear.dataset.armed) {
          addPart('clear');
          return;
        }
        clear.dataset.armed = '1';
        clear.textContent = '确认清空圆管与管夹？';
        setTimeout(() => {
          delete clear.dataset.armed;
          clear.textContent = '清空管件';
        }, 3500);
      });
      clear.id = 'clearMembers';
    }
  }
  function reset() {
    history.length = 0;
    lastMachining = undefined;
    serial = Math.max(0, ...design.items.map(p => p.id));
  }
  return { actions, reset, addPart, buttons, clearButton, machiningButton };
}
