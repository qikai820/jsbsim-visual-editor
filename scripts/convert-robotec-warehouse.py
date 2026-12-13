"""Convert the static geometry of RobotecAI ROSCon2023Demo DemoLevel2.

blender -b --python scripts/convert-robotec-warehouse.py -- /path/to/ROSCon2023Demo /path/to/output \
    --warehouse-assets /path/to/robotec-warehouse-assets
"""

import argparse
import base64
from collections import Counter
from copy import deepcopy
from functools import lru_cache
import json
from math import radians
from pathlib import Path, PurePosixPath
import sys

import bpy
from mathutils import Euler, Matrix, Vector


RACK_PREFAB = 'WarehouseRack_x3.prefab'
RACK_HINT = 'models/warehouserack_x3.fbx.azmodel'
RACK_MODEL = 'WarehouseRack_x3.fbx'


@lru_cache(maxsize=None)
def expand(project, rack_assets, relative):
    path = (rack_assets if relative == RACK_PREFAB else project) / relative
    if not path.is_file():
        # Physics, lighting, ROS entities and optional external gems are not
        # imported into the static JSBSim scene.
        return None
    data = json.loads(path.read_text())
    for name, link in tuple(data.get('Instances', {}).items()):
        child = deepcopy(expand(project, rack_assets, link['Source']))
        if child is None:
            del data['Instances'][name]
            continue
        for patch in link.get('Patches', []):
            parts = patch['path'].split('/')[1:]
            parent = child
            try:
                # The editor omits identity transform fields in the prefab,
                # while instance patches may address one component of them.
                if 'Transform Data' in parts:
                    index = parts.index('Transform Data')
                    component = child
                    for part in parts[:index]:
                        component = component[part]
                    transform_data = component.setdefault('Transform Data', {})
                    for field in ('Translate', 'Rotate'):
                        transform_data.setdefault(field, [0.0, 0.0, 0.0])
                for part in parts[:-1]:
                    parent = parent[int(part) if isinstance(parent, list) else part]
                part = parts[-1]
                operation = patch['op']
                if isinstance(parent, list):
                    index = len(parent) if part == '-' else int(part)
                    if operation == 'add':
                        parent.insert(index, deepcopy(patch['value']))
                    elif operation == 'replace':
                        parent[index] = deepcopy(patch['value'])
                    elif operation == 'remove':
                        del parent[index]
                elif operation in ('add', 'replace'):
                    parent[part] = deepcopy(patch['value'])
                elif operation == 'remove':
                    parent.pop(part, None)
            except (KeyError, IndexError, TypeError, ValueError):
                # An override can refer to an unimported external prefab.
                pass
        data['Instances'][name] = child
    return data


def entities(prefab, scope=()):
    yield scope + ('ContainerEntity',), prefab['ContainerEntity']
    for name, entity in prefab.get('Entities', {}).items():
        yield scope + (name,), entity
    for name, child in prefab.get('Instances', {}).items():
        yield from entities(child, scope + (name,))


def absolute_entity(scope, link):
    path = list(scope)
    for part in PurePosixPath(link).parts:
        if part == '..':
            path.pop()
        else:
            path.append(part)
    return tuple(path)


def placements(project, rack_assets):
    prefab = expand(project, rack_assets, 'Levels/DemoLevel2/DemoLevel2.prefab')
    if prefab is None:
        raise ValueError('DemoLevel2.prefab is missing')
    all_entities = dict(entities(prefab))

    @lru_cache(maxsize=None)
    def transform(key):
        entity = all_entities[key]
        components = entity.get('Components', {}).values()
        component = next((c for c in components if c.get('$type', '').endswith('TransformComponent')), {})
        parent = absolute_entity(key[:-1], component.get('Parent Entity', ''))
        parent_matrix = transform(parent) if parent in all_entities and parent != key else Matrix.Identity(4)
        data = component.get('Transform Data', {})
        translation = Vector(data.get('Translate', (0, 0, 0)))
        rotation = Euler(tuple(map(radians, data.get('Rotate', (0, 0, 0)))), 'XYZ')
        scale = data.get('UniformScale', 1.0)
        local_matrix = Matrix.LocRotScale(translation, rotation, Vector((scale, scale, scale)))
        return parent_matrix @ local_matrix

    for key, entity in all_entities.items():
        for component in entity.get('Components', {}).values():
            if component.get('$type') != 'AZ::Render::EditorMeshComponent':
                continue
            config = component.get('Controller', {}).get('Configuration', {})
            hint = config.get('ModelAsset', {}).get('assetHint', '').lower()
            if hint.endswith('.fbx.azmodel') and config.get('Visible', True):
                yield entity['Name'], hint, transform(key)


