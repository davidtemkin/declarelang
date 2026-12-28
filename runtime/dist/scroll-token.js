export const FOLLOWS = Object.freeze({ kind: "follows" });
export const IGNORES = Object.freeze({ kind: "ignores", onTop: true });
/** A literal's value (literal-parse): the bare tokens. */
export function scrollToken(name) {
    return name === "follows" ? FOLLOWS : name === "ignores" ? IGNORES : null;
}
//# sourceMappingURL=scroll-token.js.map