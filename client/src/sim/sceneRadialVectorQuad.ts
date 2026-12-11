export const isRadialVectorQuad = (model: string) => /^radial[\s_-]*vector[\s_-]*quad(?:\.xml)?$/i.test(model);

// Propulsion.xml and RadialGimbals.xml. The scene uses right/up/aft axes.
export const RADIAL_VECTOR_GEOMETRY = {
  jointRadius: .320,
  jointHeight: .040,
  hubOffset: .045,
  rotorRadius: .381 / 2,
  rotorPitch: .127,
  skidHeight: -.200,
} as const;

const diagonal = RADIAL_VECTOR_GEOMETRY.jointRadius * Math.SQRT1_2;
// XML channel order and rotation senses: FR, FL, RL, RR.
export const RADIAL_VECTOR_ARMS = [
  { zh: '前右', en: 'Front right', x: diagonal, z: -diagonal, azimuth: Math.PI / 4, sense: -1 },
  { zh: '前左', en: 'Front left', x: -diagonal, z: -diagonal, azimuth: 3 * Math.PI / 4, sense: 1 },
  { zh: '后左', en: 'Rear left', x: -diagonal, z: diagonal, azimuth: -3 * Math.PI / 4, sense: -1 },
  { zh: '后右', en: 'Rear right', x: diagonal, z: diagonal, azimuth: -Math.PI / 4, sense: 1 },
] as const;
