/**
 * Who the market knows: household members, parents (admins) and display
 * names, from the user service and the fitness admin list.
 */
export class MarketPeople {
  #userService; #parents; #listUsers;

  constructor({ userService, parents = () => [], listUsers = () => [] }) {
    this.#userService = userService; this.#parents = parents; this.#listUsers = listUsers;
  }

  isKnown(id) { return !!this.#userService?.getProfile?.(id); }
  parents() { return this.#parents() || []; }
  isParent(id) { return this.parents().includes(id); }
  list() { return this.#listUsers(); }
  profile(id) {
    const p = this.#userService?.getProfile?.(id) || null;
    if (!p) return null;
    const birth = p.birthday || p.birthdate || p.dob || null;
    const age = birth ? Math.floor((Date.now() - Date.parse(birth)) / (365.25 * 86400000)) : (p.age ?? null);
    return { id, name: p.display_name || p.name || id, age, groups: p.groups || (p.type ? [p.type] : []) };
  }
  async displayName(id) { return this.profile(id)?.name || id; }
}
