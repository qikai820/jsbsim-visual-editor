import { memo } from 'react';
import type { ComponentType } from '../../types';

// Each outline has a closed body and a short accent along its identifying edge.
// Shared view coordinates keep both strokes aligned when a card includes extra ports.
const contours = {
  wing: ['M7 1 H186 Q191 1 191 6 V38 L152 75 H7 Q1 75 1 69 V7 Q1 1 7 1 Z', 'M191 38 L152 75 H138'],
  tail: ['M6 1 H186 Q191 1 191 6 V56 L168 75 H25 L1 56 V6 Q1 1 6 1 Z', 'M191 56 L168 75 H155'],
  fin: ['M21 1 H185 Q191 1 191 7 V69 Q191 75 185 75 H1 V38 Z', 'M1 38 L21 1 H38'],
  hull: ['M8 1 H156 Q191 1 191 38 Q191 75 156 75 H8 Q1 75 1 68 V8 Q1 1 8 1 Z', 'M156 1 Q191 1 191 38'],
  weight: ['M21 1 H170 L191 19 V67 L185 75 H7 L1 67 V19 Z', 'M170 1 L191 19 V29'],
  mass: ['M23 1 H169 L191 19 V66 H186 V75 H6 V66 H1 V19 Z', 'M1 66 H6 V75 H39'],
  feet: ['M7 1 H185 Q191 1 191 7 V66 H180 V75 H151 V66 H40 V75 H11 V66 H1 V7 Q1 1 7 1 Z', 'M151 66 V75 H180 V66'],
  tank: ['M17 9 H29 V3 Q29 1 31 1 H52 Q54 1 54 3 V9 H174 Q191 9 191 26 V58 Q191 75 174 75 H18 Q1 75 1 58 V26 Q1 9 17 9 Z', 'M24 9 H29 V3 Q29 1 31 1 H52 Q54 1 54 3 V9 H61'],
  engine: ['M14 1 H178 L191 14 V62 L178 75 H14 L1 62 V14 Z', 'M157 1 H178 L191 14 V25'],
  blade: ['M32 1 H185 Q191 1 191 7 V54 Q191 75 160 75 H7 Q1 75 1 69 V22 Q1 1 32 1 Z', 'M191 54 Q191 75 160 75'],
  board: ['M5 1 H169 V7 H179 V13 H191 V71 Q191 75 187 75 H5 Q1 75 1 71 V5 Q1 1 5 1 Z', 'M156 1 H169 V7 H179 V13 H191'],
  input: ['M6 1 H172 L191 15 V61 L172 75 H6 Q1 75 1 70 V6 Q1 1 6 1 Z', 'M159 1 H172 L191 15'],
  output: ['M20 1 H186 Q191 1 191 6 V70 Q191 75 186 75 H20 L1 61 V15 Z', 'M1 15 L20 1 H33'],
  plug: ['M11 1 H177 L191 15 V61 L177 75 H11 V69 H1 V7 H11 Z', 'M1 7 H11 V1 H31'],
  camera: ['M8 1 H170 V13 H191 V63 H170 V75 H8 Q1 75 1 68 V8 Q1 1 8 1 Z', 'M170 7 V13 H191 V26'],
  dome: ['M27 1 H165 Q191 1 191 24 V70 Q191 75 186 75 H6 Q1 75 1 70 V24 Q1 1 27 1 Z', 'M1 24 Q1 1 27 1 H37'],
  screen: ['M6 1 H177 L191 15 V70 Q191 75 186 75 H6 Q1 75 1 70 V6 Q1 1 6 1 Z', 'M161 1 H177 L191 15'],
};

const profiles: Record<ComponentType, keyof typeof contours> = {
  wing: 'wing', htail: 'tail', vtail: 'fin', fuselage: 'hull', aero_coefficients: 'screen',
  inertia: 'weight', point_mass: 'mass', landing_gear: 'feet', moving_platform: 'feet',
  engine: 'engine', fuel_tank: 'tank', propeller: 'blade', battery: 'board',
  system: 'board', flight_control: 'board', pwm_capture: 'board', input: 'input', output: 'output',
  serial_hil: 'plug', serial_sensor: 'plug', uavcan: 'plug',
  environment: 'dome', mid360: 'dome', network_camera: 'camera', scope: 'screen',
};

export default memo(function AircraftOutline({ type }: { type: ComponentType }) {
  const [body, accent] = contours[profiles[type]];
  return <svg className="aircraft-outline" viewBox="0 0 192 76" preserveAspectRatio="none" aria-hidden="true" focusable="false">
    <path className="aircraft-outline-body" d={body} />
    <path className="aircraft-outline-accent" d={accent} />
  </svg>;
});
