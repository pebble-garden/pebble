import { beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyCommunity, type Community } from '../../src/features/garden/economy'
import { gardenDay, gardenHistoryKey, gardenWeek, readGardenHistory, recordGardenDay } from '../../src/features/garden/history'

beforeEach(()=>localStorage.clear())
describe('local Garden daily history',()=>{
 it('keeps each day’s scene through purchases and resets, and nothing of the wallet',()=>{
  const monday=new Date(2026,10,2,12),tuesday=new Date(2026,10,3,12),wednesday=new Date(2026,10,4,12)
  const start:Community={...emptyCommunity,balance:1000}
  const built:Community={...start,balance:910,owned:['cottage'],positions:{cottage:{x:480,y:552}},costs:{cottage:90}}
  recordGardenDay('a',start,monday)
  recordGardenDay('a',built,tuesday)
  recordGardenDay('a',start,wednesday)
  const history=readGardenHistory('a')
  expect(history[gardenDay(monday)]).toEqual({owned:[],positions:{}})
  expect(history[gardenDay(tuesday)]).toEqual({owned:['cottage'],positions:{cottage:{x:480,y:552}}})
  expect(history[gardenDay(wednesday)]).toEqual({owned:[],positions:{}})
  expect(readGardenHistory('other')).toEqual({})
 })
 it('does not invent earlier progress and keeps only 35 daily snapshots',()=>{
  for(let day=1;day<=40;day++)recordGardenDay('a',emptyCommunity,new Date(2026,8,day,12))
  expect(Object.keys(readGardenHistory('a'))).toHaveLength(35)
  expect(readGardenHistory('a')['2026-09-01']).toBeUndefined()
 })
 it('validates damaged local history and tolerates unavailable storage',()=>{
  localStorage.setItem(gardenHistoryKey('a'),'broken');expect(readGardenHistory('a')).toEqual({})
  localStorage.setItem(gardenHistoryKey('a'),JSON.stringify({'2026-11-02':{owned:['unknown','amethyst'],positions:{amethyst:{x:700,y:600}}}}))
  expect(readGardenHistory('a')['2026-11-02']).toEqual({owned:['amethyst'],positions:{amethyst:{x:696,y:600}}})
  const blocked=vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw new Error('Storage unavailable')})
  expect(recordGardenDay('a',emptyCommunity)).toBe(false)
  blocked.mockRestore()
 })
 it('uses local calendar days and a Monday-first week across month boundaries',()=>{
  expect(gardenWeek(new Date(2026,10,1,12)).map(d=>d.key)).toEqual(['2026-10-26','2026-10-27','2026-10-28','2026-10-29','2026-10-30','2026-10-31','2026-11-01'])
 })
})
