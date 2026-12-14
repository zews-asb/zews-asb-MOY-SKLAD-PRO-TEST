import {decimal,quantityScale} from './stock-format.js'
import {normalizeQuantity} from './stock-operations.js'

export const conditions={working:'Исправное',maintenance:'Требует обслуживания',broken:'Неисправное',repair:'В ремонте',unchecked:'Не проверено'}

const awaiting=(snapshot,op)=>op.status==='pending'||(op.status==='synced' &&
  BigInt(op.receipt.cursor)>BigInt(snapshot.confirmed?.cursor||'0'))

export function employeeRecords(snapshot) {
  const people=new Map((snapshot.confirmed?.employees||[]).map(row=>[row.id,row]))
  for(const op of snapshot.operations) {
    if(op.command.type!=='employee'||!awaiting(snapshot,op)) continue
    const cmd=op.command, previous=people.get(cmd.objectId)||{}
    people.set(cmd.objectId,{...previous,id:cmd.objectId,name:cmd.name??previous.name,
      position:cmd.position??previous.position,phone:cmd.phone??previous.phone,note:cmd.note??previous.note,
      is_owner:cmd.isOwner??previous.is_owner,archived:cmd.archived??previous.archived,
      deleted:cmd.deleted??previous.deleted,revision:String(BigInt(cmd.baseVersion)+1n),dependency:op.id})
  }
  return people
}

export function loanRows(snapshot) {
  const docs=new Map((snapshot.confirmed?.documents||[]).map(d=>[d.id,d]))
  const loans=new Map((snapshot.confirmed?.loans||[]).map(row=>[row.id,{...row,document:docs.get(row.document_id)}]))
  for(const op of snapshot.operations) {
    if(op.command.type!=='document'||op.command.kind!=='issue'||!awaiting(snapshot,op)) continue
    const cmd=op.command
    for(const line of cmd.lines) {
      loans.set(line.loanId||line.id,{id:line.loanId||line.id,employee_id:cmd.employeeId,item_id:line.itemId,
        instance_id:line.instanceId||null,document_id:cmd.objectId,dependency:op.id,
        condition:line.condition,document:{document_date:cmd.date,due_on:cmd.dueOn,work_object_id:cmd.workObjectId}})
    }
  }
  for(const [key,qty] of snapshot.tentative.balances) {
    const [, , , ,loanId]=JSON.parse(key)
    if(loanId&&loans.has(loanId)) loans.get(loanId).projected=qty
  }
  return [...loans.values()].map(row=>({...row,projected:row.projected??0n,
    confirmed:decimal(row.outstanding||'0',quantityScale)})).filter(row=>row.confirmed>0n||row.projected>0n)
}

export function loanRemainders(loans,lines) {
  const remaining=new Map(loans.map(loan=>[loan.id,loan.projected]))
  return lines.map(line=>{
    const before=remaining.get(line.loanId)||0n
    let amount
    try { amount=decimal(normalizeQuantity(line.quantity),quantityScale) } catch {amount=0n}
    const after=before-amount
    remaining.set(line.loanId,after)
    return {before,after}
  })
}
