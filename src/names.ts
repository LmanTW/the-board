import { JsonStore } from "./json-store.js"

const NAMES = [
  "Alma", "Amos", "Anya", "Arlo", "Beau", "Bram", "Cleo", "Cora",
  "Dara", "Edie", "Elsa", "Enzo", "Esme", "Finn",
  "Hana", "Hugo", "Ines", "Iris", "Jada", "Juno", "Kira",
  "Lena", "Lior", "Lola", "Luca", "Mabel", "Mila", "Milo", "Nell",
  "Niko", "Noor", "Nova", "Odin", "Olly", "Otis", "Quinn", "Remy", "Rhea",
  "Rosa", "Rune", "Sage", "Sena", "Tess", "Theo", "Vera",
  "Wren", "Xena", "Yara", "Zane",
  "Akira", "Chie", "Daichi", "Eiji", "Haru", "Hikari", "Hiro",
  "Hoshi", "Kaito", "Kaori", "Kazu", "Kenji", "Kiko", "Koji", "Mana", "Mari",
  "Maya", "Mika", "Miku", "Nana", "Natsu", "Nori",
  "Riku", "Saki", "Sakura", "Shin",
  "Sora", "Sumi", "Taro", "Tomo", "Toru", "Tsuki", "Yori", "Yuki",
  "Yumi", "Yuna", "Yuri",
  "Alba", "Bruno", "Dani", "Elena", "Mateo", "Nico", "Rafa",
  "Tomas", "Dino", "Gina", "Livia", "Marco", "Nina", "Paolo", "Sofia", "Caio",
  "Iara",
  "Anouk", "Jules", "Odile", "Lucie", "Emil", "Felix", "Greta", "Jana",
  "Klara", "Lars", "Nils", "Otto", "Anja", "Hans",
  "Astrid", "Freya", "Ingrid", "Leif", "Sven", "Linnea", "Saga", "Elin", "Thor", "Bran",
  "Cian", "Maeve", "Owen", "Rhys", "Tegan",
  "Arya", "Asha", "Kiran", "Neel", "Priya", "Rani", "Tara",
  "Veda", "Anand",
  "Amani", "Baraka", "Imani", "Jabari", "Kito", "Zuri", "Sana",
  "Amir", "Layla", "Leila", "Nadia", "Omar", "Samir", "Yasmin", "Zain", "Salma", "Idris",
  "Joon",
  "Elia", "Kosta", "Lyra", "Mira", "Selene", "Nikos",
  "Dasha", "Katya", "Misha", "Nika", "Oleg", "Pavel", "Sasha", "Tanya", "Vlad",
  "Zora",
  "Deniz", "Emre", "Mert", "Selin",
  "Nalu", "Mahina", "Kala", "Lani",
  "Aroha", "Kiri", "Maia",
  "Dana", "Tali", "Yael", "Noam",
]

const hash = (text: string) => {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

export function nameFor(sessionID: string, taken: ReadonlySet<string> = new Set()) {
  const start = hash(sessionID) % NAMES.length
  for (let step = 0; step < NAMES.length; step++) {
    const name = NAMES[(start + step) % NAMES.length]
    if (!taken.has(name)) return name
  }
  return NAMES[start]
}

export class NameStore extends JsonStore<Record<string, string>> {
  private async read() {
    const stored = await this.readRaw()
    return stored && typeof stored === "object" ? { ...stored } : {}
  }

  all() {
    return this.exclusive(() => this.read())
  }

  assign(sessionID: string, exists: (sessionID: string) => Promise<boolean>) {
    return this.exclusive(async () => {
      const names = await this.read()
      if (names[sessionID]) return names[sessionID]
      for (const other of Object.keys(names)) if (!(await exists(other))) delete names[other]
      const name = nameFor(sessionID, new Set(Object.values(names)))
      names[sessionID] = name
      await this.persist(names)
      return name
    })
  }
}
