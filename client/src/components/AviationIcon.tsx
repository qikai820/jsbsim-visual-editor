import type { ComponentType } from '../types';

const paths: Record<ComponentType, string> = {
  scope: 'M3 4h18v16H3z M5 12c3-10 5 10 8 0s5 10 6 0',
  fuselage: 'M12 2l2 7 6 3v2l-6-1-1 8h-2l-1-8-6 1v-2l6-3 2-7z',
  wing: 'M3 11l18-5-3 5 3 5-18-5z',
  htail: 'M4 10l16-3-2 4 2 4-16-3z',
  vtail: 'M9 20l3-17 4 14-3 3z',
  engine: 'M6 5h10l3 4v6l-3 4H6l-3-4V9z M8 8v8h6V8z',
  propeller: 'M12 10c-4-7-7-6-6-3 1 3 3 5 5 6-7 4-6 7-3 6 3-1 5-3 6-5 4 7 7 6 6 3-1-3-3-5-5-6 7-4 6-7 3-6-3 1-5 3-6 5z',
  moving_platform: 'M2 17h20M5 17V9h14v8M8 9V4m8 5V4M6 4h4m4 0h4M9 13h6',
  landing_gear: 'M7 3h10v7h-4v5m-2-5v5M6 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6m12 0a3 3 0 1 0 0 6 3 3 0 0 0 0-6',
  fuel_tank: 'M7 3h10v3l2 3v11H5V9l2-3z M9 8h6',
  point_mass: 'M12 3v5m-6 3h12M8 11l-4 8h8zm8 0l-4 8h8z',
  inertia: 'M12 4a8 8 0 1 0 8 8M12 4l3 3m-3-3L9 7M4 12h4m8 0h4',
  aero_coefficients: 'M3 17c5-8 9-10 18-10-5 2-8 5-10 10-3 3-5 2-8 0z',
  environment: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M3 12h18 M12 3c3 3 3 15 0 18 M12 3c-3 3-3 15 0 18',
  system: 'M8 7h8v4H8z M4 15h6v4H4zm10 0h6v4h-6z M12 11v4M7 15v-2h10v2',
  flight_control: 'M4 6h16M7 6v5m10-5v9M4 11h6m4 4h6M7 15v4m10-8v8',
  input: 'M3 5h10v4h8v6h-8v4H3z M8 9v6m-3-3h6',
  output: 'M3 5h10v4h8v6h-8v4H3z M16 9l4 3-4 3',
  uavcan: 'M5 5h14v14H5z M8 9h8M8 12h8M8 15h5 M3 8h2m14 0h2M3 16h2m14 0h2',
  serial_hil: 'M4 5h16v14H4z M7 9h4m-4 3h7m-7 3h3 M17 8v8m-2-2 2 2 2-2',
  mid360: 'M4 16h16v4H4z M6 16v-4h12v4 M12 12V8m-4 4H4m12 0h4M6 7a8 8 0 0 1 12 0M9 9a4 4 0 0 1 6 0',
  network_camera: 'M3 7h13v10H3z M16 10l5-3v10l-5-3 M7 12a2.5 2.5 0 1 0 5 0 2.5 2.5 0 0 0-5 0',
  serial_sensor: 'M4 4h16v12H4z M8 8h8M8 11h5M8 16v4m8-4v4m-8 0h8',
  pwm_capture: 'M3 12h3l2-6 4 12 3-9 2 3h4',
};

export default function AviationIcon({ type, size = 18 }: { type: ComponentType; size?: number }) {
  return <svg className="aviation-icon" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
    <path d={paths[type]} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
  </svg>;
}
