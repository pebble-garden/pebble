import type { Garden } from '../../../../shared/garden'
import { geodeRocks, isGeode, type GeodeId } from './geodes'
import { parsePositions, type Positions } from './community-placement'
const landscapeUpgrades = [
  { id: 'river', name: 'River', cost: 80 },
  { id: 'tree-cluster', name: 'Tree Cluster', cost: 60 },
  { id: 'walkway', name: 'Walkway', cost: 45 },
  { id: 'flower-meadow', name: 'Flower Meadow', cost: 25 },
  { id: 'shrubs', name: 'Shrub Patch', cost: 30 },
  { id: 'rock-formation', name: 'Rock Formation', cost: 35 },
  { id: 'grass-detail', name: 'Grass Details', cost: 20 },
] as const
export type LandscapeId = typeof landscapeUpgrades[number]['id']
export function isLandscapeUpgrade(id: UpgradeId): id is LandscapeId {
  return landscapeUpgrades.some(item => item.id === id)
}
// What the build drawer shows. The API's catalog decides what an item costs; garden-catalog.test.ts holds the two together.
export const upgrades = [
  { id: 'flowers', name: 'Wildflower Patch', cost: 10, icon: 'tree', detail: 'Little clusters of color in the grass.' },
  { id: 'bench', name: 'Garden Bench', cost: 15, icon: 'book', detail: 'A quiet seat for a little company.' },
  { id: 'lanterns', name: 'Path Lanterns', cost: 20, icon: 'events', detail: 'A warm glow along the main path.' },
  { id: 'picnic', name: 'Picnic Spot', cost: 25, icon: 'food', detail: 'A blanket, a table, and room for friends.' },
  { id: 'bridge', name: 'Footbridge', cost: 30, icon: 'pin', detail: 'A wooden crossing over the stream.' },
  { id: 'garden', name: 'Community Garden', cost: 40, icon: 'tree', detail: 'Shared beds of flowers and vegetables.' },
  { id: 'cafe', name: 'Café Cart', cost: 55, icon: 'coffee', detail: 'A tiny cart for a shared coffee break.' },
  { id: 'stage', name: 'Music Stage', cost: 70, icon: 'music', detail: 'A place to play, listen, and gather.' },
  { id: 'cottage', name: 'Cottage Expansion', cost: 90, icon: 'profile', detail: 'Another wing for your first cottage.' },
  { id: 'cave', name: 'Pebble Cave', cost: 150, icon: 'building', detail: 'A mossy stone shelter with room for three Pebbles.' },
  { id: 'hall', name: 'Community Hall', cost: 120, icon: 'people', detail: 'A bigger home for the whole community.' },
  { id: 'garnet', name: 'Garnet', cost: 300, icon: 'profile', detail: 'A little fiery determination.' },
  { id: 'sapphire', name: 'Sapphire', cost: 300, icon: 'profile', detail: 'A wistful blue companion.' },
  { id: 'emerald', name: 'Emerald', cost: 300, icon: 'profile', detail: 'A quietly content companion.' },
  { id: 'citrine', name: 'Citrine', cost: 300, icon: 'profile', detail: 'A sunny burst of excitement.' },
  ...landscapeUpgrades,
  ...geodeRocks.map(rock => ({ id: rock.id, name: rock.name, cost: 0 })),
] as const
export type UpgradeId = typeof upgrades[number]['id']
export type MovableUpgradeId = Exclude<UpgradeId, LandscapeId>
/** The Garden as the screens draw it: what the API confirmed last, narrowed to the items this build can draw. */
export type Community = { balance: number; owned: UpgradeId[]; unlocks: GeodeId[]; positions: Positions; costs: Record<string, number> }
export const emptyCommunity: Community = { balance: 0, owned: [], unlocks: [], positions: {}, costs: {} }

const isUpgrade = (id: unknown): id is UpgradeId => upgrades.some(upgrade => upgrade.id === id)

/** The placed items and their places out of data this build did not make: known items only, each once, each on land. */
export function parseLayout(owned: readonly unknown[], positions: unknown): Pick<Community, 'owned' | 'positions'> {
  const known = [...new Set(owned.filter(isUpgrade))]
  return { owned: known, positions: parsePositions(positions, known) }
}
export function communityOf({ balance, owned, unlocks, positions, costs }: Garden): Community {
  return { balance, ...parseLayout(owned, positions), unlocks: [...new Set(unlocks.filter(isGeode))], costs }
}

/** What resetting the Garden pays back: what each placed item cost. */
export function purchaseRefund(community: Community): number {
  return Object.values(community.costs).reduce((sum, cost) => sum + cost, 0)
}

export const buildSections = [
  { name: 'Landscape', icon: 'landscape', items: landscapeUpgrades },
  { name: 'Buildings', icon: 'building', items: upgrades.filter(item => ['cottage', 'hall', 'cave'].includes(item.id)) },
  { name: 'Decorations', icon: 'flower', items: upgrades.filter(item => !isLandscapeUpgrade(item.id) && !isGeode(item.id) && !['garnet', 'sapphire', 'emerald', 'citrine', 'cottage', 'hall', 'cave'].includes(item.id)) },
  { name: 'Rare Pebbles', icon: 'gem', items: upgrades.filter(item => ['garnet', 'sapphire', 'emerald', 'citrine'].includes(item.id)) },
]
