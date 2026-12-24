/** 保存的 ID 优先，其余按原创建顺序追加。忽略旧设备的重复项和已删除书单。 */
export function orderLists<T extends { id: string }>(lists: T[], order: string[]): T[] {
  if (!Array.isArray(order) || !order.length) return lists
  const rest = new Map(lists.map(list => [list.id, list]))
  const result: T[] = []
  for (const id of order) {
    const item = rest.get(id)
    if (item) {
      result.push(item)
      rest.delete(id)
    }
  }
  return result.concat([...rest.values()])
}

/** 移到目标原先所在的索引，向下移动也可以到达末尾。 */
export function moveList(lists: { id: string }[], id: string, targetId: string): string[] | undefined {
  const ids = lists.map(list => list.id)
  const from = ids.indexOf(id)
  const to = ids.indexOf(targetId)
  if (from < 0 || to < 0 || from === to) return
  ids.splice(from, 1)
  ids.splice(to, 0, id)
  return ids
}