def warehouse_assets(project, rack_assets, models):
    factory = project / 'Assets/Factory'
    building = factory / 'Warehouse_300m2/Models/Warehouse_300m2.fbx'
    groups = json.loads(Path(str(building) + '.assetinfo').read_text())['values']
    shell_parts = {group['name'].lower(): group['nodeSelectionList']['selectedNodes'][0].split('.')[-1]
                   for group in groups if group['name'].startswith('default_')}
    fbx = {str(path.relative_to(project)).lower(): path for path in factory.rglob('*.fbx')}
    correction = Matrix.Rotation(radians(-90), 4, 'X') @ Matrix.Scale(.01, 4)
    bay_axis = Matrix.Rotation(radians(180), 4, 'Z')
    # Blender imports the rack FBX length along X. The native prefab's shelf
    # colliders and the matching cargo layouts run along local Y.
    rack_axis = Matrix.Rotation(radians(90), 4, 'Z')
    for name, hint, transform in models:
        source = hint.removesuffix('.azmodel')
        stem = PurePosixPath(source).stem
        position = transform.to_translation()
        if stem in shell_parts:
            part = shell_parts[stem]
            if part == 'Floor' and transform.to_scale().x > 110:
                continue  # Exterior floor used by the O3DE demo.
            section = 'roof' if part == 'Ceiling' else 'shell'
            yield section, building, part, transform @ correction @ bay_axis
        elif hint == RACK_HINT and -101 < position.x < 2 and -30 < position.y < 62:
            yield 'equipment', rack_assets / 'Models' / RACK_MODEL, None, transform @ rack_axis
        elif source in fbx and (stem.startswith('racks_2x3_payload') or stem in {
            'conveyorbelt_roscondemo', 'palletstack2', 'palletstack3', 'mezzanine1', 'mezzanine2',
        }):
            if not (-101 < position.x < 2 and -30 < position.y < 62):
                continue
            yield 'equipment', fbx[source], None, transform
    # The native level uses separate end panels shared by the three open bays.
    # Reuse the matching FBX panels at the two perimeter walls of the shell.
    yield 'shell', building, 'SideWallLeft', Matrix.Identity(4)
    yield 'shell', building, 'SideWallRight', Matrix.Translation((0, 60, 0))


def load_meshes(source):
    bpy.ops.import_scene.fbx(filepath=str(source), use_anim=False)
    imported = list(bpy.context.selected_objects)
    meshes = []
    for obj in imported:
        if obj.type != 'MESH':
            continue
        name = obj.name.lower()
        # Keep the native rack LOD1 for its full frame and shelf outlines.
        if source.name == RACK_MODEL and 'lod1' not in name:
            continue
        if source.name != RACK_MODEL and any(tag in name for tag in ('lod1', 'lod2', 'lod3', 'collider')):
            continue
        meshes.append((obj.name, obj.data, obj.matrix_world.copy()))
    for obj in imported:
        bpy.data.objects.remove(obj, do_unlink=True)
    return meshes


