export const FDM_TIME_UNIT = 'µs';

export function millisecondsToMicroseconds(milliseconds: number): number {
  return milliseconds * 1000;
}

export function formatFdmTime(milliseconds: number | null | undefined): string {
  return milliseconds == null ? '--' : `${millisecondsToMicroseconds(milliseconds).toFixed(0)} ${FDM_TIME_UNIT}`;
}
