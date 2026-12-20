import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { useCurrent } from '../../auth/current'
import { communityOf, emptyCommunity, type Community, type UpgradeId } from './economy'
import { constrainPlacement, placeOf, type MovableId, type Position } from './community-placement'
import { recordGardenDay } from './history'
import { ApiRequestError, authorizedRequest } from '../../auth/authorizedRequest'
import { GardenSchema, type Garden, type GardenCommand } from '../../../../shared/garden'

/** What a person can ask of their Garden. The request id, the revision and a nudged item's place are added when it is sent. */
export type GardenAction =
 | { type:'build'; id:UpgradeId }
 | { type:'remove'; id:UpgradeId }
 | { type:'geode' }
 | { type:'reset' }
 | { type:'undo' }
 | { type:'move'; id:MovableId; position:Position }
 | { type:'nudge'; id:MovableId; delta:Position }
export type GardenReward=Extract<GardenCommand['action'],'check-in'|'profile-reward'|'connection-reward'|'keep-in-touch'>
export function hasGardenReward(rewards?:Garden['rewards']){
 return !!rewards&&(!rewards.checkedIn||!rewards.profileClaimed||rewards.social.connectionAvailable||rewards.social.keepInTouchAvailable)
}

type GardenState = { community:Community; remote?:Garden; pending:boolean; error:string; generation:object; storageAvailable:boolean; undoRevision?:number }
export type GardenTransaction={before:GardenState;after:GardenState;cancelled:boolean}
const cache=new Map<string,GardenState>(),listeners=new Set<()=>void>()
const queues=new Map<string,Promise<unknown>>(),controllers=new Map<string,Set<AbortController>>()
const refreshes=new Map<string,{scope:object;promise:Promise<Community|null>}>(),confirmedAt=new Map<string,number>()
const DISPLAY_FRESH_MS=30_000
const UNCONFIRMED='Your Garden could not be confirmed. Refresh before making another change.'
// The answers that say the Garden does not allow a command. Nothing is in doubt after one: the Garden is as it was.
const REFUSALS=new Set(['revision_conflict','insufficient_balance','item_unavailable','reward_unavailable','nothing_to_undo','balance_limit'])
// The failures whose own message says what to do: wait, or finish setting up the account.
const EXPLAINED=new Set(['rate_limited','garden_unavailable'])
let retainedOwner:string|null|undefined
const subscribe=(notify:()=>void)=>{listeners.add(notify);return()=>{listeners.delete(notify)}}
const publish=(owner:string,state:GardenState)=>{cache.set(owner,state);for(const notify of listeners)notify()}
export const accountGardenKey=(owner:string)=>`pebble:account-garden:v1:${owner}`
export function gardenFor(owner:string){
 let state=cache.get(owner)
 if(!state){state={community:emptyCommunity,pending:false,error:'',generation:{},storageAvailable:true};cache.set(owner,state)}
 return state
}
const active=(owner:string,scope:object)=>cache.get(owner)?.generation===scope&&(retainedOwner===undefined||retainedOwner===owner)
export function retainGardenFor(owner:string|null){
 retainedOwner=owner
 for(const key of cache.keys())if(key!==owner){
  for(const controller of controllers.get(key)??[])controller.abort()
  cache.delete(key);queues.delete(key);refreshes.delete(key);confirmedAt.delete(key)
 }
}
function enqueue<T>(owner:string,work:()=>Promise<T>):Promise<T>{
 const next=(queues.get(owner)??Promise.resolve()).catch(()=>undefined).then(work)
 queues.set(owner,next)
 void next.finally(()=>{if(queues.get(owner)===next)queues.delete(owner)}).catch(()=>undefined)
 return next
}
// Reads the Garden, or runs one command on it, and publishes the answer. Answers null when there is
// no answer to show: it did not arrive, it no longer matters, or the Garden refused the command.
async function requestGarden(owner:string,scope:object,command?:GardenCommand):Promise<GardenState|null>{
 if(!active(owner,scope))return null
 const initial=gardenFor(owner)
 publish(owner,{...initial,pending:true,error:''})
 const controller=new AbortController(),timeout=window.setTimeout(()=>controller.abort(),15000)
 if(!controllers.has(owner))controllers.set(owner,new Set())
 controllers.get(owner)!.add(controller)
 try{
  const remote=await authorizedRequest(command?'/api/garden/commands':'/api/garden',GardenSchema,{body:command,signal:controller.signal,expectedUserId:owner})
  if(!active(owner,scope))return null
  if(controller.signal.aborted)throw new DOMException('Request cancelled','AbortError')
  const community=communityOf(remote)
  let storageAvailable=true
  try{
   // A signal, not a store: the write tells this browser's other tabs to read the Garden again. Nothing reads the copy back.
   const raw=JSON.stringify(community)
   if(localStorage.getItem(accountGardenKey(owner))!==raw)localStorage.setItem(accountGardenKey(owner),raw)
   storageAvailable=recordGardenDay(owner,community)
  }catch{storageAvailable=false}
  // Undo is offered for this screen's own changes, and withdrawn once the Garden changed somewhere else.
  const ownUndo=command&&!['check-in','profile-reward','connection-reward','keep-in-touch'].includes(command.action)
  const preserveUndo=!initial.remote||initial.undoRevision===initial.remote.revision
  const undoRevision=remote.canUndo&&(ownUndo||(preserveUndo&&(!!command||!initial.remote||initial.remote.revision===remote.revision)))?remote.revision:undefined
  const after={...initial,community,remote,pending:false,error:'',storageAvailable,undoRevision}
  confirmedAt.set(owner,Date.now())
  publish(owner,after)
  return after
 }catch(failure){
  if(!active(owner,scope))return null
  const answer=failure instanceof ApiRequestError?failure:null
  if(!command||!answer||!REFUSALS.has(answer.code)){
   publish(owner,{...initial,pending:false,error:answer&&EXPLAINED.has(answer.code)?answer.message:UNCONFIRMED})
   return null
  }
 }finally{window.clearTimeout(timeout);controllers.get(owner)?.delete(controller)}
 // The Garden judged the command against its latest state, which may be newer than the one on the screen: show that.
 await requestGarden(owner,scope)
 return null
}
export function refreshGarden(owner:string){
 const scope=gardenFor(owner).generation
 const shared=refreshes.get(owner)
 if(shared?.scope===scope)return shared.promise
 const promise=enqueue(owner,async()=> (await requestGarden(owner,scope))?.community??null)
 const entry={scope,promise};refreshes.set(owner,entry)
 void promise.finally(()=>{if(refreshes.get(owner)===entry)refreshes.delete(owner)}).catch(()=>undefined)
 return promise
}
function ensureGarden(owner:string){
 const current=gardenFor(owner),age=Date.now()-(confirmedAt.get(owner)??-Infinity)
 if(current.remote&&!current.error&&!current.pending&&age>=0&&age<DISPLAY_FRESH_MS)return Promise.resolve(current.community)
 return refreshGarden(owner)
}
// Storage events signal another tab; always fetch authority from the account service.
if(typeof window!=='undefined')window.addEventListener('storage',event=>{
 try{if(event.storageArea&&event.storageArea!==localStorage)return}catch{return}
 for(const [owner,state] of cache)if(active(owner,state.generation)&&(event.key===null||event.key===accountGardenKey(owner)))void refreshGarden(owner)
})
async function serialized<T>(owner:string,work:()=>Promise<T>):Promise<T>{
 let entered=false,result:Promise<T>|undefined
 const run=()=>{entered=true;result=work();return result}
 try{
  if(navigator.locks?.request)return await navigator.locks.request(accountGardenKey(owner),{mode:'exclusive'},run)
 }catch{if(entered)return result!}
 // Web Locks put this browser's tabs in order. Between devices the API's lock and the revision decide.
 return run()
}
function earnPebbles(owner:string,action:GardenReward){
 refreshes.delete(owner)
 const scope=gardenFor(owner).generation
 return enqueue(owner,()=>serialized(owner,async()=>{
  if(!active(owner,scope))return null
  const current=gardenFor(owner)
  if(!current.remote||current.error)return null
  const before=await requestGarden(owner,scope)
  if(!before?.remote)return null
  const after=await requestGarden(owner,scope,{action,expectedRevision:before.remote.revision,requestId:crypto.randomUUID()})
  // A reward that was collected before pays nothing, and the Garden does not refuse it.
  return after&&after.community.balance>before.community.balance?after.community:null
 }))
}
// Where a move puts its item in the Garden as it is now, or nowhere when the item is no longer there to move.
function movedTo(community:Community,action:Extract<GardenAction,{type:'move'|'nudge'}>){
 if(action.id!=='pebble'&&!community.owned.includes(action.id as UpgradeId))return null
 const from=placeOf(community.positions,action.id)
 return constrainPlacement(action.type==='move'?action.position:{x:from.x+action.delta.x,y:from.y+action.delta.y},action.id)
}
export function updateGarden(owner:string,action:GardenAction):Promise<GardenTransaction>{
 // A later read must not reuse a refresh queued before this mutation.
 refreshes.delete(owner)
 const initial=gardenFor(owner),scope=initial.generation,expectedRevision=initial.remote?.revision
 const cancelled=(before=initial):GardenTransaction=>({before,after:before,cancelled:true})
 return enqueue(owner,()=>serialized(owner,async()=>{
  if(!active(owner,scope))return cancelled()
  const current=gardenFor(owner)
  if(!current.remote||current.error)return cancelled()
  const before=await requestGarden(owner,scope)
  if(!before?.remote)return cancelled()
  // Undo takes back the change the person saw last, never one that arrived in the meantime.
  if(action.type==='undo'&&(before.remote.revision!==expectedRevision||before.undoRevision!==before.remote.revision))return cancelled(before)
  // Resolve relative keyboard movement only after queued predecessors and the latest account read.
  const position=action.type==='move'||action.type==='nudge'?movedTo(before.community,action):null
  const base={requestId:crypto.randomUUID(),expectedRevision:before.remote.revision}
  const command:GardenCommand|null=action.type==='build'?{...base,action:'build',itemId:action.id}
   :action.type==='remove'?{...base,action:'remove',itemId:action.id}
   :action.type==='geode'?{...base,action:'geode'}
   :action.type==='reset'?{...base,action:'reset'}
   :action.type==='undo'?{...base,action:'undo'}
   :position&&{...base,action:'move',itemId:action.id,position}
  const after=command&&await requestGarden(owner,scope,command)
  return after?{before,after,cancelled:false}:cancelled(before)
 }))
}
export function useGarden(){
 const owner=useCurrent().session.user.id
 const state=useSyncExternalStore(subscribe,useCallback(()=>gardenFor(owner),[owner]))
 const scope=state.generation
 useEffect(()=>{
  void ensureGarden(owner)
  const focus=()=>{const current=cache.get(owner);if(current&&active(owner,scope)&&!current.pending)void refreshGarden(owner)}
  const visible=()=>{if(document.visibilityState==='visible')focus()}
  const timer=window.setInterval(visible,60000)
  window.addEventListener('focus',focus);document.addEventListener('visibilitychange',visible)
  return()=>{window.clearInterval(timer);window.removeEventListener('focus',focus);document.removeEventListener('visibilitychange',visible)}
 },[owner,scope])
 return {owner,state,dispatch:(action:GardenAction)=>active(owner,scope)?updateGarden(owner,action):Promise.resolve({before:state,after:state,cancelled:true}),refresh:()=>active(owner,scope)?refreshGarden(owner):Promise.resolve(null),earn:(action:GardenReward)=>active(owner,scope)?earnPebbles(owner,action):Promise.resolve(null),available:!!state.remote&&!state.pending&&!state.error}
}
