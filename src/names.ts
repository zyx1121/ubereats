// Names in Uber's group orders.

/** The account owner's own line in a group: Uber marks it "(您本人)" or "(You)". */
export const isSelf = (name: string) => /\((您本人|您|You)\)/.test(name)
export const bareName = (name: string) => name.replace(/\s*\((您本人|您|You)\)\s*$/, "").trim()