def set_materials(project, rack_assets):
    textures = {path.name: path for path in (project / 'Assets/Factory').rglob('*') if path.is_file()}
    textures.update({path.name: path for path in (rack_assets / 'Models/Materials/Textures').glob('*.png')})
    palette = {
        'MWarehouseFloor': ((.42, .43, .46), 'WarehouseFloorBaseMap.jpg'),
        'MWarehouseStorage': ((.44, .46, .48), 'WarehouseRack_Storage_BaseColor.png'),
        'MWarehouseProps': ((.48, .44, .3), 'WarehouseRack_Props_BaseColor.png'),
        'WarehouseModules': ((.36, .4, .49), 'WarehouseModulesBaseMap.jpg'),
        'WarehouseGate': ((.39, .43, .48), 'WarehouseGateBaseMap.png'),
        'WarehouseDoor': ((.35, .42, .48), 'WarehouseDoorBaseColor.png'),
        'Mezzanine': ((.4, .45, .5), 'Mezzanine_BaseColor.png'),
        'Pallet': ((.45, .28, .15), 'Pallet_BaseColor.png'),
        'Pallet_boxes': ((.47, .29, .14), 'PalletStack-BaseMap.png'),
        'Foil': ((.54, .46, .35), None),
        'Box': ((.55, .30, .12), None),
        'Case': ((.2, .22, .24), None),
        'MFrame': ((.39, .43, .44), None),
        'MBelt': ((.10, .12, .13), None),
    }
    for material in bpy.data.materials:
        name = material.name.split('.')[0]
        color, texture = palette.get(name, (tuple(material.diffuse_color[:3]), None))
        material.use_nodes = True
        nodes = material.node_tree.nodes
        nodes.clear()
        shader = nodes.new('ShaderNodeBsdfPrincipled')
        output = nodes.new('ShaderNodeOutputMaterial')
        material.node_tree.links.new(shader.outputs['BSDF'], output.inputs['Surface'])
        shader.inputs['Base Color'].default_value = (*color, 1.0)
        shader.inputs['Metallic'].default_value = 0.05
        shader.inputs['Roughness'].default_value = .85
        if texture:
            image = material.node_tree.nodes.new('ShaderNodeTexImage')
            image.image = bpy.data.images.load(str(textures[texture]), check_existing=True)
            if max(image.image.size) > 1024:
                old = image.image.size[:]
                image.image.scale(*(max(1, round(size * 1024 / max(old))) for size in old))
                image.image.pack()
            material.node_tree.links.new(image.outputs['Color'], shader.inputs['Base Color'])


def merge_piece(name, mesh_data, ratio, dissolve=False):
    objects = []
    for identifier, mesh, transform in mesh_data:
        obj = bpy.data.objects.new(identifier, mesh.copy())
        bpy.context.collection.objects.link(obj)
        obj.matrix_world = transform
        obj.select_set(True)
        objects.append(obj)
    bpy.context.view_layer.objects.active = objects[0]
    if len(objects) > 1:
        bpy.ops.object.join()
    obj = bpy.context.object
    obj.data.transform(obj.matrix_world)
    obj.matrix_world = Matrix.Identity(4)
    obj.name = name
    if dissolve:
        modifier = obj.modifiers.new('Merge planar rack surfaces', 'DECIMATE')
        modifier.decimate_type = 'DISSOLVE'
        modifier.angle_limit = radians(3)
        modifier.delimit = {'MATERIAL'}
        bpy.ops.object.modifier_apply(modifier=modifier.name)
    if ratio < 1:
        modifier = obj.modifiers.new('Reduce small hardware triangles', 'DECIMATE')
        modifier.ratio = ratio
        bpy.ops.object.modifier_apply(modifier=modifier.name)
    if dissolve:
        obj.data.validate(clean_customdata=False)
    obj.select_set(False)
    return obj


