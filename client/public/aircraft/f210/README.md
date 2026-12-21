# PX4 Gazebo X500 exterior for F210

The frame, motor bells and CW/CCW propellers come from the
[X500 base model in PX4-gazebo-models](https://github.com/PX4/PX4-gazebo-models/tree/b6127f4ec20de867e215fb5f78ae88b80f371909/models/x500_base).
Credit goes to Benjamin Perseghetti and Rudis Laboratories. See [LICENSE](LICENSE) for the BSD 3-Clause terms.

The GLB includes the SDF visual poses and textures. The meshes were simplified
and their normals recomputed to keep the offline asset small. The model is
centred on the SDF base link. Gazebo's forward, left and up axes are converted
to scene −Z, −X and +Y respectively. The visual motor diagonal is scaled to
210 mm. The named rotor groups follow F210's propulsion order M1 front-right,
M2 rear-left, M3 front-left and M4 rear-right. F210 uses its existing JSBSim
flight dynamics and contact model.
