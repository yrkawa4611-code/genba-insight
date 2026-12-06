
export const isLegacyDisposal = (entry: { category: string; detail?: string | null; disposalQuantity: unknown; disposalUnit: unknown; disposalUnitPrice: unknown; disposalTaxRate: unknown }) =>
  entry.category === "DISPOSAL" && entry.detail !== "金属" && entry.disposalQuantity === null && entry.disposalUnit === null && entry.disposalUnitPrice === null && entry.disposalTaxRate === null;
