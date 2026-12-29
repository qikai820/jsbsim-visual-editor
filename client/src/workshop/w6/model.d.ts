export interface W6Assembly {
  kind: 'w6';
  installed: number[];
  additions?: import('../construction').Piece[];
  legMm: number;
  articulated?:boolean;
}
export const w6Key: string;
export const w6Name: string;
export function defaultW6(): W6Assembly;
export function checkW6(a: W6Assembly, draft?: boolean): void;
export function compileW6(a: W6Assembly, instance?: string): Record<string, string>;
