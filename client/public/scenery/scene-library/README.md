# 内置视景资源

- `airfield.scene.json` 来自工程已有的 `scenes/slam-modern-villa/MorphQuad-flythrough-villa.scene.json`，对应碰撞地图版本 `3868584921`。
- `warehouse.scene.json` 采用 RobotecAI 的 ROSCon 2023 DemoLevel2 资产及布局。建筑约 100 × 90 米，包含 24 组原布局中的货架、托盘、输送带和夹层。转换时将场景居中并合并为建筑、屋顶和设备三个 GLB，补齐外墙，将材质转换为 glTF 材质，并省去动态设备与角色。货架框架取自独立资源包的 `WarehouseRack_x3`，按原布局与托盘对齐。显示、机载相机和碰撞导出共用这套货架几何。

仓库几何、贴图及衍生截图采用 CC BY-NC 4.0。布局源版本为 `dc5fdee5492a978e066fbddb486cb02465ed7eb1`，几何及贴图源版本为 `1e3f5777f086e927947c9db432fa891addd4b3f8`。[RobotecAI ROSCon 2023 Demo](https://github.com/RobotecAI/ROSCon2023Demo/tree/dc5fdee5492a978e066fbddb486cb02465ed7eb1) · [RobotecAI Warehouse Assets](https://github.com/RobotecAI/robotec-warehouse-assets/tree/1e3f5777f086e927947c9db432fa891addd4b3f8) · [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/)

下载两个源仓库并拉取所需的 Git LFS 资源，从上位机工程目录运行转换脚本。

```sh
blender -b --python scripts/convert-robotec-warehouse.py -- /path/to/ROSCon2023Demo /path/to/output \
  --warehouse-assets /path/to/robotec-warehouse-assets
```
