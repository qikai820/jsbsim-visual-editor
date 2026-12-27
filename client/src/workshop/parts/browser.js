import { $, I, btn, html, spec, escHTML, thumbs } from '../ui';
import { sensorPack, sensorFields } from '../sensors';
import { fastenerMass, isFastenerPart } from '../fasteners';
import { userFasteners } from './fastenerEditor';
import platePack from './plates.parts.json';
import { createPartsLibrary } from './library';
import structurePack from './structure.parts.json';
import { builtins, indexPack, projectOf } from './modelLibrary';
import {
  catalogCategory,
  catalogKeywords,
  catalogPageSize,
  fillOptions,
  filterByDiameter,
  catalogParameterRows,
  catalogSummary,
  normalizePartQuery,
  parameterLabels,
  propulsionUses,
} from './catalog';
import { productPhoto, mountPhoto, loadLocalPhotos, saveLocalPhoto } from './productPhotos';
import { displayProductModel, productModelAvailable } from './productPreview';
import samplePack from './example.parts.json';
import schema from './parts.schema.json';

// One catalog for the lifetime of the workshop. Only the active project can
// supply installation actions, so inspecting a part never changes projects.
export function createCatalog(active, openProject) {
  const myFasteners = userFasteners();
  const packs = [...builtins, myFasteners.pack],
    dlg = $('catdlg'),
    libBtn = $('openCat');
  let chosen = packs[0].parts.find(p => p.id === 'MN4014-330');
  const captions = {
    ...parameterLabels,
    project: '工程标识',
    english: '英文名称',
    ...Object.fromEntries(
      Object.entries(sensorFields).map(([key, [label, unit]]) => [key, label + ' (' + unit + ')']),
    ),
    mass_basis: '质量口径',
    dimensions_mm: '安装尺寸 (mm)',
    supply: '供电',
    spec: '规格',
    kv_rpm_V: '速度常数 (rpm/V)',
    shaft_mm: '轴径 (mm)',
    resistance_mohm: '内阻 (mΩ)',
    current_180s_A: '180 s 限流 (A)',
    length_mm: '长度 (mm)',
    outer_mm: '外径 (mm)',
    wall_mm: '壁厚 (mm)',
    density_kg_m3: '密度 (kg/m³)',
    bending_GPa: '弯曲模量 (GPa)',
    reference_MPa: '参考强度 (MPa)',
    reference_type: '强度依据',
    width_mm: '宽度 (mm)',
    bore: '管孔',
    bolt_mm: '螺栓孔径 (mm)',
    peak_Nm: '峰值转矩 (N·m)',
    rated_Nm: '额定转矩 (N·m)',
    ratio: '减速比',
    voltage_V: '电压 (V)',
    diameter_in: '直径 (in)',
    pitch_in: '螺距 (in)',
    capacity_mAh: '容量 (mAh)',
    reach_mm: '臂展 (mm)',
    dof: '自由度',
    payload_min_kg: '标称负载下限 (kg)',
  };
  const imgOf = x => (Object.hasOwn(thumbs, x.visual.template) ? thumbs[x.visual.template] : '');
  function picture(x) {
    const photo = productPhoto(x);
    if (photo) {
      const title = escHTML(photo.caption + ' · ' + photo.label);
      return (
        '<img class="part-photo" loading="lazy" alt="' + title + '" title="' + title + '" src="' + photo.url + '">'
      );
    }
    if (isFastenerPart(x) && thumbs[x.parameters.head])
      return '<img alt="" src="' + thumbs[x.parameters.head] + '">';
    if (productModelAvailable(x)) return I('cube');
    return imgOf(x) ? '<img src="' + imgOf(x) + '">' : I('cube');
  }
  function packOf(x) {
    return packs.find(p => p.parts.includes(x));
  }
  function refreshPhotoList() {
    library.refreshPhotos();
    if (!dlg.open) return;
    const y = $('items').scrollTop;
    list(false, catalogPage);
    $('items').scrollTop = y;
  }
  async function changePhoto(part, file) {
    try {
      await saveLocalPhoto(part, file);
      refreshPhotoList();
      $('cmsg').textContent = file ? '实拍仅保存在本机，不随部件包导出。' : '已移除本机实拍。';
    } catch (error) {
      $('cmsg').textContent = '无法更新图片 · ' + error.message;
    }
  }
  function showPart(x) {
    displayProductModel(null);
    const actions = active()?.catalog;
    chosen = x;
    let p = packOf(x),
      h = escHTML;
    let src = /^https:\/\/[^\s]+$/i.test(x.source)
      ? '<a target=_blank rel=noopener href="' + h(x.source) + '">查看资料 ↗</a>'
      : h(x.source);
    const paired = p.bench.filter(b => b.motor === x.id || b.prop === x.id);
    const fastener = isFastenerPart(x);
    const estimateRow = p === structurePack && actions?.estimate?.(x);
    const project = projectOf(x);
    const special = fastener || [sensorPack, platePack, structurePack].includes(p);
    const technical =
      '<div class=sub>技术参数</div>' +
      spec(
        catalogParameterRows(x).map(([key, value]) => {
          const label =
            fastener && key === 'head_size_mm'
              ? x.kind === 'bolt'
                ? '对边宽 (mm)'
                : '头径 (mm)'
              : fastener && key === 'diameter_mm'
                ? '公称直径 (mm)'
                : Object.hasOwn(captions, key)
                  ? captions[key]
                  : h(key);
          let text = value;
          if (key === 'tire_included' && typeof value === 'boolean') {
            text = value ? '含轮胎' : '电机模组，需另配轮胎';
          }
          return [label, h(text)];
        }),
      );
    const showModel = productModelAvailable(x);
    const photo = productPhoto(x);
    const media =
      photo || showModel
        ? '<div class="catalog-media">' +
          (photo
            ? '<button class="catalog-photo" type="button" title="点击查看大图">' +
              '<span>' +
              photo.caption +
              ' · 点击放大</span><img src="' +
              photo.url +
              '" alt="' +
              h(photo.label) +
              '"></button>'
            : '') +
          (showModel ? '<div id="product-preview" class="product-preview"></div>' : '') +
          '</div>' +
          (photo
            ? '<div class="photo-credit"><span>' +
              (photo.match === 'reference'
                ? '未收录本型号图，同类参考 · '
                : photo.match === 'series'
                  ? '系列共用 · '
                  : '') +
              h(photo.label) +
              '</span>' +
              (photo.source
                ? '<a target="_blank" rel="noopener" href="' + h(photo.source) + '">图片来源 ↗</a>'
                : '') +
              '</div>'
            : '')
        : '';
    html(
      'info',
      '<div class=row>' +
        (photo || showModel ? '' : picture(x)) +
        '<div><h2>' +
        h(x.model) +
        '</h2><p>' +
        h(x.vendor) +
        ' · ' +
        h(catalogCategory(x)) +
        '</p></div><span class=grow></span>' +
        '<div class="photo-actions">' +
        (media ? src : '') +
        '<button id="set-photo" class="flat blue" title="仅保存到本机">' +
        (photo?.match === 'local' ? '更换实拍' : '添加实拍') +
        '</button>' +
        (photo?.match === 'local' ? '<button id="unset-photo" class="flat blue">恢复默认</button>' : '') +
        '<input hidden id="local-photo" type="file" accept="image/jpeg,image/png,image/webp"></div></div>' +
        media +
        (media ? technical : '') +
        (project ? '<div class=sub>工程信息</div>' : '<div class=sub>部件定义</div>') +
        spec([
          [project ? '模型 ID' : '部件 ID', h(x.id)],
          ['分类', h(catalogCategory(x))],
          ['版本', x.version],
          [
            project ? '类型' : estimateRow ? estimateRow[0] : '质量',
            project
              ? '装配工程'
              : estimateRow
                ? estimateRow[1]
                : x.mass_g !== null
                  ? x.mass_g + ' g'
                  : p === platePack
                    ? '按加工后净体积估算'
                    : x.kind === 'wire' && x.parameters.wire_mass_g_m != null
                      ? '按长度计'
                      : '资料未收录',
          ],
          ['当前工程', project ? '打开工程' : actions?.support(x, special) || '查看规格 · 在装配树中操作组件'],
          ['规格来源', src],
        ]) +
        (media ? '' : technical) +
        (x.ports.length
          ? '<div class=sub>连接接口</div>' + spec(x.ports.map(i => [h(i.id) + ' · ' + h(i.kind), h(i.standard)]))
          : '') +
        (paired.length
          ? '<div class=sub>台架数据</div>' +
            spec(
              paired.map(b => [
                h(b.id),
                h(x.kind === 'motor' ? b.prop : b.motor) + ' · ' + b.voltage_V + ' V · ' + b.samples.length + ' 点',
              ]),
            )
          : '') +
        '<p>' +
        h(x.note) +
        '</p>',
    );
    if (project) {
      const open = btn('info', 'cube', '打开工程', () => {
        library.visit(x);
        dlg.close();
        openProject(project);
      });
      open.className = 'primary bigbtn';
      open.dataset.project = project;
      $('info').firstElementChild.after(open);
    } else actions?.showPart(x, p, special, fastener);
    const picker = $('local-photo');
    $('set-photo').onclick = () => picker.click();
    picker.onchange = () => {
      if (picker.files[0]) changePhoto(x, picker.files[0]);
      picker.value = '';
    };
    if ($('unset-photo')) $('unset-photo').onclick = () => changePhoto(x, null);
    if (photo) mountPhoto($('info').querySelector('.catalog-photo'), photo);
    if (showModel) displayProductModel(x, $('product-preview'));
    $('info').scrollTop = 0;
  }
  let catalogPage = 0;
  function list(reset = false, requestedPage = 0, initialCategory = '', focusPart, initialPack = '') {
    if (reset) {
      for (const id of ['category', 'vendor', 'propulsion-use']) $(id).value = '';
      fillOptions(
        'packname',
        '所有部件包',
        packs.filter(p => p.parts.length).map(p => p.id),
      );
      $('packname').value = initialPack;
      $('cquery').value = '';
    }
    const packFilter = packs.find(pack => pack.id === $('packname').value);
    const packed = packFilter ? packFilter.parts : packs.flatMap(pack => pack.parts);
    fillOptions('category', '全部分类', [...new Set(packed.map(catalogCategory))]);
    if (initialCategory) $('category').value = initialCategory;
    const category = $('category').value;
    const categorized = packed.filter(x => !category || catalogCategory(x) === category);
    let matchingUse;
    if (category === '螺钉' || category === '螺栓') {
      matchingUse = filterByDiameter('propulsion-use', categorized);
    } else {
      const uses =
        category === '无刷动力电机' || category === '螺旋桨'
          ? [...new Set(categorized.flatMap(propulsionUses))]
          : [];
      fillOptions('propulsion-use', '全部机型', uses);
      $('propulsion-use').setAttribute('aria-label', '适用机型');
      $('propulsion-use').hidden = uses.length === 0;
      const use = $('propulsion-use').value;
      matchingUse = use ? categorized.filter(part => propulsionUses(part).includes(use)) : categorized;
    }
    fillOptions(
      'vendor',
      '全部厂家',
      [...new Set(matchingUse.map(x => x.vendor))].sort((a, b) => a.localeCompare(b, 'zh-CN')),
    );
    const terms = normalizePartQuery($('cquery').value).split(/\s+/).filter(Boolean);
    const vendor = $('vendor').value;
    const matches = matchingUse.filter(x => {
      if (vendor && x.vendor !== vendor) return false;
      const words = catalogKeywords(x);
      return terms.every(term => words.includes(term));
    });
    const pages = Math.max(1, Math.ceil(matches.length / catalogPageSize));
    if (focusPart && matches.includes(focusPart)) {
      chosen = focusPart;
      requestedPage = Math.floor(matches.indexOf(focusPart) / catalogPageSize);
    }
    catalogPage = Math.min(pages - 1, Math.max(0, requestedPage));
    const start = catalogPage * catalogPageSize;
    const shown = matches.slice(start, start + catalogPageSize);
    const projects = matches.filter(projectOf);
    const parts = matches.filter(p => !projectOf(p));
    $('count').textContent = [
      ...(projects.length ? [projects.length + ' 个工程'] : []),
      ...(parts.length || !projects.length ? [catalogSummary(parts)] : []),
    ].join(' · ');
    $('catalog-pages').hidden = pages === 1;
    $('catalog-page').textContent = catalogPage + 1 + ' / ' + pages;
    $('catalog-prev').disabled = catalogPage === 0;
    $('catalog-next').disabled = catalogPage >= pages - 1;
    if (!shown.includes(chosen)) chosen = shown[0];
    html('items', '');
    $('items').scrollTop = 0;
    html('info', '');
    $('exportPack').disabled = !chosen;
    if (!chosen) {
      displayProductModel(null);
      html('items', '<p>未找到部件</p>');
      return;
    }
    for (let x of shown) {
      let el = btn(
        'items',
        '',
        picture(x) +
          '<b>' +
          escHTML(x.model) +
          '<small>' +
          escHTML(x.vendor) +
          ' · ' +
          escHTML(catalogCategory(x)) +
          '</small></b><span class=grow></span><span class=muted>' +
          (productPhoto(x)?.caption ?? escHTML(x.version)) +
          '</span>',
        () => {
          library.visit(x);
          showPart(x);
          $('items')
            .querySelectorAll('button')
            .forEach(b => b.classList.toggle('active', el === b));
        },
        chosen === x,
      );
    }
    showPart(chosen);
    if (focusPart) $('items').querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  }
  function valid(o, r, path) {
    let fail = () => {
      throw Error(path + ' 不符合部件格式');
    };
    if ('const' in r && r.const !== o) fail();
    let ty = o === null ? 'null' : Array.isArray(o) ? 'array' : typeof o;
    if (r.type && ![r.type].flat().includes(ty)) fail();
    if (ty === 'array') {
      if (o.length > r.maxItems || o.length < r.minItems) fail();
      o.forEach((x, i) => valid(x, r.items, path + '[' + i + ']'));
    }
    if (ty === 'object') {
      for (let k of r.required || []) if (!Object.hasOwn(o, k)) throw Error(path + ' 缺少 ' + k);
      for (let [k, x] of Object.entries(o)) {
        if (r.propertyNames) valid(k, r.propertyNames, path);
        let sub = Object.hasOwn(r.properties || {}, k) ? r.properties[k] : r.additionalProperties;
        if (!sub) fail();
        valid(x, sub, path + '.' + k);
      }
    }
    if (
      ty === 'string' &&
      (o.length > r.maxLength || o.length < r.minLength || (r.pattern && !new RegExp(r.pattern).test(o)))
    )
      fail();
    if (ty === 'number' && (!Number.isFinite(o) || o < r.minimum || o > r.maximum || o <= r.exclusiveMinimum))
      fail();
  }
  function addPack(pack) {
    valid(pack, schema, '部件包');
    // Imported copies are session-only. Keep them separate from editable local templates.
    if (pack.id === myFasteners.pack.id) pack.id += '.import';
    if (packs.some(p => p.id === pack.id)) throw Error('部件包 ID 重复 ' + pack.id);
    let ids = new Set(packs.flatMap(p => p.parts.map(o => o.id)));
    for (let x of pack.parts) {
      if (x.visual.template === 'fastener') {
        if (!isFastenerPart(x)) throw Error('紧固件参数无效 ' + x.id);
        x.mass_g = +fastenerMass(x.parameters).grams.toPrecision(4);
      }
      if (ids.has(x.id)) throw Error('部件 ID 重复 ' + x.id);
      ids.add(x.id);
      if (new Set(x.ports.map(y => y.id)).size !== x.ports.length) throw Error('端口 ID 重复');
    }
    let benchIds = new Set();
    for (let b of pack.bench) {
      if (
        benchIds.has(b.id) ||
        !pack.parts.some(x => x.id === b.motor && x.kind === 'motor') ||
        !pack.parts.some(x => x.id === b.prop && x.kind === 'prop')
      )
        throw Error('测试编号或电机桨叶引用无效');
      benchIds.add(b.id);
      if (b.samples.some((s, i) => s.throttle_pct > 100 || (i && s.throttle_pct <= b.samples[i - 1].throttle_pct)))
        throw Error('测试油门需递增且不超过 100%');
    }
    packs.push(pack);
    indexPack(pack);
    library.reindex();
    list(true, 0, '', pack.parts[0], pack.id);
    $('cmsg').textContent = '导入成功 · ' + pack.parts.length + ' 个部件，本次会话有效';
  }
  function download(pack) {
    let a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(pack, null, 2)], { type: 'application/json' }));
    a.download = pack.id + '.parts.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  function openCatalog(category = '', focusPart) {
    active()?.stop?.();
    $('cmsg').textContent = '装配支持见详情。部件包导入在本次页面有效。';
    if (!dlg.open) dlg.showModal();
    list(true, 0, category, focusPart);
  }

  const library = createPartsLibrary({
    packs,
    picture,
    icon: I,
    initial: chosen,
    openProject,
    inspect: part => openCatalog(catalogCategory(part), part),
    actions: () => active()?.catalog,
  });
  loadLocalPhotos()
    .then(count => {
      if (count) refreshPhotoList();
    })
    .catch(() => {
      // Storage can be disabled. The built-in catalog stays available offline.
    });
  libBtn.onclick = () => openCatalog();
  dlg.addEventListener('close', () => displayProductModel(null));
  $('closeCat').onclick = () => dlg.close();
  $('upload').onclick = () => $('pickfile').click();
  $('exportPack').onclick = () => download(packOf(chosen));
  $('sample').onclick = () => download(samplePack);
  for (const id of ['cquery', 'packname', 'category', 'vendor', 'propulsion-use']) $(id).oninput = () => list();
  $('catalog-prev').onclick = () => list(false, catalogPage - 1);
  $('catalog-next').onclick = () => list(false, catalogPage + 1);
  $('pickfile').onchange = async ev => {
    let f = ev.target.files[0];
    if (!f) return;
    ev.target.value = '';
    try {
      if (f.size > 4 * 1024 * 1024) throw Error('预览包最大 4 MiB');
      addPack(JSON.parse(await f.text()));
    } catch (e) {
      $('cmsg').textContent = '未导入 · ' + e.message.slice(0, 72);
    }
  };

  return { library, openCatalog, packOf, myFasteners, showPart, selected: () => chosen };
}
