export interface GardenItem {
  /** What placing one costs, in Pebbles. */
  cost: number
  /** Whether its owner may move it once placed. */
  movable: boolean
  /** A geode costs nothing to place, but has to be opened first. */
  geode: boolean
}

const item = (cost: number, movable = true): GardenItem => ({ cost, movable, geode: false })
const geode: GardenItem = { cost: 0, movable: true, geode: true }

/** Everything that can be placed in a Garden, by the id a wallet stores. */
export const gardenCatalog = {
  'flowers': item(10),
  'bench': item(15),
  'lanterns': item(20),
  'picnic': item(25),
  'bridge': item(30),
  'garden': item(40),
  'cafe': item(55),
  'stage': item(70),
  'cottage': item(90),
  'hall': item(120),
  'cave': item(150),
  'garnet': item(300),
  'sapphire': item(300),
  'emerald': item(300),
  'citrine': item(300),
  'grass-detail': item(20, false),
  'flower-meadow': item(25, false),
  'shrubs': item(30, false),
  'rock-formation': item(35, false),
  'walkway': item(45, false),
  'tree-cluster': item(60, false),
  'river': item(80, false),
  'amethyst': geode,
  'rose-quartz': geode,
  'aquamarine': geode,
  'pyrite': geode,
} satisfies Record<string, GardenItem>

export type GardenItemId = keyof typeof gardenCatalog

export const isGardenItemId = (id: string): id is GardenItemId => Object.hasOwn(gardenCatalog, id)
