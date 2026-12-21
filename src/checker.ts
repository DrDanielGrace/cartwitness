export type EvidenceOutcome = "match" | "mismatch" | "inconclusive";

export interface EvidenceReport {
  request: EvidenceOutcome;
  receipt: EvidenceOutcome;
  overall: EvidenceOutcome;
}

export interface CatalogueEntry {
  id?: string | null;
  variantId?: string | null;
  size?: string | null;
}

export type Catalogue =
  | Readonly<Record<string, string | CatalogueEntry | null | undefined>>
  | ReadonlyArray<CatalogueEntry>;

export interface ReturnedCartItem {
  size?: string | null;
  variantId?: string | null;
}

export interface CartEvidenceInput {
  visibleSelectedSize?: string | null;
  catalogue?: Catalogue | null;
  observedOutgoingVariantId?: string | null;
  returnedCartItem?: ReturnedCartItem | null;
}

const normalize = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const catalogueSize = (catalogue: Catalogue | null | undefined, variantId: string | null): string | null => {
  if (!catalogue || !variantId) return null;
  if (Array.isArray(catalogue)) {
    const matches = catalogue.filter((item) => {
      const id = normalize(item?.id) ?? normalize(item?.variantId);
      return id === variantId;
    });
    return matches.length === 1 ? normalize(matches[0]?.size) : null;
  }
  const value = (catalogue as Readonly<Record<string, string | CatalogueEntry | null | undefined>>)[variantId];
  if (typeof value === "string") return normalize(value);
  if (value && typeof value === "object") return normalize(value.size);
  return null;
};

const compareValues = (actual: string | null, expected: string | null): EvidenceOutcome => {
  if (!actual || !expected) return "inconclusive";
  return actual === expected ? "match" : "mismatch";
};

const combineReceipt = (...outcomes: EvidenceOutcome[]): EvidenceOutcome => {
  if (outcomes.includes("mismatch")) return "mismatch";
  if (outcomes.every((outcome) => outcome === "match")) return "match";
  return "inconclusive";
};

const combineOverall = (request: EvidenceOutcome, receipt: EvidenceOutcome): EvidenceOutcome => {
  if (request === "mismatch" || receipt === "mismatch") return "mismatch";
  if (request === "match" && receipt === "match") return "match";
  return "inconclusive";
};

// A label alone cannot identify a variant when several IDs share it.
function uniqueChoice(catalogue: Catalogue | null | undefined, choice: string | null): boolean {
  if (!catalogue || !choice) return false;
  if (Array.isArray(catalogue)) {
    return catalogue.filter(entry => normalize(entry?.size) === choice).length === 1;
  }
  return Object.values(catalogue).filter(value =>
    normalize(typeof value === 'string' ? value : value?.size) === choice
  ).length === 1;
}

export function compare(input: CartEvidenceInput): EvidenceReport {
  const visibleSize = normalize(input.visibleSelectedSize);
  const outgoingVariantId = normalize(input.observedOutgoingVariantId);
  const expectedCatalogueSize = catalogueSize(input.catalogue, outgoingVariantId);

  const unique = uniqueChoice(input.catalogue, visibleSize);
  const checkLabel = (label: string | null): EvidenceOutcome => {
    const result = compareValues(label, visibleSize);
    return result === 'match' && !unique ? 'inconclusive' : result;
  };
  const request = checkLabel(expectedCatalogueSize);

  const returnedVariantId = normalize(input.returnedCartItem?.variantId);
  const returnedSize = normalize(input.returnedCartItem?.size);
  const returnedCatalogueSize = catalogueSize(input.catalogue, returnedVariantId);
  const receipt = combineReceipt(
    checkLabel(returnedSize),
    checkLabel(returnedCatalogueSize),
  );

  return {
    request,
    receipt,
    overall: outgoingVariantId && returnedVariantId && outgoingVariantId !== returnedVariantId
      ? 'mismatch'
      : combineOverall(request, receipt),
  };
}
