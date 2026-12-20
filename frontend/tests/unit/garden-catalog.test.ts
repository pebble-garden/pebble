import { expect, it } from 'vitest'
import { gardenCatalog } from '../../../backend/src/garden/catalog'
import { constrainPlacement, defaultPlacements } from '../../src/features/garden/community-placement'
import { buildSections, communityOf, isLandscapeUpgrade, purchaseRefund, upgrades, type UpgradeId } from '../../src/features/garden/economy'
import { geodeRocks, isGeode } from '../../src/features/garden/geodes'
import { openRewards } from './garden-fixture'

it('shows every item the API sells, once, at the price the API charges', () => {
  expect(upgrades.map(item => item.id).sort()).toEqual(Object.keys(gardenCatalog).sort())
  expect(Object.fromEntries(upgrades.map(item => [item.id, item.cost]))).toEqual(Object.fromEntries(Object.entries(gardenCatalog).map(([id, item]) => [id, item.cost])))
})

it('agrees with the API on what can be moved and on what comes out of a geode', () => {
  for (const [id, item] of Object.entries(gardenCatalog)) {
    expect([id, !isLandscapeUpgrade(id as UpgradeId)]).toEqual([id, item.movable])
    expect([id, isGeode(id)]).toEqual([id, item.geode])
    if (item.movable) expect(Object.keys(defaultPlacements)).toContain(id)
  }
  expect(geodeRocks.map(rock => rock.id).sort()).toEqual(Object.entries(gardenCatalog).filter(([, item]) => item.geode).map(([id]) => id).sort())
})

it('offers everything that has a price in exactly one section of the build drawer', () => {
  const offered = buildSections.flatMap(section => section.items.map(item => item.id))
  expect([...offered].sort()).toEqual(upgrades.filter(item => !isGeode(item.id)).map(item => item.id).sort())
})

it('draws only the items this build knows, each once and on land, and still refunds what the account says was paid', () => {
  const community = communityOf({
    revision: 3, balance: 40, canUndo: false, rewards: openRewards,
    owned: ['bench', 'gazebo', 'bench', 'amethyst'],
    unlocks: ['amethyst', 'opal', 'amethyst'],
    positions: { bench: { x: 601, y: 597 }, gazebo: { x: 600, y: 600 }, hall: { x: 700, y: 455 }, pebble: { x: 5000, y: 90000 } },
    costs: { bench: 15, gazebo: 500, amethyst: 0 },
  })
  expect(community).toEqual({
    balance: 40,
    owned: ['bench', 'amethyst'],
    unlocks: ['amethyst'],
    positions: { bench: { x: 600, y: 600 }, pebble: constrainPlacement({ x: 5000, y: 90000 }, 'pebble') },
    costs: { bench: 15, gazebo: 500, amethyst: 0 },
  })
  expect(community.positions.pebble!.x).toBeLessThan(1448)
  expect(purchaseRefund(community)).toBe(515)
})