def export(project, rack_assets, models, output):
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete(use_global=False)
    meshes = {}
    calibrated = {}
    sections = {'shell': [], 'roof': [], 'equipment': []}
    seen = set()
    for section, source, part, pos in warehouse_assets(project, rack_assets, models):
        identity = (source, part, tuple(round(number, 4) for row in pos for number in row))
        if identity in seen:
            continue
        seen.add(identity)
        if source not in meshes:
            calibrated[source] = load_meshes(source)
            meshes[source] = {}
        if part not in meshes[source]:
            nodes = [(name, mesh, matrix) for name, mesh, matrix in calibrated[source]
                     if part is None or name.split('.')[0] == part]
            if not nodes:
                raise ValueError(f'{source.name} does not supply {part}')
            rack = source.name == RACK_MODEL
            if rack:
                ratio = .125
            elif source.stem.startswith('racks_2x3_payload'):
                ratio = .060
            else:
                ratio = .28 if section == 'equipment' else 1.0
            meshes[source][part] = merge_piece(part or source.stem, nodes, ratio, dissolve=rack)
        obj = bpy.data.objects.new(part or source.stem, meshes[source][part].data)
        bpy.context.collection.objects.link(obj)
        obj.matrix_world = pos
        sections[section].append(obj)

    # Derive the map centre from the configured warehouse floor meshes.
    bpy.context.view_layer.update()
    racks = [obj for obj in sections['equipment'] if obj.name.startswith(Path(RACK_MODEL).stem)]
    loads = [obj for obj in sections['equipment'] if obj.name.startswith('racks_2x3_payload')]
    if not racks or len(racks) != len(loads) or any(
        sum((rack.location - load.location).length <= .20 for rack in racks) != 1 for load in loads
    ):
        raise ValueError('Each cargo group must have one matching rack frame')
    print('Rack and cargo groups:', len(racks), len(loads))
    corners = [obj.matrix_world @ Vector(corner) for obj in sections['shell'] if obj.name.startswith('Floor')
               for corner in obj.bound_box]
    minimum = Vector(tuple(min(v[i] for v in corners) for i in range(3)))
    maximum = Vector(tuple(max(v[i] for v in corners) for i in range(3)))
    print('Warehouse floor bounds:', tuple(minimum), tuple(maximum))
    size = maximum - minimum
    if not (98 < size.x < 102 and 88 < size.y < 92 and size.z < .02):
        raise ValueError('Unexpected warehouse size or floor transform')
    centre = (minimum + maximum) / 2
    for template in (obj for groups in meshes.values() for obj in groups.values()):
        bpy.data.objects.remove(template, do_unlink=True)
    for group in sections.values():
        for obj in group:
            obj.location -= centre
    set_materials(project, rack_assets)
    output.mkdir(parents=True, exist_ok=True)
    assets, objects = [], []
    names = {'shell': '仓库建筑', 'roof': '仓库屋顶', 'equipment': '货架及装卸设备'}
    for section, group in sections.items():
        bpy.ops.object.select_all(action='DESELECT')
        for obj in group:
            obj.select_set(True)
        filename = f'warehouse-{section}.glb'
        path = output / filename
        bpy.ops.export_scene.gltf(filepath=str(path), export_format='GLB', use_selection=True,
                                  export_animations=False, export_image_format='JPEG', export_jpeg_quality=85)
        data = base64.b64encode(path.read_bytes()).decode('ascii')
        assets.append({'id': section, 'entry': filename, 'files': [{'path': filename,
                       'data': 'data:model/gltf-binary;base64,' + data}]})
        objects.append({'id': f'warehouse-{section}', 'assetId': section, 'name': names[section],
                        'position': [0, 0, 0], 'rotation': [0, 0, 0], 'scale': [1, 1, 1],
                        'visible': True, 'collision': True})
    scene = {'format': 'jsbsim-flight-scene', 'version': 2, 'name': '工业仓库 · 室内导航',
             'groundAltitude': 582.57, 'showBase': False, 'visualGroundOffsetM': 0,
             'georeference': {'latitude': 34.0718902, 'longitude': 108.9973385, 'altitude': 582.57},
             'collisionRadius': .5, 'assets': assets, 'objects': objects}
    (output / 'warehouse.scene.json').write_text(json.dumps(scene, ensure_ascii=False, separators=(',', ':')))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('demo', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--warehouse-assets', type=Path,
                        help='Checkout of robotec-warehouse-assets with its Git LFS objects')
    parser.add_argument('--inspect', action='store_true')
    arguments = parser.parse_args(sys.argv[sys.argv.index('--') + 1:])
    demo = arguments.demo.resolve()
    project = demo / 'Project'
    assets = arguments.warehouse_assets or demo.parent / 'robotec-warehouse-assets'
    rack_assets = assets.resolve() / 'Gems/RobotecWarehouseRacksAssets/Assets'
    if not (rack_assets / RACK_PREFAB).is_file():
        parser.error('Supply robotec-warehouse-assets with --warehouse-assets to include the rack structures')
    models = list(placements(project, rack_assets))
    if arguments.inspect:
        for hint, count in Counter(hint for _, hint, _ in models).most_common():
            samples = [matrix for _, asset, matrix in models if asset == hint][:4]
            detail = [(tuple(round(n, 2) for n in t.to_translation()), tuple(round(n, 2) for n in t.to_euler()),
                       tuple(round(n, 2) for n in t.to_scale())) for t in samples]
            print(count, hint, detail)
        return
    export(project, rack_assets, models, arguments.output.resolve())


if __name__ == '__main__':
    main()
