// Ported from laser-gtp-generation lib/auto-gtp/parse-item.ts, working tree of 14-Dec-26 (with its uncommitted changes). Same logic; changes are noted where made.
/** What an ERP item name says about the product. Empty string = the name does not say. */
export interface ItemFamily {
  type: "conductor" | "abc" | "cable";
  /** AAAC / ACSR / AAC code name, e.g. "RABBIT". */
  codeName: string;
  /** e.g. "7/3.15", taken from the brackets of a conductor name. */
  stranding: string;
  kv: string;
  cores: string;
  size: string;
  /** "Aluminium" | "Copper" | "AAAC" | "ACSR" | "AAC" */
  conductor: string;
  /** "Armoured" | "Unarmoured" */
  armour: string;
  /** "XLPE" | "PVC" */
  insulation: string;
}

/** "NAME@CODE" as written in the ERP item lists. */
export function splitNameCode(nameAtCode: string): { name: string; code: string } {
  const at = nameAtCode.lastIndexOf("@");
  return at < 0
    ? { name: nameAtCode.trim(), code: "" }
    : { name: nameAtCode.slice(0, at).trim(), code: nameAtCode.slice(at + 1).trim() };
}

export function parseItem(erpName: string): ItemFamily {
  const name = erpName.toUpperCase();
  const bare = name.match(/^\s*(AAAC|ACSR|AAC)\b/);
  const first = (re: RegExp) => name.match(re)?.[1] ?? "";

  if (bare) {
    return {
      type: "conductor",
      codeName: first(/:\s*([A-Z]+)\s+CONDUCTOR/),
      stranding: first(/\(([\d./+ ]+)\)/).trim(),
      kv: "",
      cores: "",
      size: first(/([\d.]+)\s*SQ/),
      conductor: bare[1],
      armour: "",
      insulation: "",
    };
  }

  const kv = first(/([\d.]+(?:\s*\/\s*[\d.]+)?)\s*KV/);
  return {
    type: /\bAB CABLES?\b|\bABC\b/.test(name) ? "abc" : "cable",
    codeName: "",
    stranding: "",
    // Spec v1.1 §4.1: no kV in the name means 1.1 kV.
    kv: `${kv || "1.1"} kV`,
    cores: first(/([\d.]+)\s*CORE/),
    size: first(/CORE\s*X\s*([\d.]+)\s*SQ/),
    conductor: /\bCU\b/.test(name) ? "Copper" : /\bAL\b/.test(name) ? "Aluminium" : "",
    armour: /\bUN-?AR[MD]/.test(name) ? "Unarmoured" : /\bAR[MD]\b/.test(name) ? "Armoured" : "",
    insulation: /XLPE/.test(name) ? "XLPE" : /PVC/.test(name) ? "PVC" : "",
  };
}
