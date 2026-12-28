// Keep the live workshop draft separate from each explicitly generated aircraft.
export const slotId = /^(?:0[1-9]|[12]\d|3[0-2])$/;
export const isSlotModel = (model: string) =>
  /^Workshop(?:Quad|Arm|VoliroT|W6)_\d{2}$/.test(model) && slotId.test(model.slice(-2));

export function slotModel(base: string, id?: string) {
  if (id === undefined) return base;
  if (!slotId.test(id)) throw Error('无效的装配实例编号');
  return base + '_' + id;
}

export type BindWorkshop = (id: string, previous: string, model: string, files: Record<string, string>) => Promise<boolean>;
