const SUMMARY_FIELDS = 'id,parent_id,title,created_time,updated_time'
const NOTE_FIELDS = `${SUMMARY_FIELDS},body`

export class JoplinAdapter {
  #baseUrl
  #token
  #fetch

  constructor({ baseUrl, token, fetch = globalThis.fetch }) {
    this.#baseUrl = new URL(baseUrl)
    if (!['http:', 'https:'].includes(this.#baseUrl.protocol) ||
        this.#baseUrl.username || this.#baseUrl.password ||
        this.#baseUrl.search || this.#baseUrl.hash) {
      throw new Error('Joplin Data API requires an HTTP(S) base URL without credentials, query, or fragment')
    }
    if (!token?.trim()) throw new Error('Joplin Data API token is required')
    this.#baseUrl.pathname = this.#baseUrl.pathname.replace(/\/?$/, '/')
    this.#token = token
    this.#fetch = fetch
  }

  async #request(path, { query = {}, body, method = body === undefined ? 'GET' : 'POST' } = {}) {
    const url = new URL(path, this.#baseUrl)
    for (const [key, value] of Object.entries(query)) {
      url.searchParams.set(key, value)
    }
    url.searchParams.set('token', this.#token)

    let response
    try {
      response = await this.#fetch(url, {
        method,
        headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      })
    } catch {
      throw new Error('Joplin Data API request failed')
    }
    if (!response.ok) throw Object.assign(new Error(`Joplin Data API returned HTTP ${response.status}`), { status: response.status })
    if (method === 'DELETE') return
    try {
      return await response.json()
    } catch {
      throw new Error('Joplin Data API returned invalid JSON')
    }
  }

  async #list(path, query) {
    const items = []
    for (let page = 1; ; page += 1) {
      const result = await this.#request(path, { query: { ...query, page, limit: 100 } })
      if (!Array.isArray(result?.items)) throw new Error('Joplin Data API returned an invalid page')
      items.push(...result.items)
      if (!result.has_more) return items
    }
  }

  async listNotebooks() {
    const folders = await this.#list('folders', { fields: 'id,parent_id,title' })
    const byId = new Map()
    const visit = (items, parentId) => {
      for (const { children, ...folder } of items) {
        byId.set(folder.id, { ...folder, parent_id: folder.parent_id || parentId })
        if (Array.isArray(children)) visit(children, folder.id)
      }
    }
    visit(folders, '')
    return [...byId.values()]
  }

  listNotes({ summary = false } = {}) {
    return this.#list('notes', { fields: summary ? SUMMARY_FIELDS : NOTE_FIELDS, order_by: 'updated_time', order_dir: 'DESC' })
  }

  searchNotes(query, { summary = false } = {}) {
    return this.#list('search', { query, type: 'note', fields: summary ? SUMMARY_FIELDS : NOTE_FIELDS })
  }

  #notePath(id) {
    if (typeof id !== 'string' || !id.trim() || id === '.' || id === '..') {
      throw new Error('Joplin note ID is required')
    }
    return `notes/${encodeURIComponent(id)}`
  }

  getNote(id) {
    return this.#request(this.#notePath(id), { query: { fields: `${NOTE_FIELDS},source_url` } })
  }

  updateNote(id, { title, body, parent_id }) {
    return this.#request(this.#notePath(id), { method: 'PUT', body: { title, body, parent_id } })
  }

  trashNote(id) {
    return this.#request(this.#notePath(id), { method: 'DELETE' })
  }

  createNote({ title, body, parent_id }) {
    return this.#request('notes', { body: { title, body, parent_id } })
  }
}
