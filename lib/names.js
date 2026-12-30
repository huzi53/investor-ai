// Company names as people type them, made comparable.
// "Coca-Cola" = "COCA COLA", "McDonald's" = "MCDONALDS", "Johnson and Johnson" = "JOHNSON & JOHNSON"
export const clean = (s) => String(s ?? '').toLowerCase().replace(/['’‘.,$]/g, '').replace(/[-‐‑–]/g, ' ').replace(/\band\b/g, '&').replace(/\s+/g, ' ').trim();
export const norm = (s) => clean(s).replace(/\b(inc|corp|corporation|co|ltd|plc|company|holdings?|the|berhad|bhd)\b/g, '').replace(/\s+/g, ' ').trim();
