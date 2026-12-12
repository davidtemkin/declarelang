// The big form: 200 fields, each a label and a text value, defined as data.
export const FIELDS = Array.from({ length: 200 }, (_, i) => ({ key: "f" + i, label: "Field " + (i + 1) }));
export const blank = () => Object.fromEntries(FIELDS.map((f) => [f.key, ""]));
